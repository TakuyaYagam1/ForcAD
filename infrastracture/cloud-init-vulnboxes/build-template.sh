#!/bin/bash
# Сборка шаблона Proxmox из Debian 13 genericcloud с обновлёнными пакетами,
# docker и sudo. Запускать на ноде Proxmox от root.
#   ./build-template.sh            — собрать (упадёт, если TEMPLATE_ID занят)
#   ./build-template.sh --force    — удалить существующий шаблон и пересобрать
#   ./build-template.sh --refresh  — перекачать исходный образ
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
[ "$(id -u)" -eq 0 ] || die "нужен root"
[ -s /etc/ssl/certs/ca-certificates.crt ] || die "на хосте нет /etc/ssl/certs/ca-certificates.crt"
for c in qm pvesm virt-customize qemu-img curl sha512sum; do
    command -v "$c" >/dev/null || die "нет $c (apt install libguestfs-tools curl)"
done

mkdir -p "$WORK_DIR"
BUILD_IMG="$WORK_DIR/${TEMPLATE_NAME}.qcow2"

# --- 1. Образ: локальный файл или скачивание ---
if [ -n "${IMAGE_FILE:-}" ]; then
    BASE_IMG="$IMAGE_FILE"
    [ -f "$BASE_IMG" ] || die "IMAGE_FILE не найден: $BASE_IMG"
    echo ">> Локальный образ: $BASE_IMG"
else
    BASE_IMG="$WORK_DIR/$(basename "$IMAGE_URL")"
    if [ ! -f "$BASE_IMG" ] || [ "$REFRESH" -eq 1 ]; then
        echo ">> Скачиваю $IMAGE_URL"
        curl -fL --retry 3 -o "$BASE_IMG.part" "$IMAGE_URL"
        mv "$BASE_IMG.part" "$BASE_IMG"
    fi
fi
IMG_NAME="$(basename "$BASE_IMG")"

# --- 2. Проверка SHA512 ---
# Порядок: IMAGE_SHA512 (хеш строкой или путь к SHA512SUMS)
#        -> SHA512SUMS рядом с образом
#        -> SHA512SUMS с сервера (dirname IMAGE_URL)
#        -> SKIP_CHECKSUM=yes
sums_lookup() { awk -v f="$IMG_NAME" '{n=$2; sub(/^\*/,"",n)} n==f{print $1; exit}' "$1"; }

IMAGE_SHA512="${IMAGE_SHA512//[[:space:]]/}"   # пробелы/табы/CR при копипасте
EXPECTED=""
if [ -n "${IMAGE_SHA512:-}" ]; then
    if [[ "${IMAGE_SHA512,,}" =~ ^[0-9a-f]{128}$ ]]; then
        EXPECTED="$IMAGE_SHA512"; SRC="IMAGE_SHA512"
    elif [ -f "$IMAGE_SHA512" ]; then
        EXPECTED="$(sums_lookup "$IMAGE_SHA512")"; SRC="$IMAGE_SHA512"
    else
        die "IMAGE_SHA512 — не 128-символьный хеш и не файл (длина ${#IMAGE_SHA512}): $(printf '%q' "$IMAGE_SHA512")"
    fi
elif [ -f "$(dirname "$BASE_IMG")/SHA512SUMS" ]; then
    SRC="$(dirname "$BASE_IMG")/SHA512SUMS"; EXPECTED="$(sums_lookup "$SRC")"
elif [ "${SKIP_CHECKSUM:-no}" != "yes" ]; then
    SRC="$(dirname "$IMAGE_URL")/SHA512SUMS"
    SUMS_TMP="$(mktemp)"
    curl -fsSL "$SRC" -o "$SUMS_TMP" || { rm -f "$SUMS_TMP"; die "не скачать $SRC — задай IMAGE_SHA512 или SKIP_CHECKSUM=yes"; }
    EXPECTED="$(sums_lookup "$SUMS_TMP")"; rm -f "$SUMS_TMP"
fi

if [ "${SKIP_CHECKSUM:-no}" = "yes" ] && [ -z "$EXPECTED" ]; then
    echo "!! ВНИМАНИЕ: проверка хеша пропущена (SKIP_CHECKSUM=yes)"
else
    [ -n "$EXPECTED" ] || die "в $SRC нет хеша для $IMG_NAME"
    echo ">> Проверяю SHA512 ($SRC)"
    echo "$EXPECTED  $BASE_IMG" | sha512sum -c - \
        || die "хеш не совпал$( [ -z "${IMAGE_FILE:-}" ] && echo ', запусти с --refresh')"
fi

cp -f "$BASE_IMG" "$BUILD_IMG"

# --- 3. Кастомизация образа ---
ENV_FILE="$(mktemp)"
trap 'rm -f "$ENV_FILE"' EXIT
{
    for v in APT_MIRROR_BUILD APT_SECURITY_MIRROR_BUILD DOCKER_FROM DOCKER_CE_REPO_BUILD EXTRA_PACKAGES; do
        printf '%s=%q\n' "$v" "${!v}"
    done
} > "$ENV_FILE"

echo ">> virt-customize (обновление пакетов, docker, sudo)"
export LIBGUESTFS_BACKEND=direct
virt-customize -a "$BUILD_IMG" --smp 2 --memsize 2048 \
    --timezone "$TIMEZONE" \
    --upload "$ENV_FILE:/root/build.env" \
    --upload "/etc/ssl/certs/ca-certificates.crt:/root/host-ca.crt" \
    --upload "$DIR/lib/customize-guest.sh:/root/customize-guest.sh" \
    --run-command "bash /root/customize-guest.sh"

virt-sparsify --in-place "$BUILD_IMG" 2>/dev/null || true

# --- 4. Создаём шаблон ---
if qm status "$TEMPLATE_ID" >/dev/null 2>&1; then
    [ "$FORCE" -eq 1 ] || die "VMID $TEMPLATE_ID занят (используй --force)"
    echo ">> Удаляю старый шаблон $TEMPLATE_ID"
    qm destroy "$TEMPLATE_ID" --purge
fi

echo ">> Создаю ВМ $TEMPLATE_ID"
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
echo ">> Готово: шаблон $TEMPLATE_ID ($TEMPLATE_NAME)"
