#!/bin/bash
# Change the organizator password on deployed VMs (after editing ORG_PASSWORD in config.env).
# Connects over SSH as organizator using a key; only the password hash is passed via stdin.
#   ./rotate-org-password.sh [-i inventory.csv]
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
# shellcheck source=config.env
umask 077
. <(sed 's/\r$//' "$DIR/config.env")   # CRLF-safe

INVENTORY="$DIR/inventory.csv"
[ "${1:-}" = "-i" ] && INVENTORY="$2"
[ -f "$INVENTORY" ] || { echo "$INVENTORY is missing" >&2; exit 1; }
[ -n "${ORG_PASSWORD:-}" ] || { echo "set ORG_PASSWORD privately in config.env" >&2; exit 1; }

# Excel: BOM, CRLF and ';' or ',' delimiter (detected from the header)
INV_CLEAN="$(mktemp)"
sed -e '1s/^\xEF\xBB\xBF//' -e 's/\r$//' "$INVENTORY" > "$INV_CLEAN"
if head -n1 "$INV_CLEAN" | grep -q ';'; then CSV_SEP=';'; else CSV_SEP=','; fi
trap 'rm -f "$INV_CLEAN"' EXIT

HASH="$(openssl passwd -6 -stdin <<<"$ORG_PASSWORD")"
SSH_OPTS=(-o BatchMode=yes -o ConnectTimeout=5 -o StrictHostKeyChecking=accept-new)
[ -n "$ORG_SSH_PRIVATE_KEY" ] && SSH_OPTS+=(-i "$ORG_SSH_PRIVATE_KEY")

fail=0
while IFS="$CSV_SEP" read -r vmid name ip_cidr _; do
    vmid="${vmid//[[:space:]]/}"
    [[ -z "$vmid" || "$vmid" == \#* || "$vmid" == vmid ]] && continue
    ip="${ip_cidr%/*}"
    # shellcheck disable=SC2016
    if ssh "${SSH_OPTS[@]}" "${ORG_NAME}@${ip}" \
        'read -r h && sudo usermod -p "$h" '"${ORG_NAME}" <<<"$HASH"; then
        echo "OK   $vmid $name $ip"
    else
        echo "FAIL $vmid $name $ip"; fail=1
    fi
done < "$INV_CLEAN"
exit "$fail"
