.PHONY: build install-deps generate generate-check migrate-up migrate-down

FORCAD_BACKEND := $(abspath $(dir $(lastword $(MAKEFILE_LIST)))/../../../backend)

build:
	go build -buildvcs=false ./...

install-deps:
	go mod download
	go install tool

generate:
	go tool ogen -clean -package api -target internal/adapter/primary/http/api -config codegen/ogen.yml api/openapi.yml
	rm -f internal/adapter/secondary/postgres/sqlc/*.sql.go
	go tool sqlc generate -f codegen/sqlc.yml
	go tool wire gen ./internal/bootstrap
	go -C "$(FORCAD_BACKEND)" run ./tools/codestyle --fix "$(CURDIR)/internal"

generate-check:
	./scripts/generate-check.sh

migrate-up:
	go run ./cmd/skills migrate

migrate-down:
	go run ./cmd/skills migrate-down
