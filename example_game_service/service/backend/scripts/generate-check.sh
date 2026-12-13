#!/bin/sh
set -eu

backend_dir=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
work_dir=$(mktemp -d "${TMPDIR:-/tmp}/skills-generate.XXXXXX")
trap 'rm -rf -- "$work_dir"' EXIT HUP INT TERM

for path in api codegen config db internal go.mod go.sum
do
	if [ ! -e "$backend_dir/$path" ]; then
		printf 'generation input is missing: %s\n' "$path" >&2
		exit 1
	fi
	cp -a "$backend_dir/$path" "$work_dir/$path"
done
(
	cd "$work_dir"
	make -f "$backend_dir/Makefile" generate
)

for generated_path in \
	internal/adapter/primary/http/api \
	internal/adapter/secondary/postgres/sqlc \
	internal/bootstrap/wire_gen.go
do
	if [ ! -e "$work_dir/$generated_path" ]; then
		printf 'generated output is missing: %s\n' "$generated_path" >&2
		exit 1
	fi
	if ! diff -ru "$backend_dir/$generated_path" "$work_dir/$generated_path"; then
		printf 'generated output differs: %s\n' "$generated_path" >&2
		exit 1
	fi
done

printf 'generated files are up to date\n'
