# Skills: a ForcAD service and checker

**EVERY GAME SERVICE MUST START WITH ONE COMMAND ON A FRESH VULNBOX. NO `.env` FILE, MANUAL SECRET GENERATION, DATABASE SETUP OR PER-TEAM EDITS.**

From the supplied `service/` directory, with Docker and the Compose plugin installed:

```sh
docker compose up -d --build
```

Ship the same directory to every team. Compose starts PostgreSQL, the preview worker, the API and nginx. The API applies its migrations on startup. Only nginx publishes a port (TCP/8081 on all host interfaces). Run this on an isolated game network. The PostgreSQL credentials are public constants, not a security boundary: only the API and PostgreSQL share the internal database network. Never reuse these values for player accounts, signing keys or organizer infrastructure.

Skills is the patched GCC qualifications registry. Organizations issue credentials and holders publish portfolios. **Give teams only `service/`**. Never ship initialized volumes, the checker, retrieval data or board configuration.

PostgreSQL sets the password only when initializing an empty data volume. For an existing installation with a different password, change the database role's password before switching configurations. Rebuilding the container does not update that role.

## Prepare the vulnbox image

**Install each service's required tools on every vulnbox and put them on the player's `PATH`.** For example, Skills uses Go to run ogen, sqlc and Wire, so `go` must be on the player's `PATH` on the host.

## Run a local round trip

After startup, open [Skills](http://127.0.0.1:8081/). On the organizer's workstation, run these commands from the ForcAD root with Python 3.11+ and Make:

```sh
make -C backend checker-env
backend/.cache/checker/bin/python example_game_service/smoke.py
docker compose -f example_game_service/service/docker-compose.yml down
```

The smoke test is optional and is not part of team deployment. If 8081 is busy during local testing, `export SKILLS_PORT=18081` before starting Compose and running the test. For a routed game, see the [ten-team deployment](../deployment/demo/README.md).

The smoke test writes disposable data. It starts CHECK, PUT and GET as separate processes, checks the public ID against the saved private state, and requires CORRUPT for a different expected flag in **both** places. It never prints private data. `docker compose down` retains the PostgreSQL and portfolio volumes. Use `docker compose logs backend` for diagnostics.

## What the checker verifies

| Action | Behavior |
| --- | --- |
| CHECK | Verify health, registration, login and refresh, organization membership, qualification and portfolio operations. A working `/healthz` alone does not earn UP. |
| PUT, place 1 | Issue a credential with the flag in `evidence_note`. Read it back as the holder. |
| PUT, place 2 | Create a portfolio with the flag in `holder_message`. Read back its private recommendation. |
| GET | Decode the original state, authenticate again and compare the stored value exactly. Do not repair a missing object or replace the flag. |

[checker.py](checker/checker.py) owns the scenarios, [client.py](checker/client.py) owns HTTP and deadlines, and [protocol.py](checker/protocol.py) validates arguments and versioned retrieval state. The HTTP transport is Python's `http.client`. Each outgoing request uses `checklib.rnd_useragent()` from the [worker dependencies](../deployment/docker/worker/requirements.txt). The client skips empty values and immediate repeats within one action. Separate CHECK, PUT and GET processes can choose the same value. User-Agent is not proof of client identity.

The [OpenAPI document](service/backend/api/openapi.yml) defines the HTTP contract. Edit the schema or SQL sources rather than generated code; regenerate from `service/` with `make generate`.

## Accounts and private state

- Generate each **new** login and password independently with `secrets`. Skills uses `token_hex(12)` for a lowercase login and `token_urlsafe(32)` for the password. Use the same validation rules as ordinary users. Do not reserve a checker prefix, derive secrets from a flag, team or round, or depend on a pre-created account. A special namespace can accidentally receive different permissions or bypass validation.
- Reuse the saved credentials for GET. A fresh password on every request would make old flags unreadable. Accounts and objects must survive at least the flag lifetime and a service restart. Do not rely on worker-local files, cookies from the previous process or mutable globals.
- On successful PFR PUT, **stdout is public**: only the credential or portfolio UUID. Stderr is the private JSON containing version, place, login, password and object ID. Do not capture both streams in a shared log. On failure, return a short public verdict, not a response body or traceback. See the [ForcAD protocol](../docs/CHECKERS.md).

## Timing and verdicts

The worker gives each action 20 seconds. The client uses a monotonic 16-second budget and at most 48 requests. Each socket operation gets at most 1.5 seconds, capped by the remaining budget. The margin covers process startup and result delivery. A socket timeout alone does not bound a multi-request sequence.

There is no unconditional sleep between requests. A completed synchronous write is verified immediately. If adapting to an asynchronous service, poll only while its state is pending, stop on a terminal state, cap every wait by the time left, and recompute that time before the next request. Do not blindly retry writes: a lost response does not imply a failed commit. Test with concurrent CHECK, PUT and GET and with a slow or unavailable service before choosing a round duration.

| Exit | Meaning |
| --- | --- |
| 101 UP | The full action succeeded. This is not shell exit 0. |
| 102 CORRUPT | A previously stored flag is missing, changed or no longer accessible. |
| 103 MUMBLE | The service answered but broke the contract, including a failed immediate readback. |
| 104 DOWN | Transport failure, timeout, HTTP 429 or 5xx. |
| 110 CHECK_FAILED | Bad checker arguments, invalid private state or an internal checker error. |

## Connect to ForcAD

[checker/config.yml](checker/config.yml) contains the ForcAD `tasks:` section, not a standalone game configuration. If you already have tasks, append only the Skills list item under the existing `tasks:` key. Do not put credentials in this public file. The checker itself does not read YAML.

The [application example](../config/config.yml.example) and [infrastructure example](../infrastracture/settings.example.toml) already include Skills. The network deployment mounts `checker/` read-only. For manual application setup with an empty local checker directory:

```sh
mkdir checkers
cp example_game_service/checker/*.py checkers/
chmod 755 checkers/checker.py
```

For a private event, put each checker in its own `checkers/<service>/` directory, remove the example `tasks.source` in TOML and use `<service>/checker.py`. Only entrypoints need execute permission. Change the task configuration before initializing the game. Keep `checkers/` out of Git and out of team images.
