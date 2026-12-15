#!/bin/sh
set -eu
umask 022

go_version=1.27.5
go_sha256=174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91
go_dir="/opt/forcad-toolchain/go${go_version}"
go_bin="${go_dir}/bin/go"
expected_version="go version go${go_version} linux/amd64"

if [ -e "$go_dir" ] || [ -L "$go_dir" ]; then
    [ -x "$go_bin" ] || { echo "Unexpected Go toolchain at $go_dir" >&2; exit 1; }
    [ "$("$go_bin" version)" = "$expected_version" ] || {
        echo "Unexpected Go version at $go_dir" >&2
        exit 1
    }
else
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT HUP INT TERM
    archive="$tmp/go.tar.gz"
    curl --fail --silent --show-error --location \
        "https://go.dev/dl/go${go_version}.linux-amd64.tar.gz" -o "$archive"
    printf '%s  %s\n' "$go_sha256" "$archive" | sha256sum --check --status || {
        echo "Go archive checksum mismatch" >&2
        exit 1
    }
    tar -C "$tmp" -xzf "$archive"
    install -d -m 0755 "$(dirname "$go_dir")"
    mv "$tmp/go" "$go_dir"
fi

for tool in go gofmt; do
    link="/usr/local/bin/$tool"
    target="$go_dir/bin/$tool"
    if [ -L "$link" ]; then
        [ "$(readlink "$link")" = "$target" ] || {
            echo "Unexpected Go command link at $link" >&2
            exit 1
        }
    elif [ -e "$link" ]; then
        echo "Refusing to replace existing command: $link" >&2
        exit 1
    else
        ln -s "$target" "$link"
    fi
done

