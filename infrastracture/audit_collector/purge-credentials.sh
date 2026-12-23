#!/usr/bin/env bash
# Explicit, irreversible removal; does not touch logs or exported copies.
set -euo pipefail
if [[ $EUID -ne 0 || ${1:-} != --purge-credentials || $# -ne 1 ]]; then
    echo 'Usage (as root): purge-credentials.sh --purge-credentials' >&2
    exit 2
fi
base=/etc/forcad/audit-collector
[[ ! -L /etc/forcad && ! -L $base && ! -L $base/clients ]] || { echo 'Refusing symlink' >&2; exit 1; }
if [[ -e /etc/rsyslog.d/30-forcad-audit-collector.conf ]]; then
    echo 'Remove the collector rsyslog configuration before deleting its credentials' >&2
    exit 1
fi
for name in ca.key ca.pem ca.srl server.key server.crt gateway-ips.txt retention-policy.conf; do
    [[ ! -L $base/$name ]] || { echo "Refusing symlink: $name" >&2; exit 1; }
done
rm -rf -- "$base/clients"
rm -f -- "$base/ca.key" "$base/ca.pem" "$base/ca.srl" "$base/server.key" "$base/server.crt" "$base/gateway-ips.txt" "$base/retention-policy.conf"
echo 'Collector credentials removed; logs and exported copies were preserved.'
