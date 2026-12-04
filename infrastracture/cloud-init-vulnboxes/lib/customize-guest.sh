#!/bin/bash
# Выполняется ВНУТРИ образа: virt-customize --run-command "bash /root/customize-guest.sh"
# (именно bash: --run запускает через /bin/sh = dash, а тут массивы).
# Переменные приходят из /root/build.env (кладёт build-template.sh).
set -euxo pipefail

# shellcheck disable=SC1091
. /root/build.env
export DEBIAN_FRONTEND=noninteractive
# убираем хвостовые / у URL, чтобы не было ".../debian//gpg"
APT_MIRROR_BUILD="${APT_MIRROR_BUILD%/}"
APT_SECURITY_MIRROR_BUILD="${APT_SECURITY_MIRROR_BUILD%/}"
DOCKER_CE_REPO_BUILD="${DOCKER_CE_REPO_BUILD%/}"
APT_OPTS=(-y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)

# Запрещаем postinst'ам стартовать сервисы внутри appliance
printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d
chmod +x /usr/sbin/policy-rc.d

# --- CA для https-зеркал ---
# apt умеет https сам (apt-transport-https не нужен), но нужен CA-бандл.
# Если в образе его нет — временно берём бандл хоста, затем ставим пакет
# ca-certificates, и он пересоздаёт файл уже своими сертификатами.
if [ ! -s /etc/ssl/certs/ca-certificates.crt ] && [ -s /root/host-ca.crt ]; then
    echo "!! в образе нет CA-бандла, использую бандл хоста"
    install -D -m 0644 /root/host-ca.crt /etc/ssl/certs/ca-certificates.crt
fi
rm -f /root/host-ca.crt

# --- Зеркало Debian на время сборки ---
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
systemctl enable qemu-guest-agent.service 2>/dev/null || true   # static unit — это нормально
systemctl enable auditd.service rsyslog.service

# --- Чистка ---
apt-get -y autoremove --purge
apt-get clean
rm -rf /var/lib/apt/lists/*
rm -f /usr/sbin/policy-rc.d
rm -f /etc/ssh/ssh_host_*              # cloud-init сгенерирует уникальные на каждой ВМ
cloud-init clean --logs || true
truncate -s 0 /etc/machine-id
rm -f /var/lib/dbus/machine-id
rm -f /root/build.env /root/customize-guest.sh /root/.bash_history
