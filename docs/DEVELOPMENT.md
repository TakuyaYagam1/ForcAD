# Development

See the [README documentation index](../README.md#documentation) for the other project guides.

## Toolchain

Use the Go version in [backend/go.mod](../backend/go.mod). CI uses Node 26.13.1, Python 3.15.2, and pnpm 12.21.0; pnpm is declared in the [API](../api/package.json) and [frontend](../frontend/package.json) manifests. Python supports code generation, test tools, and checkers. Infrastructure rendering requires Python 3.11 or later; generated host installers support Debian 12 and 13. GNU Make is required. Docker with the Compose plugin is required for integration and deployment checks.

Frontend builds and browser-test type checks use the native TypeScript 7 compiler (`typescript-compiler`). ESLint uses the TypeScript 6 JavaScript API required by `typescript-eslint`; keep these versions separate until its parser supports 7.

## Install dependencies

From the repository root:

```sh
make -C backend sync
make -C frontend sync
```

Backend sync prepares `api/.venv`, installs the pinned schema-generation tools, downloads Go modules, and installs backend linters. Frontend sync installs its code-generation tools and frozen pnpm lockfile.

## Code generation

Author the API contract in `api/index.yml`, `api/routes/`, and `api/components/`. From the repository root, run the focused target for one client or the full target before reviewing generated files:

| Command | Generated code |
| --- | --- |
| `make -C backend oapi-generate` | Go server |
| `make -C frontend oapi-generate` | Frontend API client |
| `make -C backend generate` | Go server, sqlc queries, and Wire wiring |
| `make -C frontend generate` | Frontend API client |

Run both components' `generate` targets after a shared contract change. The OpenAPI generator bundles the contract for ogen and Orval, then removes temporary `api/openapi.yml` and `api/components/schemas.yml` files. Review output under `backend/internal/adapter/primary/http/api`, `backend/internal/adapter/secondary/postgres/sqlc`, `backend/internal/bootstrap/wire_gen.go`, and `frontend/src/shared/api/generated`.

The Go generator emits only the HTTP server. Keep methods for the same path under
one template: changing only a path parameter's name does not make a separate route.

Use standard HTTP methods for routes consumed by the frontend. The OpenAPI 3.2.1
contract supports custom methods in `additionalOperations`, and ogen generates
their Go handlers, but Orval 8.48 does not generate client calls for them.

## Backend

The Go module is in `backend/`: `cmd/forcad` is the CLI entry point, `internal` contains application logic and adapters, and `db/` holds migrations and sqlc queries. From the repository root, use `make -C backend build`, `test`, `race`, or `vet` for focused checks.

The [Go formatter](../backend/tools/codestyle/README.md) splits parameter lists in declarations at four parameters. It does not split calls by argument count. In errors, the location identifies the method; the text after it identifies the failed operation. For example, `Game.UpdateGameSettings` distinguishes validation from saving the settings.

## Frontend development

From the repository root, `make -C frontend dev` starts Vite. Its `/api` and `/api/v1/events/ws` proxies use `FORCAD_BACKEND_URL`, defaulting to `http://127.0.0.1:8080`. To use the in-memory API fixture, run `pnpm --dir frontend dev:demo`; its demo login is `demo` / `demo`. See the [frontend source](../frontend/) and [theme settings](../frontend/BRANDING.md).

For a rehearsal on the real engine, start a practice match from the running ForcAD admin panel and use the scoreboard served by its Nginx. Build that frontend image with `FORCAD_FRONTEND_MODE=live` as a Docker build argument to prevent the browser from selecting in-memory demo data. For local frontend editing against the same match, set `FORCAD_BACKEND_URL` to the ForcAD origin and run `pnpm --dir frontend exec vite --mode live`.

The public standings, team directory and team profiles use the same validated active-round data. The admin scoreboard continues to display published rounds. If the event socket disconnects, the public board refreshes published results and recent events over HTTP while the socket reconnects.

The demo has 20 ranked teams and one unranked test target on the Teams page.
Each of the five services has a First Blood in both the scoreboard and the pinned events.

Use **New event** in the demo toolbar to advance one round and preview status, SLA, FP, and flag updates across the active scoreboard.
Use **Shuffle ranks** to move every team to a new rank and change every active service status, without recording flag captures.

In handwritten JS, TS, and TSX, ESLint separates an import block from the following statement and a finished `if`, `try`, or `switch` from the next statement. Consecutive imports can stay together. For steps the syntax doesn't distinguish (such as fetching a backup, naming it, and starting its download), add the blank lines by hand.

Use an expression body for a simple selector (`state => state.generation`) and a block for multiple statements.

Local `make -C frontend lint` applies ESLint layout fixes across `frontend/` before checking it. CI and `make -C frontend lint LINT_FORMAT=0` run without rewriting source files. Generated API code is checked but only its generator formats it.

## Tests

From the repository root:

```sh
make -C backend lint race test-contracts
make -C backend test-checker
make -C frontend lint test
make -C deployment test
make -C deployment e2e
```

Backend `lint` applies Go block spacing across `backend/` before running Go, SQL, and Python checks. In CI and with `make -C backend lint LINT_FORMAT=0`, it checks Go style without rewriting files. `test` runs Go unit tests; `race` enables the race detector; `test-contracts` checks shared API tooling. `test-checker` runs the [reference checker](../checkers/examples/README.md) through the Go runner. These backend targets do not start containers or run browser tests. See the [checker protocol](CHECKERS.md) for the worker contract.

Frontend `lint` runs ESLint and TypeScript checks for the app and browser tests; `test` runs Node tests. `make -C deployment test` runs backend integration tests against isolated PostgreSQL, PgBouncer, Redis, and NATS JetStream containers, then builds an isolated deployment and checks its HTTP API. `make -C deployment e2e` also requires Docker Compose and runs Playwright flows in `frontend/e2e`.

The isolated deployment accepts admin requests from its Docker IPv4 network for browser and API tests; Nginx is published only on host loopback. `scripts/test_nginx_image.sh` checks the admin CIDR restriction separately. Deployment API tests cover reads, CRUD, login/logout, authorization, validation, conflicts, pause/resume, submissions, WebSocket upgrades, and private metrics.

`make -C deployment test-monitoring` checks Grafana dashboards, replica discovery, and N/A values after source failure. `make -C deployment test-network` checks generated nftables rules and the exporter in a disposable container. See the [infrastructure checks](../infrastracture/COMMANDS.md#workstation) for host firewall, Zeek, and dashboard queries.

The [network demo](../deployment/demo/README.md) defaults to 20 team segments and supports 2 to 32. It is separate from Vite's in-memory demo and the backend load suite. For local security checks and their coverage, see [security/README.md](../security/README.md).

## Focused benchmarks

Run the runtime benchmark from `backend/`; the publisher benchmark starts its isolated test dependencies:

```sh
cd backend
go test -run='^$' -bench='^BenchmarkRuntimeConcurrent$' -benchmem -count=3 ./internal/usecase
./integration_test/scripts/run_tests.sh -run='^$' -bench='^BenchmarkPublishBatch$' -benchtime=3x -count=3
```

The runtime benchmark uses a delayed fake repository and reports overlapping-read suppression as `repo_calls/op`. The publisher benchmark includes NATS JetStream connection setup but excludes test stream setup. The integration runner enables the race detector. Use identical settings for comparisons; neither benchmark establishes production capacity.

## Load regression

From the repository root, `make -C backend test-load` runs Vegeta against an isolated production-like stack with synthetic teams, fixture services, Python checkers, and WebSocket observers. Profiles measure smoke, sustained load, spikes, endpoint steps up to 10,000 offered RPS, and a four-hour soak. Reports distinguish delivered traffic from requested load and reconcile flag responses with the database. `make -C deployment test-load` runs the same suite. See [load testing](../backend/load_test/README.md) for commands, thresholds, and measurement limits.
