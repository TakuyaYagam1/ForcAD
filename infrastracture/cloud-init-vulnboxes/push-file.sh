#!/bin/bash
# Distribute a file to every VM in inventory.csv over SSH (organizator + key, with sudo).
#
#   ./push-file.sh [options] LOCAL_FILE REMOTE_PATH
#
#   A REMOTE_PATH ending in / is treated as a directory (the name comes from LOCAL_FILE).
#   Use {NAME}, {VMID}, or {IP} in LOCAL_FILE and REMOTE_PATH to send
#   a different file to each team: ./push-file.sh flags/{NAME}.txt /root/flag.txt
#
# Options:
#   -i FILE      inventory (default: ./inventory.csv)
#   -o U:G       owner on the VM (default: root:root)
#   -m MODE      permissions (default: 0644)
#   -j N         process N hosts in parallel (default: 10)
#   -f REGEX     only VMs whose names match REGEX (grep -E)
#   -n           dry run: show what goes where without copying anything
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=config.env
. <(sed 's/\r$//' "$DIR/config.env")   # CRLF-safe

INVENTORY="$DIR/inventory.csv"; OWNER="root:root"; MODE="0644"; JOBS=10; FILTER=""; DRY=0
usage() { sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
while getopts "i:o:m:j:f:nh" opt; do
    case "$opt" in
        i) INVENTORY="$OPTARG" ;;  o) OWNER="$OPTARG" ;;  m) MODE="$OPTARG" ;;
        j) JOBS="$OPTARG" ;;       f) FILTER="$OPTARG" ;; n) DRY=1 ;;
        *) usage ;;
    esac
done
shift $((OPTIND - 1))
[ $# -eq 2 ] || usage
LOCAL_TPL="$1"; REMOTE_TPL="$2"

die() { echo "ERROR: $*" >&2; exit 1; }
[ -f "$INVENTORY" ] || die "$INVENTORY is missing"
[[ "$MODE" =~ ^[0-7]{3,4}$ ]] || die "invalid mode: $MODE"
[[ "$OWNER" =~ ^[a-z_][a-z0-9_-]*:[a-z_][a-z0-9_-]*$ ]] || die "owner must look like user:group"
[[ "$JOBS" =~ ^[1-9][0-9]*$ ]] || die "invalid -j: $JOBS"
[[ "$REMOTE_TPL" == /* ]] || die "REMOTE_PATH must be absolute"

SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=accept-new)
[ -n "${ORG_SSH_PRIVATE_KEY:-}" ] && SSH_OPTS+=(-i "$ORG_SSH_PRIVATE_KEY")

subst() { local s="$1"; s="${s//\{NAME\}/$2}"; s="${s//\{VMID\}/$3}"; s="${s//\{IP\}/$4}"; printf '%s' "$s"; }

# Inventory: BOM, CRLF, ';' or ',' delimiter
INV_CLEAN="$(mktemp)"; LOG_DIR="$(mktemp -d)"
trap 'rm -rf "$INV_CLEAN" "$LOG_DIR"' EXIT
sed -e '1s/^\xEF\xBB\xBF//' -e 's/\r$//' "$INVENTORY" > "$INV_CLEAN"
if head -n1 "$INV_CLEAN" | grep -q ';'; then SEP=';'; else SEP=','; fi

push_one() {   # vmid name ip local remote
    local vmid="$1" name="$2" ip="$3" src="$4" dst="$5" sum remote_cmd
    sum="$(sha256sum "$src" | cut -d' ' -f1)"
    # Remote command (path and parameters escaped with %q; organizator's shell is bash):
    # Write to a temporary file nearby, verify sha256, set owner/permissions, and move atomically.
    # shellcheck disable=SC2016
    printf -v remote_cmd 'set -e; d=%q; sudo mkdir -p "$(dirname "$d")"; t=$(sudo mktemp "$(dirname "$d")/.push.XXXXXX"); trap '\''sudo rm -f "$t"'\'' EXIT; sudo tee "$t" >/dev/null; [ "$(sudo sha256sum "$t" | cut -d" " -f1)" = %q ] || { echo "checksum mismatch" >&2; exit 3; }; sudo chown %q "$t"; sudo chmod %q "$t"; sudo mv -f "$t" "$d"' \
        "$dst" "$sum" "$OWNER" "$MODE"
    # shellcheck disable=SC2029
    if ssh "${SSH_OPTS[@]}" "${ORG_NAME}@${ip}" "$remote_cmd" < "$src" > "$LOG_DIR/$vmid.log" 2>&1; then
        echo "OK   $vmid $name $ip -> $dst"
    else
        echo "FAIL $vmid $name $ip -> $dst: $(tail -n1 "$LOG_DIR/$vmid.log")"
        return 1
    fi
}

# Collect tasks and check local files in advance
TASKS=()
while IFS="$SEP" read -r vmid name ip_cidr _; do
    vmid="${vmid//[[:space:]]/}"
    [[ -z "$vmid" || "$vmid" == \#* || "$vmid" == vmid ]] && continue
    [ -n "$FILTER" ] && ! grep -Eq -- "$FILTER" <<<"$name" && continue
    ip="${ip_cidr%/*}"
    src="$(subst "$LOCAL_TPL" "$name" "$vmid" "$ip")"
    dst="$(subst "$REMOTE_TPL" "$name" "$vmid" "$ip")"
    [[ "$dst" == */ ]] && dst="${dst}$(basename "$src")"
    [ -f "$src" ] || die "$name: local file $src is missing"
    TASKS+=("$vmid|$name|$ip|$src|$dst")
done < "$INV_CLEAN"
[ "${#TASKS[@]}" -gt 0 ] || die "no VMs selected"

if [ "$DRY" -eq 1 ]; then
    for t in "${TASKS[@]}"; do IFS='|' read -r vmid name ip src dst <<<"$t"
        echo "$vmid $name $ip: $src -> $dst ($OWNER $MODE)"; done
    exit 0
fi

echo ">> ${#TASKS[@]} VMs, $JOBS in parallel, $OWNER $MODE"
fail=0; running=0
for t in "${TASKS[@]}"; do
    IFS='|' read -r vmid name ip src dst <<<"$t"
    push_one "$vmid" "$name" "$ip" "$src" "$dst" &
    running=$((running + 1))
    if [ "$running" -ge "$JOBS" ]; then wait -n || fail=$((fail + 1)); running=$((running - 1)); fi
done
while [ "$running" -gt 0 ]; do wait -n || fail=$((fail + 1)); running=$((running - 1)); done

echo ">> done: $(( ${#TASKS[@]} - fail )) OK, $fail FAIL"
[ "$fail" -eq 0 ]
