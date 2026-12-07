#!/usr/bin/env bash
# Issue a unique mTLS identity to one vulnbox. Keep private keys out of bundles.
set -euo pipefail
umask 077
ensure=0
if [[ ${1:-} == --ensure ]]; then ensure=1; shift; fi
if [[ $EUID -ne 0 || $# -ne 1 || ! $1 =~ ^[a-z0-9]+(-[a-z0-9]+)*$ || ${#1} -gt 63 ]]; then
    echo 'Usage (as root): issue-client.sh [--ensure] <lowercase-dash-separated-client-name>' >&2
    exit 2
fi
name=$1
base=/etc/forcad/audit-collector
[[ -s $base/ca.key && -s $base/ca.pem ]] || { echo 'Install collector CA first' >&2; exit 1; }
[[ ! -L $base/clients && ! -L $base/clients/$name ]] || { echo 'Refusing symlink directory' >&2; exit 1; }
dir=$base/clients/$name
install -d -m 0700 -o root -g root "$dir"
if [[ -e $dir/client.key || -e $dir/client.crt ]]; then
    if ((ensure)); then
        [[ ! -L $dir/client.key && ! -L $dir/client.crt && -s $dir/client.key && -s $dir/client.crt ]] || { echo "Incomplete or unsafe identity: $name" >&2; exit 1; }
        openssl verify -purpose sslclient -CAfile "$base/ca.pem" "$dir/client.crt" >/dev/null
        openssl x509 -in "$dir/client.crt" -checkend 0 -noout >/dev/null
        openssl x509 -in "$dir/client.crt" -noout -ext subjectAltName | grep -Eq "(^|[,[:space:]])DNS:${name}\\.audit\\.forcad([,[:space:]]|$)"
        openssl x509 -in "$dir/client.crt" -noout -checkhost "$name.audit.forcad" | grep -q 'does match'
        [[ $(openssl pkey -in "$dir/client.key" -pubout | openssl sha256) == "$(openssl x509 -in "$dir/client.crt" -pubkey -noout | openssl sha256)" ]] || { echo "Client key mismatch: $name" >&2; exit 1; }
        echo "Preserved existing identity: $name"
        exit 0
    fi
    echo "Identity already exists: $name (rotate/revoke explicitly, never overwrite a deployed key)" >&2
    exit 1
fi
tmp=$(mktemp -d "$dir/.issue.XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
openssl req -new -newkey rsa:3072 -sha256 -nodes \
    -subj "/CN=$name.audit.forcad" \
    -keyout "$tmp/client.key" -out "$tmp/client.csr"
cat > "$tmp/extensions.cnf" <<EOF
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=clientAuth
subjectAltName=DNS:$name.audit.forcad
EOF
openssl x509 -req -in "$tmp/client.csr" -CA "$base/ca.pem" -CAkey "$base/ca.key" \
    -CAcreateserial -days 365 -sha256 -extfile "$tmp/extensions.cnf" \
    -out "$tmp/client.crt"
openssl verify -purpose sslclient -CAfile "$base/ca.pem" "$tmp/client.crt" >/dev/null
install -m 0600 "$tmp/client.key" "$dir/client.key"
install -m 0644 "$tmp/client.crt" "$dir/client.crt"
printf 'Issued %s. Transfer only %s/{client.crt,client.key} to that VM.\n' "$name" "$dir"
