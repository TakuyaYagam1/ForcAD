#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ $EUID -ne 0 ]]; then
    echo 'Run as root' >&2
    exit 1
fi

export_dir=/root/forcad-audit-export
while (($#)); do
    case $1 in
        --export-dir)
            (($# >= 2)) || { echo 'Missing export directory' >&2; exit 2; }
            export_dir=$2
            shift 2
            ;;
        --help)
            echo 'Usage: uninstall.sh [--export-dir ABSOLUTE_DIR]'
            exit 0
            ;;
        *)
            echo "Unknown option: $1" >&2
            exit 2
            ;;
    esac
done

safe_tree() {
    local path=$1 strict=${2:-0}
    [[ $path == /* && $path != */ && $path != *'//'* ]] || {
        echo "Unsafe collector path: $path" >&2
        exit 1
    }
    [[ $path != *$'\n'* && $path != *$'\r'* && $path != *$'\t'* ]] || {
        echo "Unsafe collector path: $path" >&2
        exit 1
    }
    local part
    IFS=/ read -ra parts <<< "${path#/}"
    for part in "${parts[@]}"; do
        [[ -n $part && $part != . && $part != .. ]] || {
            echo "Unsafe collector path: $path" >&2
            exit 1
        }
    done
    [[ $path != /etc && $path != /var && $path != /usr && $path != /root &&
       $path != /home && $path != /opt && $path != /srv && $path != /tmp ]] || {
        echo "Refusing to remove system directory: $path" >&2
        exit 1
    }
    local parent=$path
    while [[ $parent != / ]]; do
        parent=${parent%/*}
        [[ -n $parent ]] || parent=/
        [[ ! -L $parent ]] || {
            echo "Refusing symlink parent: $parent" >&2
            exit 1
        }
    done
    if [[ -e $path || -L $path ]]; then
        [[ ! -L $path && -d $path ]] || {
            echo "Refusing unsafe collector directory: $path" >&2
            exit 1
        }
        local info
        info=$(stat -c '%u %a' -- "$path")
        [[ $info == 0\ * ]] || { echo "Collector directory is not root-owned: $path" >&2; exit 1; }
        local mode=${info##* } group other
        group=$((10#$mode / 10 % 10))
        other=$((10#$mode % 10))
        (( (group & 2) == 0 && (other & 2) == 0 )) || {
            echo "Collector directory is writable by another user: $path" >&2
            exit 1
        }
        if (( strict )); then
            local child name found=0
            while IFS= read -r -d '' child; do
                name=${child##*/}
                case $name in
                    ca.pem|clients|audit-archive)
                        [[ ! -L $child ]] || {
                            echo "Refusing symlink: $child" >&2
                            exit 1
                        }
                        found=1
                        ;;
                    *)
                        echo "Refusing unrelated export entry: $child" >&2
                        exit 1
                        ;;
                esac
            done < <(find "$path" -mindepth 1 -maxdepth 1 -print0)
            (( found )) || return
        fi
    fi
    rm -rf -- "$path"
}

safe_file() {
    local path=$1 parent=$1
    [[ ! -L $path ]] || { echo "Refusing symlink: $path" >&2; exit 1; }
    while [[ $parent != / ]]; do
        parent=${parent%/*}
        [[ -n $parent ]] || parent=/
        [[ ! -L $parent ]] || {
            echo "Refusing symlink parent: $parent" >&2
            exit 1
        }
    done
    rm -f -- "$path"
}

for unit in \
    forcad-audit-archive.timer \
    forcad-audit-archive.service \
    forcad-ssh-flows.service; do
    systemctl disable --now "$unit" 2>/dev/null || true
done
systemctl daemon-reload 2>/dev/null || true

for path in \
    /etc/rsyslog.d/30-forcad-audit-collector.conf \
    /etc/systemd/system/forcad-audit-archive.service \
    /etc/systemd/system/forcad-audit-archive.timer \
    /etc/systemd/system/forcad-ssh-flows.service; do
    safe_file "$path"
done
safe_tree /etc/forcad/audit-collector
safe_tree /var/log/forcad/audit
if [[ -n $export_dir ]]; then
    safe_tree "$export_dir" 1
fi
