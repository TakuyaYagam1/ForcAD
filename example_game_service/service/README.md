# Skills

Skills is an international qualifications registry. Organizations issue credentials, holders manage their portfolios, and recipients can read the public details of a credential.

## Components

- `backend` - Go API, PostgreSQL migrations, and preview mode
- `frontend` - static HTML, CSS, and JavaScript served by nginx
- `docker-compose.yml` - PostgreSQL, backend, preview, and frontend

Business endpoints use `/api/v1`. Healthcheck is available at `/healthz`. Frontend is published on host port `8081`. Backend also listens on `8081` inside the compose network and is not published directly.

## Source of truth

The following files define the fixed service contract and do not need to be changed:

- `backend/api/openapi.yml`
- `backend/codegen/`
- `backend/db/migrations/`
- `backend/internal/bootstrap/wire.go`
- `backend/go.mod`
- `backend/go.sum`
- `backend/Dockerfile`
- `frontend/Dockerfile`
- `docker-compose.yml`
- `frontend/`

## Generated code

Skills uses `go tool` to run ogen, sqlc and Wire. Install [Go](backend/go.mod) on each vulnbox and make sure `go` is on the player's `PATH`.

The following paths are generated and must not be edited manually:

- `backend/internal/bootstrap/wire_gen.go`
- `backend/internal/adapter/primary/http/api/`
- `backend/internal/adapter/secondary/postgres/sqlc/`

When a fix requires generated code to change, update the corresponding OpenAPI, SQL query, or Wire source and run `make generate`. Run `make generate-check` to compare the checked-in files with a fresh generation in a temporary directory.

## UP

Start the service with `docker compose up -d --build`. No `.env` file or manual database setup is required. To also wait for healthy containers, use:

```sh
make up
```

Up one component and its dependencies:

```sh
make up backend
make up frontend
make up preview
```

## Updates during a round

Rebuild and up all components:

```sh
make rebuild
```

Rebuild and up only changed components:

```sh
make rebuild backend
make rebuild frontend
make rebuild preview
```

Restart all components or one selected component:

```sh
make restart
make restart backend
```

## Diagnostics

```sh
make status
make status backend
make logs
make logs backend
```

Stop the service:

```sh
make down
```

You can use `docker` or `docker compose` directly, but the `Makefile` saves you from typing out the full commands every time
