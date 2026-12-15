# Checkers

[Documentation index](../README.md#documentation)

Create a private `checkers/<service>/` directory and make its checker entrypoint executable. Declare additional Python dependencies in `deployment/docker/worker/requirements.txt` before building the worker. Set the task's relative `checker` path in [configuration](CONFIGURATION.md). The worker mounts checkers at `/checkers` and installs Python dependencies at `/opt/checkers/bin`.

The worker uses Python 3.15 on Alpine Linux with musl. Build native checker binaries for musl or link them statically; glibc binaries need a compatible custom worker image. Python extensions are installed in the worker image. Do not copy a host virtual environment into `/opt/checkers`.

Start from [Skills](../example_game_service/README.md). Its checker uses `http.client` and checklib, two PFR locations, bounded HTTP calls and a local smoke test. Run `make -C backend test-checker` to install the worker dependencies in a local virtual environment and test the checker.

## Arguments

The worker starts each action as a separate process and passes arguments without a shell:

```text
checker check HOST
checker put HOST PRIVATE_DATA FLAG PLACE
checker get HOST PRIVATE_DATA FLAG PLACE
```

For PUT, `PRIVATE_DATA` starts as a random 40-character lowercase hexadecimal identifier. `FLAG` is 31 uppercase ASCII letters or digits followed by `=`; its first character is the uppercase first character of the task name, so task names must start with an ASCII letter or digit. `PLACE` is a random integer from 1 through the task's `places`. GET receives the saved private data, flag, and place for a previously stored flag.

## Output and exit codes

For CHECK, GET, and failed PUT, stdout is the public status message and stderr is private diagnostic text. Never put credentials or flag values in public messages.

A successful PUT stores output according to `checker_type`:

| Type | stdout | stderr | Data passed to GET |
| --- | --- | --- | --- |
| `hackerdom` (default) | Private retrieval data | Diagnostics | Trimmed stdout |
| `pfr` | Public retrieval hint | Private retrieval data | Trimmed stderr |
| `nfr` | Ignored for retrieval | Diagnostics | Original PUT identifier |

The admin service editor offers these three types. Editing an imported service
preserves its existing tag combination unless you choose a different type.

Checker tags are separated with underscores. If both `nfr` and `pfr` are present, `nfr` takes precedence for stored data. PFR hints are exposed through `GET /api/v1/client/attack_data/`. Keep successful PUT output free of debug lines because ForcAD stores it as retrieval data.

A public PFR hint may contain up to **2048 UTF-8 bytes** by default, after trimming surrounding whitespace. An oversized hint makes that PUT `110 CHECK_FAILED`. The worker records the size and limit for the organizer and saves no flag for that PUT. It never truncates the hint. The limit does not apply to private retrieval data. The normal SLA rules below still apply.

| Exit code | Meaning |
| --- | --- |
| `101` | UP: action succeeded |
| `102` | CORRUPT: stored flag is absent or altered |
| `103` | MUMBLE: invalid service behavior or data |
| `104` | DOWN: service is unavailable |
| `110` | CHECK_FAILED: checker or platform could not complete the check |

Exit code `0` is not success. Unsupported codes become `CHECK_FAILED`; an action exceeding `checker_timeout` becomes `DOWN`. With `extra_checks = 0`, each completed workflow contributes one SLA check even if it ends as `CHECK_FAILED`; only UP counts as passed. Recovery of an expired job records `CHECK_FAILED` without changing SLA counters.

With experimental `game.extra_checks > 0`, the main classic workflow and additional CHECK-only jobs form one round observation. A confirmed service failure fails the observation. If there is no confirmed service failure but a job returns `CHECK_FAILED`, the observation is `CHECK_FAILED` and SLA counters do not change. Extra jobs never run PUT or GET, so CHECK must support concurrent calls to the same service.

## API path aliases

For compatibility, NGINX rewrites these paths internally:

- `GET /attack_data`, `/attack_data/`, `/api/attack_data`, `/api/attack_data/`, `/api/v1/attack_data`, and `/api/v1/attack_data/` route to `/api/v1/client/attack_data/`.
- `PUT /api/flags`, `/api/flags/`, `/api/v1/flags`, and `/api/v1/flags/` route to `/flags/`.

Rewrites preserve the method, body, and query string.

## Pre-final practice readiness

Before the final, run the read-only preflight from a worker container against
one active practice/NPC team and one active task:

```sh
./control.sh compose exec --index 1 worker forcad checker-readiness \
  --task "SERVICE NAME" --npc "PRACTICE NPC"
```

`--index` is the Compose worker replica index (1-based). Use the exact configured
NPC and task names. The command prints `READY` only if that specific worker
resolves the task's configured checker path to a regular executable file and
persisted logs show successful CHECK, the configured number of PUTs, and the
configured number of GETs for that NPC/task.

Evidence requires a current practice session with no finalization/reset in
progress. It counts only successful (`101`), non-timeout action logs joined to
completed worker dispatches and a published round snapshot, with payloads that
match the active NPC, task configuration, and current session generation. This
includes classic rounds and Blitz's completed, separately scheduled non-round
`check_gets` dispatches, even if a dispatch finishes after its round snapshot
was published. Missing logs, unpublished rounds, unfinished dispatches, prior
generations, and final-game history do not count. The check uses a read-only
PostgreSQL transaction and does not run checker code, send HTTP requests, write
flags, or change game/final state.

Run the command on each worker to check its local executable. The hostname
identifies where the path was checked; action logs are shared across workers
and do not prove which replica ran a checker. GET needs existing flags: let
practice complete successful PUTs, then wait for a successful GET.
In Blitz, a negative `get_period` disables the CHECK/GET dispatch, zero is
invalid, and a positive period schedules it; the CLI distinguishes disabled or
not-yet-recorded dispatches from failed action evidence. The command never
targets a player team or accepts a host or command argument.

## Execution and limits

In classic mode, CHECK runs first. If it succeeds, PUT and GET branches can run concurrently. PUTs can run concurrently; GETs run sequentially and stop at the first failed GET. Blitz mode schedules PUT-only and CHECK/GET workflows separately. Actions cannot rely on shared process or in-memory state. A selected GET round with no flags skips retrieval.

Open a service cell on the public scoreboard to browse all published verdicts for that team and service, newest first. Up to ten rounds are visible at once; scroll down to load older ones. Phones show each round as a card, with no sideways scrolling. Opening a cell in a past round starts there.

Each round shows the final status code and public checker message in its original language. If the message is empty, `101 UP` shows `OK`; other statuses show `-`.

For each submission round, `+FP` and `+FLAGS` show what the team earned and captured on that service. `-FP` and `-FLAG` show what opponents earned and captured from it. With inflation, opponents can earn more FP than the team loses. Captures count in the round they were accepted, not the round the flag was planted. `0` is a known zero; `-` means the historical value is unavailable.

Use Admin → Services to inspect per-action CHECK/PUT/GET counts for a team and service. These are counts, distinct from round score deltas (`+FP`, `+FLAGS`, `-FP`, `-FLAG`). See [Inspect checker results](OPERATIONS.md#inspect-checker-results) for filters, missing-journal behavior, and round evidence.

The default worker allows eight concurrent checker processes, 1 MiB combined output per action, and a 1024 MiB address-space limit per process on Linux. The per-action timeout and total workflow deadline are separate. On Linux, timed-out processes receive termination followed by a forced process-group kill if needed. These limits do not make a checker a security sandbox.

Install only trusted organizer checker code and dependencies. A checker runs as the worker's operating-system identity and can access files and network destinations available to that identity. Never run participant-supplied programs in a worker. Supporting untrusted programs requires a separate execution identity, credential-free mounts, and restricted network access.

Team addresses are organizer-managed literal IPv4 or IPv6 addresses; private game networks intentionally remain valid. Keep requests on the assigned service endpoint, disable redirects and proxies unless explicitly needed, and bound each request and the whole action. The runner cannot enforce HTTP or DNS behavior in arbitrary checker code; stronger restrictions require deployment network isolation.

The runner removes reserved platform connection variables (`DATABASE_*`, `POSTGRES_*`, `PGBOUNCER_*`, `NATS_*`, `FORCAD_RUNTIME_DB_*`, NATS and Redis URLs and passwords), admin credentials, the control token, configuration path, and libpq credential-file settings from the child environment. OS settings and checker-specific variables remain available; `env_path` prepends the executable search path. This reduces accidental secret propagation but does not prevent a trusted checker from accessing other resources available to its worker identity.

Successful PUT stdout is stored according to the checker protocol, not used as a status message. For other actions, the board verdict and history use the same public text: the worker masks flag-shaped strings and the exact flag and private data passed to that action. It cannot identify arbitrary credentials, fragments, or encoded values; send those only to stderr.

See [Operations](OPERATIONS.md) for deployment settings. The implementation is in the [process runner](../backend/internal/adapter/secondary/checker/checker.go) and [workflow worker](../backend/internal/worker/checker/worker.go).
