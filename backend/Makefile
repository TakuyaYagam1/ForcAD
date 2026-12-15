GO ?= go
GOFMT ?= gofmt
NODE ?= node
PYTHON ?= python3
PNPM ?= pnpm
GOLANGCI_LINT = $(GO) tool golangci-lint
CODESTYLE = $(GO) run ./tools/codestyle
# Skills ships without the ForcAD formatter. Its generated files must match
# the pinned tools' output byte for byte; make generate-check verifies them.
define CODESTYLE_OTHER
	find .. -mindepth 1 -maxdepth 1 ! -name backend ! -name example_game_service ! -type l -exec $(CODESTYLE) $(1) {} +
	find -P ../example_game_service \
		-type d \( -name '.*' -o -name docker_volumes -o -name node_modules -o -name vendor -o -name reports \) -prune -o \
		-type f -name '*.go' \
		! -path '../example_game_service/service/backend/internal/adapter/primary/http/api/*' \
		! -path '../example_game_service/service/backend/internal/adapter/secondary/postgres/sqlc/*' \
		! -path '../example_game_service/service/backend/internal/bootstrap/wire_gen.go' -exec $(CODESTYLE) $(1) {} +
endef
LINT_FORMAT ?= $(if $(filter true 1,$(CI)),0,1)
GO_SOURCE_PACKAGES := ./cmd/... ./config/... ./db/... ./internal/... ./integration_test/... ./load_test ./tools/...
SQLFLUFF_ENV := .cache/sqlfluff
SQLFLUFF = $(CURDIR)/$(SQLFLUFF_ENV)/bin/python -m sqlfluff
LINT_DEPS := $(SQLFLUFF_ENV)/.lint-deps
CHECKER_ENV := $(CURDIR)/.cache/checker
CHECKER_DEPS := $(CHECKER_ENV)/.installed

.PHONY: sync sync-codegen build test checker-env test-checker test-load test-contracts test-integration integration race vet lint lint-go lint-sql lint-python-style fmt fmt-check style-check error-check install-tools generate oapi-generate gen-openapi gen-sqlc gen-wire

sync: sync-codegen install-tools

sync-codegen:
	PYTHON="$(PYTHON)" PNPM="$(PNPM)" bash ../api/scripts/install-tools.sh

build:
	$(GO) build -trimpath -o bin/forcad ./cmd/forcad

test:
	$(GO) test ./cmd/... ./config/... ./db/... ./internal/... ./load_test ./tools/...

checker-env: $(CHECKER_DEPS)

$(CHECKER_DEPS): ../deployment/docker/worker/requirements.txt
	$(PYTHON) -m venv "$(CHECKER_ENV)"
	"$(CHECKER_ENV)/bin/python" -m pip install -r "$<"
	@touch "$@"

test-checker: checker-env
	cd .. && "$(CHECKER_ENV)/bin/python" -B -m unittest discover -s example_game_service/tests
	PATH="$(CHECKER_ENV)/bin:$$PATH" PYTHONDONTWRITEBYTECODE=1 $(GO) test -race -count=1 ./integration_test/checker -run '^TestExample'

test-load:
	bash ./load_test/scripts/run.sh

test-contracts:
	cd ../api && $(PNPM) test

test-integration integration:
	./integration_test/scripts/run_tests.sh

race:
	$(GO) test -race ./cmd/... ./config/... ./db/... ./internal/... ./load_test ./tools/...

vet:
	$(GO) vet $(GO_SOURCE_PACKAGES)

install-tools: $(LINT_DEPS)
	$(GO) mod download
	$(GOLANGCI_LINT) version

$(LINT_DEPS): requirements.txt
	$(PYTHON) -m venv $(SQLFLUFF_ENV)
	$(SQLFLUFF_ENV)/bin/python -m pip install --only-binary=:all: -r requirements.txt
	@touch "$@"

lint: lint-go lint-sql lint-python-style

lint-go: error-check
ifeq ($(LINT_FORMAT),1)
	$(CODESTYLE) --fix --space-blocks .
else
	$(CODESTYLE) --check --space-blocks .
endif
	$(call CODESTYLE_OTHER,--check)
	$(GOLANGCI_LINT) config verify
	$(GOLANGCI_LINT) run $(GO_SOURCE_PACKAGES)

lint-sql: $(LINT_DEPS)
	$(SQLFLUFF) lint --config .sqlfluff db/migrations db/queries

lint-python-style:
	PYTHONDONTWRITEBYTECODE=1 $(PYTHON) ../scripts/check_python_style.py

fmt:
	$(GOLANGCI_LINT) fmt $(GO_SOURCE_PACKAGES)
	$(CODESTYLE) --fix --space-blocks .
	$(call CODESTYLE_OTHER,--fix)

fmt-check: style-check
	@diff=$$($(GOLANGCI_LINT) fmt --diff $(GO_SOURCE_PACKAGES)) || exit $$?; \
	if [ -n "$$diff" ]; then printf '%s\n' "$$diff"; exit 1; fi

style-check:
	$(CODESTYLE) --check --space-blocks .
	$(call CODESTYLE_OTHER,--check)

error-check:
	$(CODESTYLE) --check-errors .

generate: gen-openapi gen-sqlc gen-wire

oapi-generate gen-openapi:
	$(NODE) ../api/scripts/generate.mjs backend

gen-sqlc:
	$(GO) tool sqlc generate -f codegen/sqlc.yml
	$(GOFMT) -w -r 'interface{} -> any' internal/adapter/secondary/postgres/sqlc
	$(CODESTYLE) --fix internal/adapter/secondary/postgres/sqlc

gen-wire:
	$(GO) tool wire ./internal/bootstrap
	$(GOFMT) -w -r 'interface{} -> any' internal/bootstrap/wire_gen.go
	$(CODESTYLE) --fix internal/bootstrap/wire_gen.go
