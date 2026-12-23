#!/usr/bin/env bash
# Install on a Debian 12/13 router after the team-only nftables input rule is active.
set -euo pipefail
umask 077

if [[ $EUID -ne 0 ]]; then echo 'Run as root' >&2; exit 1; fi
. /etc/os-release
if [[ ${ID:-} != debian || ( ${VERSION_ID:-} != 12 && ${VERSION_ID:-} != 13 ) ]]; then
    echo 'Debian 12 or 13 required' >&2; exit 1
fi
usage() {
    echo 'Usage: install.sh (--gateway-ip IPv4 ... | --gateway-list FILE) --identity-map INVENTORY [--export-dir DIR] [--retention-days N] [--max-size-bytes N]' >&2
    exit 2
}
gateways=(); gateway_list=; identity_map=; export_dir=
retention_days=30; max_size_bytes=10000000000; listen_port=6514
archive_export_dir=/root/forcad-audit-export
while (($#)); do
    case $1 in
        --gateway-ip) (($# >= 2)) || usage; gateways+=("$2"); shift 2 ;;
        --gateway-list) (($# >= 2)) || usage; [[ -z $gateway_list ]] || usage; gateway_list=$2; shift 2 ;;
        --identity-map) (($# >= 2)) || usage; [[ -z $identity_map ]] || usage; identity_map=$2; shift 2 ;;
        --export-dir) (($# >= 2)) || usage; [[ -z $export_dir ]] || usage; export_dir=$2; archive_export_dir=$2; shift 2 ;;
        --retention-days) (($# >= 2)) || usage; retention_days=$2; shift 2 ;;
        --max-size-bytes) (($# >= 2)) || usage; max_size_bytes=$2; shift 2 ;;
        --listen-port) (($# >= 2)) || usage; listen_port=$2; shift 2 ;;
        *) usage ;;
    esac
done
if [[ -n $gateway_list ]]; then ((${#gateways[@]} == 0)) || usage; [[ -f $gateway_list ]] || usage; mapfile -t gateways < "$gateway_list"; fi
((${#gateways[@]} > 0)) || usage
[[ -f $identity_map ]] || usage
[[ $retention_days =~ ^[0-9]+$ && $retention_days -ge 1 && $retention_days -le 3650 ]] || { echo 'Invalid retention days' >&2; exit 2; }
[[ $max_size_bytes =~ ^[0-9]+$ && $max_size_bytes -ge 1000000 && $max_size_bytes -le 1000000000000000 ]] || { echo 'Invalid max size' >&2; exit 2; }
[[ $listen_port =~ ^[0-9]+$ && $listen_port -ge 1 && $listen_port -le 65535 ]] || { echo 'Invalid listen port' >&2; exit 2; }
here=$(cd -- "$(dirname -- "$0")" && pwd)
gateway_input=$(mktemp)
trap 'rm -f -- "$gateway_input"' EXIT
printf '%s\n' "${gateways[@]}" > "$gateway_input"
validated=$(python3 "$here/gateways.py" "$gateway_input") || exit 2
mapfile -t gateways <<< "$validated"
client_names=$(python3 "$here/gateways.py" --client-names --identity-map "$identity_map" "$gateway_input") || exit 2
mapfile -t clients <<< "$client_names"
for ip in "${gateways[@]}"; do ip -4 -o addr show | grep -Fq "inet $ip/" || { echo "Gateway IP is not local: $ip" >&2; exit 2; }; done
base=/etc/forcad/audit-collector
conf=/etc/rsyslog.d/30-forcad-audit-collector.conf
[[ ! -L $base && ! -L $conf ]] || { echo 'Refusing symlink target' >&2; exit 1; }
for file in ca.key ca.pem server.key server.crt gateway-ips.txt retention-policy.conf archive-state archive-events.py; do [[ ! -L $base/$file ]] || { echo "Refusing symlink: $file" >&2; exit 1; }; done
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends rsyslog rsyslog-gnutls openssl python3 conntrack gzip
install -d -m 0750 -o root -g root "$base"
install -d -m 0700 -o root -g root "$base/clients"
install -d -m 0750 -o root -g adm /var/log/forcad/audit
if [[ ! -e $base/ca.key && ! -e $base/ca.pem ]]; then
    openssl req -new -x509 -newkey rsa:3072 -sha256 -nodes -days 3650 \
        -subj '/CN=ForcAD Audit Collector CA' \
        -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
        -addext 'keyUsage=critical,keyCertSign,cRLSign' \
        -keyout "$base/ca.key" -out "$base/ca.pem"
fi
[[ -s $base/ca.key && -s $base/ca.pem ]] || { echo 'Missing or incomplete CA pair' >&2; exit 1; }
chmod 0600 "$base/ca.key"; chmod 0640 "$base/ca.pem"; chown root:root "$base/ca.pem"
openssl verify -CAfile "$base/ca.pem" "$base/ca.pem" >/dev/null
[[ $(openssl x509 -in "$base/ca.pem" -noout -ext basicConstraints) == *'CA:TRUE'* ]] || { echo 'Invalid CA certificate' >&2; exit 1; }
[[ $(openssl pkey -in "$base/ca.key" -pubout | openssl sha256) == "$(openssl x509 -in "$base/ca.pem" -pubkey -noout | openssl sha256)" ]] || { echo 'CA key mismatch' >&2; exit 1; }
new_list=$(printf '%s\n' "${gateways[@]}"); old_list=$(cat "$base/gateway-ips.txt" 2>/dev/null || true)
if [[ -e $base/server.key || -e $base/server.crt ]]; then
    [[ -s $base/server.key && -s $base/server.crt ]] || { echo 'Missing or incomplete server pair' >&2; exit 1; }
    [[ $(openssl pkey -in "$base/server.key" -pubout | openssl sha256) == "$(openssl x509 -in "$base/server.crt" -pubkey -noout | openssl sha256)" ]] || { echo 'Server key mismatch' >&2; exit 1; }
fi
if [[ $new_list != "$old_list" || ! -s $base/server.key || ! -s $base/server.crt ]]; then
    tmp=$(mktemp -d "$base/.server.XXXXXXXX"); trap 'rm -f -- "$gateway_input"; rm -rf -- "$tmp"' EXIT
    {
        echo '[req]'; echo 'distinguished_name=dn'; echo 'req_extensions=ext'; echo '[dn]'; echo '[ext]'; echo 'subjectAltName=@alt'; echo '[alt]'; echo 'DNS.1=router.audit.forcad'; index=2
        for ip in "${gateways[@]}"; do echo "IP.$index=$ip"; ((index+=1)); done
    } > "$tmp/request.cnf"
    {
        echo 'basicConstraints=critical,CA:FALSE'; echo 'keyUsage=critical,digitalSignature,keyEncipherment'; echo 'extendedKeyUsage=serverAuth'; echo 'subjectAltName=@alt'; echo '[alt]'; echo 'DNS.1=router.audit.forcad'; index=2
        for ip in "${gateways[@]}"; do echo "IP.$index=$ip"; ((index+=1)); done
    } > "$tmp/extensions.cnf"
    if [[ -s $base/server.key ]]; then
        install -m 0640 -o root -g root "$base/server.key" "$tmp/server.key"
        openssl req -new -sha256 -subj '/CN=router.audit.forcad' -config "$tmp/request.cnf" -key "$tmp/server.key" -out "$tmp/server.csr"
    else
        openssl req -new -newkey rsa:3072 -sha256 -nodes -subj '/CN=router.audit.forcad' -config "$tmp/request.cnf" -keyout "$tmp/server.key" -out "$tmp/server.csr"
        install -m 0640 -o root -g root "$tmp/server.key" "$base/server.key"
    fi
    openssl x509 -req -in "$tmp/server.csr" -CA "$base/ca.pem" -CAkey "$base/ca.key" -CAcreateserial -days 825 -sha256 -extfile "$tmp/extensions.cnf" -out "$tmp/server.crt"
    install -m 0640 -o root -g root "$tmp/server.crt" "$base/server.crt"
    printf '%s\n' "${gateways[@]}" > "$base/gateway-ips.txt"; chmod 0640 "$base/gateway-ips.txt"
fi
chown root:root "$base/server.key" "$base/server.crt"; chmod 0640 "$base/server.key" "$base/server.crt"
openssl verify -purpose sslserver -CAfile "$base/ca.pem" "$base/server.crt" >/dev/null
[[ $(openssl pkey -in "$base/server.key" -pubout | openssl sha256) == "$(openssl x509 -in "$base/server.crt" -pubkey -noout | openssl sha256)" ]] || { echo 'Server key mismatch' >&2; exit 1; }
openssl x509 -in "$base/server.crt" -checkend 0 -noout >/dev/null; openssl x509 -in "$base/ca.pem" -checkend 0 -noout >/dev/null
for ip in "${gateways[@]}"; do openssl x509 -in "$base/server.crt" -noout -ext subjectAltName | grep -Fq "IP Address:$ip" || { echo "Missing server IP SAN: $ip" >&2; exit 1; }; done
for name in "${clients[@]}"; do bash "$here/issue-client.sh" --ensure "$name"; done
out=$(mktemp /etc/rsyslog.d/.forcad-audit.XXXXXXXX)
trap 'rm -f -- "$out" "$gateway_input"; [[ -z ${tmp:-} ]] || rm -rf -- "$tmp"' EXIT
sed -e "s/@@RETENTION_DAYS@@/$retention_days/g" -e "s/@@MAX_SIZE_BYTES@@/$max_size_bytes/g" -e '/^# GATEWAY_INPUTS$/d' "$here/collector.conf.in" > "$out"
python3 "$here/gateways.py" --config --identity-map "$identity_map" --listen-port "$listen_port" "$gateway_input" >> "$out"
chmod 0644 "$out"
old=; if [[ -e $conf ]]; then old=$(mktemp /etc/rsyslog.d/.forcad-audit-old.XXXXXXXX); cp -- "$conf" "$old"; fi
cp -- "$out" "$conf"
if ! rsyslogd -N1; then if [[ -n $old ]]; then cp -- "$old" "$conf"; else rm -f -- "$conf"; fi; echo 'Invalid rsyslog configuration; prior config restored' >&2; exit 1; fi
[[ -z $old ]] || rm -f -- "$old"
printf 'retention_days=%s\nmax_size_bytes=%s\nexport_dir=%s\nlive_root=/var/log/forcad/audit\nstate_file=%s/archive-state\nautomatic_deletion=verified_archive\n' "$retention_days" "$max_size_bytes" "$archive_export_dir" "$base" > "$base/retention-policy.conf"
chmod 0640 "$base/retention-policy.conf"; chown root:root "$base/retention-policy.conf"
install -m 0755 "$here/archive-events.py" "$base/archive-events.py"
install -m 0644 "$here/forcad-audit-archive.service" /etc/systemd/system/forcad-audit-archive.service
install -m 0644 "$here/forcad-audit-archive.timer" /etc/systemd/system/forcad-audit-archive.timer
install -m 0644 "$here/targets.txt" "$base/targets.txt"
install -m 0644 "$here/ssh-flows.py" "$base/ssh-flows.py"; install -m 0644 "$here/view-events.py" "$base/view-events.py"; install -m 0755 "$here/health.py" "$base/health.py"
grep -Eq -- '--participants [0-9.]+/[0-9]+ ' "$here/forcad-ssh-flows.service" || { echo 'Invalid participant network; run install.sh from the render.py bundle' >&2; exit 1; }
install -m 0644 "$here/forcad-ssh-flows.service" /etc/systemd/system/forcad-ssh-flows.service
systemctl disable --now forcad-audit-archive.timer 2>/dev/null || true
systemctl daemon-reload; systemctl enable --now rsyslog.service; systemctl enable forcad-ssh-flows.service; systemctl restart forcad-ssh-flows.service; systemctl restart rsyslog.service; systemctl enable --now forcad-audit-archive.timer
while IFS= read -r -d '' event_log; do [[ -e $event_log.gz ]] && { echo "Leaving legacy log uncompressed because archive exists: $event_log.gz" >&2; continue; }; gzip -n -- "$event_log"; done < <(find /var/log/forcad/audit -mindepth 2 -maxdepth 2 -type f -name events.log -print0)
printf 'Collector installed on gateway IPs: %s\nCA for clients: %s\n' "${gateways[*]}" "$base/ca.pem"
echo 'Firewall prerequisite: allow TCP/6514 only from each team subnet on its team interface.'
if [[ -n $export_dir ]]; then python3 "$here/export-credentials.py" "$export_dir" "${clients[@]}"; fi
echo 'Client certificates are in /etc/forcad/audit-collector/clients/; run health.py probe on a team client and health.py check on the router.'
