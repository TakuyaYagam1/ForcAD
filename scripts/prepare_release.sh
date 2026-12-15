#!/usr/bin/env bash
set -e

SCRIPTS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
source "${SCRIPTS_DIR}/vars.sh"

RELEASE_DIR="ForcAD_${VERSION}"
stage="$(mktemp -d "${BASE_DIR}/.release.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
cd "$stage"

while read -r file; do
  echo "$file"
  mkdir -p "${RELEASE_DIR}/$(dirname "${file}")"
  cp -a "${BASE_DIR}/${file}" "${RELEASE_DIR}/${file}"
done <"${SCRIPTS_DIR}/BOM.txt"

find "${RELEASE_DIR}" -type d \( \
  -path "${RELEASE_DIR}/backend/load_test/reports" -o \
  -name '__pycache__' -o \
  -name '.cache' -o \
  -name '.mypy_cache' -o \
  -name '.pytest_cache' -o \
  -name '.ruff_cache' -o \
  -name '.venv' -o \
  -name 'node_modules' -o \
  -name '.pnpm-store' \
\) -prune -exec rm -rf {} +

find "${RELEASE_DIR}" -type f \( \
  \( -path "${RELEASE_DIR}/backend/db/test_data/*" ! -name 'championship-demo.tar.gz' \) -o \
  -name '*.pyc' -o \
  -name '*.pyo' -o \
  -name '*.env' -o \
  -name '.env' -o \
  \( -name '.env.*' ! -name '.env.example' \) -o \
  \( -name 'config.yml' \
    ! -path "${RELEASE_DIR}/backend/integration_test/fixtures/config.yml" \
    ! -path "${RELEASE_DIR}/example_game_service/checker/config.yml" \) -o \
  -name 'config_backup*.yml' -o \
  -name '*.tsbuildinfo' -o \
  -name '.DS_Store' \
\) -delete

sed -i \
  -e '/^This documentation is for the latest/d' \
  -e '/^> This documentation is for the latest/d' \
  "${RELEASE_DIR}/README.md"

zip -r "${RELEASE_DIR}.zip" "${RELEASE_DIR}"
mv -- "${RELEASE_DIR}.zip" "${BASE_DIR}/"
