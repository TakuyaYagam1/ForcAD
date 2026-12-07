#!/bin/bash
# Deploy Debian 13 VMs from the prepared Proxmox template.
#   ./deploy.sh [-i inventory.csv] [--start] [--dry-run]
# Inventory columns: vmid;name;ip_cidr;gateway;bridge;vlan;cores;memory;apt_mirror;docker_mirror;disk.
# Use safe hostname/client ID for name; quote-free fields only in operator inventory.
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
# shellcheck source=config.env
umask 077
[ -r "$DIR/config.env" ] || { echo "ERROR: cannot read $DIR/config.env" >&2; exit 1; }
. <(sed 's/\r$//' "$DIR/config.env")   # CRLF-safe

INVENTORY="$DIR/inventory.csv"; START=0; DRY=0
while [ $# -gt 0 ]; do
    case "$1" in
        -i) [ $# -ge 2 ] || { echo '-i needs a file' >&2; exit 1; }; INVENTORY="$2"; shift ;;
        --start) START=1 ;;
        --dry-run) DRY=1 ;;
        *) echo "unknown arg: $1" >&2; exit 1 ;;
    esac
    shift
done

die() { echo "ERROR: $*" >&2; exit 1; }
run() { if [ "$DRY" -eq 1 ]; then echo "+ $*"; else "$@"; fi; }

[ -f "$INVENTORY" ] || die "$INVENTORY is missing"
[ -n "${ORG_PASSWORD:-}" ] || die "set ORG_PASSWORD privately in config.env"
[ -n "${AUDIT_CA_FILE:-}" ] || die "AUDIT_CA_FILE is empty or unset in $DIR/config.env"
[ -f "$AUDIT_CA_FILE" ] || die "AUDIT_CA_FILE does not exist or is not a regular file: $AUDIT_CA_FILE"
[ -r "$AUDIT_CA_FILE" ] || die "AUDIT_CA_FILE is not readable: $AUDIT_CA_FILE"
[ -s "$AUDIT_CA_FILE" ] || die "AUDIT_CA_FILE is empty: $AUDIT_CA_FILE"
[ -d "${AUDIT_CLIENT_CERT_DIR:-}" ] || die "set AUDIT_CLIENT_CERT_DIR to staged per-VM certificates"
[[ "${AUDIT_COLLECTOR_PORT:-}" =~ ^[0-9]+$ ]] || die "invalid AUDIT_COLLECTOR_PORT"
[[ "${AUDIT_COLLECTOR_TLS_NAME:-}" == router.audit.forcad ]] || die "collector peer must be router.audit.forcad"
command -v python3 >/dev/null || die "python3 required to validate inventory"
python3 "$DIR/lib/validate-network.py" "$INVENTORY" "$AUDIT_CLIENT_CERT_DIR" || die "invalid inventory or credentials"

# Excel: BOM, CRLF and ';' or ',' delimiter (detected from the header)
INV_CLEAN="$(mktemp)"
sed -e '1s/^\xEF\xBB\xBF//' -e 's/\r$//' "$INVENTORY" > "$INV_CLEAN"
if head -n1 "$INV_CLEAN" | grep -q ';'; then CSV_SEP=';'; else CSV_SEP=','; fi
[ -s "$ORG_SSH_KEYS_FILE" ] || die "no organizator keys in $ORG_SSH_KEYS_FILE"
command -v openssl >/dev/null || die "openssl is missing"
if [ "$DRY" -eq 0 ]; then
    [ "$(id -u)" -eq 0 ] || die "root is required"
    qm config "$TEMPLATE_ID" | grep -q '^template: 1' || die "VMID $TEMPLATE_ID is not a template"
    pvesm status --content snippets | awk 'NR>1{print $1}' | grep -qx "$SNIPPET_STORAGE" \
        || die "snippets are not enabled on $SNIPPET_STORAGE: pvesm set $SNIPPET_STORAGE --content <current>,snippets"
fi

# --- Convert organizator keys to a YAML list ---
ORG_KEYS_YAML=""
while IFS= read -r k; do
    [[ -z "$k" || "$k" == \#* ]] && continue
    [[ "$k" == *"'"* ]] && die "key contains a single quote: $k"
    [[ "$k" =~ ^(ssh-|ecdsa-|sk-) ]] || die "not a valid-looking public key: $k"
    ORG_KEYS_YAML+="      - '$k'"$'\n'
done < "$ORG_SSH_KEYS_FILE"
[ -n "$ORG_KEYS_YAML" ] || die "no keys in $ORG_SSH_KEYS_FILE"

if [ "$DRY" -eq 0 ]; then ORG_HASH="$(openssl passwd -6 -stdin <<<"$ORG_PASSWORD")"; else ORG_HASH='!'; fi

gen_pass() {
    # Letters and digits without ambiguous characters (0O1lI), easy to dictate to teams
    local p=""
    while [ "${#p}" -lt "$USER_PASS_LEN" ]; do
        p+="$(openssl rand -base64 48 | tr -dc 'A-HJ-NP-Za-km-z2-9')"
    done
    printf '%s' "${p:0:$USER_PASS_LEN}"
}

subst() { local s="$1"; s="${s//\{GW\}/$2}"; s="${s//\{IP\}/$3}"; s="${s//\{NAME\}/$4}"; printf '%s' "$s"; }

if [ "$DRY" -eq 0 ]; then
    mkdir -p "$OUT_DIR"
    CREDS="$OUT_DIR/credentials-$(date +%Y%m%d-%H%M%S)-$$.csv"
    echo "vmid;name;ip;login;password" > "$CREDS"
fi
SNIP_TMP="$(mktemp -d)"
trap 'rm -rf "$SNIP_TMP" "$INV_CLEAN"' EXIT

while IFS="$CSV_SEP" read -r -u 3 vmid name ip_cidr gw bridge vlan cores memory apt_mirror docker_mirror disk; do
    vmid="${vmid//[[:space:]]/}"
    [[ -z "$vmid" || "$vmid" == \#* || "$vmid" == vmid ]] && continue
    [[ "$vmid" =~ ^[0-9]+$ ]] || die "invalid vmid: $vmid"
    [[ "$ip_cidr" =~ ^[0-9.]+/[0-9]+$ ]] || die "$name: ip_cidr must look like 10.0.1.10/24"
    [[ "$gw" =~ ^[0-9.]+$ ]] || die "$name: invalid gateway '$gw'"
    ip="${ip_cidr%/*}"
    cert="$AUDIT_CLIENT_CERT_DIR/$name/client.crt"
    key="$AUDIT_CLIENT_CERT_DIR/$name/client.key"
    [ -s "$cert" ] && [ -s "$key" ] || die "$name: missing client.crt/client.key"
    openssl verify -purpose sslclient -CAfile "$AUDIT_CA_FILE" "$cert" >/dev/null || die "$name: untrusted client certificate"
    openssl x509 -in "$cert" -noout -checkhost "$name.audit.forcad" | grep -q 'does match' \
        || die "$name: client certificate SAN does not match hostname"
    cert_pub="$(openssl x509 -in "$cert" -pubkey -noout | sha256sum | cut -d' ' -f1)"
    key_pub="$(openssl pkey -in "$key" -pubout 2>/dev/null | sha256sum | cut -d' ' -f1)"
    [ "$cert_pub" = "$key_pub" ] || die "$name: client certificate and key do not match"
    collector="${AUDIT_COLLECTOR_HOST:-$gw}"
    [[ "$collector" =~ ^[a-zA-Z0-9.-]+$ ]] || die "$name: invalid collector address"
    if [ "$DRY" -eq 0 ]; then
        ca_content="$(sed 's/^/      /' "$AUDIT_CA_FILE")"
        cert_content="$(sed 's/^/      /' "$cert")"
        key_content="$(sed 's/^/      /' "$key")"
    else
        ca_content='      dry-run: CA withheld'
        cert_content='      dry-run: certificate withheld'
        key_content='      dry-run: private key withheld'
    fi
    bridge="${bridge:-$BRIDGE}"; cores="${cores:-$CORES}"; memory="${memory:-$MEMORY}"
    apt_mirror="$(subst "${apt_mirror:-$APT_MIRROR}" "$gw" "$ip" "$name")"
    apt_sec="$(subst "$APT_SECURITY_MIRROR" "$gw" "$ip" "$name")"
    dock_mirror="$(subst "${docker_mirror:-$DOCKER_MIRROR}" "$gw" "$ip" "$name")"
    dock_repo="$(subst "$DOCKER_APT_REPO" "$gw" "$ip" "$name")"

    if [ "$DRY" -eq 0 ] && qm status "$vmid" >/dev/null 2>&1; then
        echo "!! VMID $vmid already exists - skipping $name"; continue
    fi
    echo ">> $vmid $name $ip_cidr gw=$gw bridge=$bridge${vlan:+ vlan=$vlan}"

    if [ "$DRY" -eq 0 ]; then
        pass="$(gen_pass)"
        user_hash="$(openssl passwd -6 -stdin <<<"$pass")"
    else
        user_hash='!'
    fi

    # daemon.json
    if [ -n "$dock_mirror" ]; then
        mhost="${dock_mirror#*://}"; mhost="${mhost%%/*}"
        insecure=""
        [[ "$dock_mirror" == http://* ]] && insecure=", \"insecure-registries\": [\"$mhost\"]"
        daemon_json="{\"registry-mirrors\": [\"$dock_mirror\"]$insecure, \"log-driver\": \"json-file\", \"log-opts\": {\"max-size\": \"10m\", \"max-file\": \"3\"}}"
    else
        daemon_json='{"log-driver": "json-file", "log-opts": {"max-size": "10m", "max-file": "3"}}'
    fi

    # docker-ce repository inside the VM: replace with a mirror or remove
    docker_repo_files=""; docker_repo_cmd=""
    if [ -n "$dock_repo" ]; then
        docker_repo_files="  - path: /etc/apt/sources.list.d/docker.sources
    permissions: '0644'
    content: |
      Types: deb
      URIs: ${dock_repo}
      Suites: trixie
      Components: stable
      Architectures: amd64
      Signed-By: /etc/apt/keyrings/docker.asc"
    else
        docker_repo_cmd="  - [rm, -f, /etc/apt/sources.list.d/docker.sources]"
    fi

    snip="ad-${name}-${vmid}-user.yaml"
    cat > "$SNIP_TMP/$snip" <<EOF
#cloud-config
hostname: ${name}
manage_etc_hosts: true
timezone: ${TIMEZONE}
ssh_pwauth: true
disable_root: true
package_update: false
package_upgrade: false
apt:
  preserve_sources_list: true

users:
  - name: ${USER_NAME}
    shell: /bin/bash
    groups: [docker]
    lock_passwd: false
    hashed_passwd: '${user_hash}'
    sudo: 'ALL=(ALL) NOPASSWD:ALL'
  - name: ${ORG_NAME}
    shell: /bin/bash
    groups: [docker]
    lock_passwd: false
    hashed_passwd: '${ORG_HASH}'
    sudo: 'ALL=(ALL) NOPASSWD:ALL'
    ssh_authorized_keys:
${ORG_KEYS_YAML%$'\n'}

write_files:
  - path: /etc/apt/sources.list.d/debian.sources
    permissions: '0644'
    content: |
      Types: deb
      URIs: ${apt_mirror}
      Suites: trixie trixie-updates
      Components: main contrib non-free non-free-firmware
      Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg

      Types: deb
      URIs: ${apt_sec}
      Suites: trixie-security
      Components: main contrib non-free non-free-firmware
      Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg
  - path: /etc/docker/daemon.json
    permissions: '0644'
    content: |
      ${daemon_json}
  - path: /etc/ssh/sshd_config.d/90-ad.conf
    permissions: '0644'
    content: |
      PermitRootLogin no
      Match User ${ORG_NAME}
          PasswordAuthentication no
          KbdInteractiveAuthentication no
          AuthenticationMethods publickey
  - path: /etc/audit/rules.d/50-forcad-exec.rules
    permissions: '0640'
    content: |
      -a always,exit -F arch=b64 -S execve -S execveat -k forcad-exec
      -a always,exit -F arch=b32 -S execve -S execveat -k forcad-exec
  - path: /etc/audit/plugins.d/syslog.conf
    permissions: '0640'
    content: |
      active = yes
      direction = out
      path = /usr/sbin/audisp-syslog
      type = always
      args = LOG_INFO LOG_LOCAL6
      format = string
  - path: /etc/rsyslog.d/forcad-collector-ca.pem
    permissions: '0644'
    content: |
${ca_content}
  - path: /etc/rsyslog.d/forcad-client.crt
    permissions: '0644'
    content: |
${cert_content}
  - path: /etc/rsyslog.d/forcad-client.key
    permissions: '0600'
    content: |
${key_content}
  - path: /etc/rsyslog.d/50-forcad-forward.conf
    permissions: '0644'
    content: |
      # Audit dispatcher emits local6; sshd authentication uses auth/authpriv.
      if (\$syslogfacility-text == 'local6' or \$syslogfacility-text == 'authpriv' or \$syslogfacility-text == 'auth') then {
          action(type="omfwd" target="${collector}" port="${AUDIT_COLLECTOR_PORT}"
                 protocol="tcp" StreamDriver="gtls" StreamDriverMode="1"
                 StreamDriverAuthMode="x509/name"
                 StreamDriverPermittedPeers="${AUDIT_COLLECTOR_TLS_NAME}"
                 StreamDriver.CAFile="/etc/rsyslog.d/forcad-collector-ca.pem"
                 StreamDriver.CertFile="/etc/rsyslog.d/forcad-client.crt"
                 StreamDriver.KeyFile="/etc/rsyslog.d/forcad-client.key"
                 queue.type="LinkedList" queue.filename="forcad-forward"
                 queue.spoolDirectory="/var/spool/rsyslog"
                 queue.maxDiskSpace="1g" queue.size="10000"
                 queue.saveOnShutdown="on" action.resumeRetryCount="-1")
      }
${docker_repo_files}

runcmd:
${docker_repo_cmd}
  - [systemctl, restart, docker]
  - [systemctl, restart, ssh]
  - [systemctl, start, qemu-guest-agent]
  - [mkdir, -p, /var/spool/rsyslog]
  - [sh, -c, "rsyslogd -N1 && systemctl restart rsyslog && systemctl restart auditd && augenrules --load && auditctl -l | grep -q forcad-exec && auditctl -s"]
EOF

    if [ "$DRY" -eq 1 ]; then
        echo "   private cloud-init snippet omitted in dry-run"
    fi

    if [ "$CLONE_MODE" = full ]; then clone_args=(--full 1 --storage "$STORAGE"); else clone_args=(--full 0); fi
    run qm clone "$TEMPLATE_ID" "$vmid" --name "$name" "${clone_args[@]}"
    if [ "$DRY" -eq 0 ]; then
        snip_path="$(pvesm path "${SNIPPET_STORAGE}:snippets/${snip}")"
        install -m 600 "$SNIP_TMP/$snip" "$snip_path"
    fi

    net="virtio,bridge=${bridge}${vlan:+,tag=$vlan}"
    sd_args=(); [ -n "$SEARCHDOMAIN" ] && sd_args=(--searchdomain "$SEARCHDOMAIN")
    run qm set "$vmid" \
        --cores "$cores" --memory "$memory" \
        --net0 "$net" \
        --cicustom "user=${SNIPPET_STORAGE}:snippets/${snip}" \
        --ipconfig0 "ip=${ip_cidr},gw=${gw}" \
        --nameserver "${DNS1} ${DNS2}" \
        "${sd_args[@]}"
    if [ -n "${disk//[[:space:]]/}" ]; then
        [[ "$disk" =~ ^[0-9]+G$ ]] || die "$name: disk must look like 30G"
        if [ "${disk%G}" -gt "${DISK_SIZE%G}" ]; then
            run qm disk resize "$vmid" scsi0 "$disk"
        else
            echo "   disk $disk <= template size $DISK_SIZE, skipping (cannot shrink)"
        fi
    fi
    run qm cloudinit update "$vmid"
    [ "$START" -eq 1 ] && run qm start "$vmid"

    if [ "$DRY" -eq 0 ]; then
        echo "${vmid};${name};${ip};${USER_NAME};${pass}" >> "$CREDS"
    fi
done 3< "$INV_CLEAN"

if [ "$DRY" -eq 0 ]; then echo ">> Credentials: $CREDS"; fi
