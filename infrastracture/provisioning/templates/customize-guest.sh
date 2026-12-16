#!/bin/bash
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive
APT_OPTS=(-y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)
GUEST_PACKAGES=(
    cloud-init
    ca-certificates
    curl
    python3
    python3-venv
    sudo
    openssh-server
    openssh-client
    ifupdown
    resolvconf
    vlan
    iproute2
    cloud-guest-utils
    qemu-guest-agent
    kitty-terminfo
    ncurses-bin
    git
    make
    diffutils
    iputils-ping
    procps
    less
    vim-tiny
    neovim
    tmux
    jq
    rsync
    tar
    gzip
    unzip
)

# Keep package post-install scripts from starting services in the appliance.
printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d
chmod 0755 /usr/sbin/policy-rc.d

apt-get update
apt-get "${APT_OPTS[@]}" install --no-install-recommends \
    "${GUEST_PACKAGES[@]}"

sh /root/forcad-install-go.sh
infocmp xterm-kitty >/dev/null
/usr/local/bin/go version

# Cloud-init writes role-specific interface configuration at first boot.
systemctl --root=/ enable \
    networking.service qemu-guest-agent.service ssh.service
systemctl --root=/ mask \
    NetworkManager.service NetworkManager-wait-online.service \
    systemd-networkd.service systemd-networkd.socket \
    systemd-networkd-wait-online.service systemd-resolved.service

printf 'source /etc/network/interfaces.d/*\n' > /etc/network/interfaces
ln -sfn /run/resolvconf/resolv.conf /etc/resolv.conf

apt-get clean
rm -rf /var/lib/apt/lists/*
rm -f /usr/sbin/policy-rc.d
rm -f /etc/ssh/ssh_host_*
cloud-init clean --logs
truncate -s 0 /etc/machine-id
rm -f /var/lib/dbus/machine-id /root/.bash_history
rm -f /root/forcad-install-go.sh /root/forcad-customize-guest.sh
