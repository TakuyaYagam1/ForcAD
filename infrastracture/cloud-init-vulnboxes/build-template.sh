#!/bin/bash
# Build a Proxmox template from Debian 13 genericcloud with updated packages,
# Docker and sudo. Run as root on a Proxmox node.
#   ./build-template.sh            — build (fails if TEMPLATE_ID is already in use)
#   ./build-template.sh --force    — delete the existing template and rebuild
#   ./build-template.sh --refresh  — download the source image again
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=config.env
umask 077
. <(sed 's/\r$//' "$DIR/config.env")   # CRLF-safe

FORCE=0; REFRESH=0
for a in "$@"; do
    case "$a" in
        --force) FORCE=1 ;;
        --refresh) REFRESH=1 ;;
        *) echo "unknown arg: $a" >&2; exit 1 ;;
    esac
done

die() { echo "ERROR: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "root is required"
[ -s /etc/ssl/certs/ca-certificates.crt ] || die "/etc/ssl/certs/ca-certificates.crt is missing on the host"
for c in qm pvesm virt-customize qemu-img curl sha512sum; do
    command -v "$c" >/dev/null || die "$c is missing (apt install libguestfs-tools curl)"
done

mkdir -p "$WORK_DIR"
BUILD_IMG="$WORK_DIR/${TEMPLATE_NAME}.qcow2"

# --- 1. Image: local file or download ---
if [ -n "${IMAGE_FILE:-}" ]; then
    BASE_IMG="$IMAGE_FILE"
    [ -f "$BASE_IMG" ] || die "IMAGE_FILE not found: $BASE_IMG"
    echo ">> Local image: $BASE_IMG"
else
    BASE_IMG="$WORK_DIR/$(basename "$IMAGE_URL")"
    if [ ! -f "$BASE_IMG" ] || [ "$REFRESH" -eq 1 ]; then
        echo ">> Downloading $IMAGE_URL"
        curl -fL --retry 3 -o "$BASE_IMG.part" "$IMAGE_URL"
        mv "$BASE_IMG.part" "$BASE_IMG"
    fi
fi
IMG_NAME="$(basename "$BASE_IMG")"

# --- 2. Verify SHA512 ---
# Order: IMAGE_SHA512 (hash string or path to SHA512SUMS)
#        -> SHA512SUMS next to the image
#        -> SHA512SUMS from the server (dirname IMAGE_URL)
#        -> SKIP_CHECKSUM=yes
sums_lookup() { awk -v f="$IMG_NAME" '{n=$2; sub(/^\*/,"",n)} n==f{print $1; exit}' "$1"; }

IMAGE_SHA512="${IMAGE_SHA512//[[:space:]]/}"   # Remove spaces/tabs/CR from pasted values
EXPECTED=""
if [ -n "${IMAGE_SHA512:-}" ]; then
    if [[ "${IMAGE_SHA512,,}" =~ ^[0-9a-f]{128}$ ]]; then
        EXPECTED="$IMAGE_SHA512"; SRC="IMAGE_SHA512"
    elif [ -f "$IMAGE_SHA512" ]; then
        EXPECTED="$(sums_lookup "$IMAGE_SHA512")"; SRC="$IMAGE_SHA512"
    else
        die "IMAGE_SHA512 is neither a 128-character hash nor a file (length ${#IMAGE_SHA512}): $(printf '%q' "$IMAGE_SHA512")"
    fi
elif [ -f "$(dirname "$BASE_IMG")/SHA512SUMS" ]; then
    SRC="$(dirname "$BASE_IMG")/SHA512SUMS"; EXPECTED="$(sums_lookup "$SRC")"
elif [ "${SKIP_CHECKSUM:-no}" != "yes" ]; then
    SRC="$(dirname "$IMAGE_URL")/SHA512SUMS"
    SUMS_TMP="$(mktemp)"
    curl -fsSL "$SRC" -o "$SUMS_TMP" || { rm -f "$SUMS_TMP"; die "cannot download $SRC — set IMAGE_SHA512 or SKIP_CHECKSUM=yes"; }
    EXPECTED="$(sums_lookup "$SUMS_TMP")"; rm -f "$SUMS_TMP"
fi

if [ "${SKIP_CHECKSUM:-no}" = "yes" ] && [ -z "$EXPECTED" ]; then
    echo "!! WARNING: checksum verification skipped (SKIP_CHECKSUM=yes)"
else
    [ -n "$EXPECTED" ] || die "$SRC has no hash for $IMG_NAME"
    echo ">> Verifying SHA512 ($SRC)"
    echo "$EXPECTED  $BASE_IMG" | sha512sum -c - \
        || die "checksum mismatch$( [ -z "${IMAGE_FILE:-}" ] && echo ', run with --refresh')"
fi

cp -f "$BASE_IMG" "$BUILD_IMG"

# --- 3. Customize the image ---
ENV_FILE="$(mktemp)"
trap 'rm -f "$ENV_FILE"' EXIT
{
    for v in APT_MIRROR_BUILD APT_SECURITY_MIRROR_BUILD DOCKER_FROM DOCKER_CE_REPO_BUILD EXTRA_PACKAGES; do
        printf '%s=%q\n' "$v" "${!v}"
    done
} > "$ENV_FILE"

echo ">> virt-customize (package updates, Docker, sudo)"
export LIBGUESTFS_BACKEND=direct
virt-customize -a "$BUILD_IMG" --smp 2 --memsize 2048 \
    --timezone "$TIMEZONE" \
    --upload "$ENV_FILE:/root/build.env" \
    --upload "/etc/ssl/certs/ca-certificates.crt:/root/host-ca.crt" \
    --upload "$DIR/lib/customize-guest.sh:/root/customize-guest.sh" \
    --run-command "bash /root/customize-guest.sh"

virt-sparsify --in-place "$BUILD_IMG" 2>/dev/null || true

# --- 4. Create the template ---
if qm status "$TEMPLATE_ID" >/dev/null 2>&1; then
    [ "$FORCE" -eq 1 ] || die "VMID $TEMPLATE_ID is already in use (use --force)"
    echo ">> Removing old template $TEMPLATE_ID"
    qm destroy "$TEMPLATE_ID" --purge
fi

echo ">> Creating VM $TEMPLATE_ID"
qm create "$TEMPLATE_ID" --name "$TEMPLATE_NAME" --ostype l26 \
    --machine q35 --bios seabios --cpu "$CPU_TYPE" \
    --cores "$CORES" --memory "$MEMORY" \
    --net0 "virtio,bridge=$BRIDGE" \
    --scsihw virtio-scsi-single \
    --agent enabled=1,fstrim_cloned_disks=1 \
    --serial0 socket --vga serial0 \
    --citype nocloud

qm set "$TEMPLATE_ID" --scsi0 "$STORAGE:0,import-from=$BUILD_IMG,cache=writeback,discard=on,iothread=1,ssd=1"
qm set "$TEMPLATE_ID" --ide2 "$STORAGE:cloudinit" --boot order=scsi0
qm disk resize "$TEMPLATE_ID" scsi0 "$DISK_SIZE"
qm set "$TEMPLATE_ID" --description "Debian 13 A/D template, built $(date -Is)"
qm template "$TEMPLATE_ID"

rm -f "$BUILD_IMG"
echo ">> Done: template $TEMPLATE_ID ($TEMPLATE_NAME)"
