#!/bin/bash
# Runs INSIDE the image: virt-customize --run-command "bash /root/customize-guest.sh"
# Use bash: --run invokes /bin/sh = dash, but this script uses arrays.
# Variables come from /root/build.env (placed there by build-template.sh).
set -euxo pipefail

# shellcheck disable=SC1091
. /root/build.env
export DEBIAN_FRONTEND=noninteractive
# Remove trailing slashes from URLs to avoid ".../debian//gpg"
APT_MIRROR_BUILD="${APT_MIRROR_BUILD%/}"
APT_SECURITY_MIRROR_BUILD="${APT_SECURITY_MIRROR_BUILD%/}"
DOCKER_CE_REPO_BUILD="${DOCKER_CE_REPO_BUILD%/}"
APT_OPTS=(-y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)

# Prevent postinst scripts from starting services inside the appliance
printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d
chmod +x /usr/sbin/policy-rc.d

# --- CA for HTTPS mirrors ---
# apt supports HTTPS itself (apt-transport-https is unnecessary), but needs a CA bundle.
# If the image lacks one, temporarily use the host bundle, then install
# ca-certificates, which recreates the file with its own certificates.
if [ ! -s /etc/ssl/certs/ca-certificates.crt ] && [ -s /root/host-ca.crt ]; then
    echo "!! no CA bundle in the image, using the host bundle"
    install -D -m 0644 /root/host-ca.crt /etc/ssl/certs/ca-certificates.crt
fi
rm -f /root/host-ca.crt

# --- Debian mirror for the build ---
rm -f /etc/apt/sources.list
cat > /etc/apt/sources.list.d/debian.sources <<EOF
Types: deb
URIs: ${APT_MIRROR_BUILD}
Suites: trixie trixie-updates
Components: main contrib non-free non-free-firmware
Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg

Types: deb
URIs: ${APT_SECURITY_MIRROR_BUILD}
Suites: trixie-security
Components: main contrib non-free non-free-firmware
Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg
EOF

apt-get update
apt-get "${APT_OPTS[@]}" full-upgrade
# shellcheck disable=SC2086
apt-get "${APT_OPTS[@]}" install --reinstall ca-certificates
update-ca-certificates --fresh
# shellcheck disable=SC2086
apt-get "${APT_OPTS[@]}" install sudo qemu-guest-agent gnupg openssh-server \
    auditd rsyslog rsyslog-gnutls ${EXTRA_PACKAGES}

# --- Docker ---
if [ "${DOCKER_FROM}" = "docker-ce" ]; then
    install -d -m 0755 /etc/apt/keyrings
    curl -fsSL "${DOCKER_CE_REPO_BUILD}/gpg" -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    cat > /etc/apt/sources.list.d/docker.sources <<EOF
Types: deb
URIs: ${DOCKER_CE_REPO_BUILD}
Suites: trixie
Components: stable
Architectures: amd64
Signed-By: /etc/apt/keyrings/docker.asc
EOF
    apt-get update
    apt-get "${APT_OPTS[@]}" install docker-ce docker-ce-cli containerd.io \
        docker-buildx-plugin docker-compose-plugin
else
    apt-get "${APT_OPTS[@]}" install docker.io docker-compose docker-buildx
fi

systemctl enable docker.service containerd.service
systemctl enable qemu-guest-agent.service 2>/dev/null || true   # A static unit is normal
systemctl enable auditd.service rsyslog.service

# --- Cleanup ---
apt-get -y autoremove --purge
apt-get clean
rm -rf /var/lib/apt/lists/*
rm -f /usr/sbin/policy-rc.d
rm -f /etc/ssh/ssh_host_*              # cloud-init generates unique keys on each VM
cloud-init clean --logs || true
truncate -s 0 /etc/machine-id
rm -f /var/lib/dbus/machine-id
rm -f /root/build.env /root/customize-guest.sh /root/.bash_history
