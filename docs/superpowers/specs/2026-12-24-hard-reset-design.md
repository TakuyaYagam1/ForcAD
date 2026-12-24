# Hard Reset After Final Game

## Intent

Add an admin-only `Hard reset` action beside `Game settings`. It is visible only after a final game has finished. The action first downloads a private backup archive, then resets the game state to a fresh initialized session while preserving the configured teams, services, tokens, and game settings.

## Goals

- Make the reset available from the admin UI without restarting Compose.
- Require an explicit confirmation dialog.
- Export the completed game before any destructive reset step.
- Reset flags, FP, stolen/lost counters, checker logs/jobs, round snapshots, announcements, freeze state, and runtime session state.
- Preserve `GameConfig`, `Teams`, `Tasks`, team tokens, logos, and editable settings.
- Reinitialize every `TeamTasks` cell with each task's default score and unknown status.
- Clear shared Redis live-scoreboard/cache state so old frames cannot reach clients.
- Make the next practice/final start possible immediately.
- Keep the existing public freeze behavior and admin live behavior unchanged.

## Non-goals

- No reset button during a running, paused, or practice-only game.
- No deletion of teams, services, tokens, logos, or settings.
- No Compose/container restart.
- No replacement of the existing backup export/restore feature.

## Constraints

- Hard reset is allowed only when runtime phase is `finished` and the session is not practice-only.
- Export must finish successfully before reset starts. If export fails, the database must remain untouched. A completed browser response is sufficient; no second manual acknowledgement is required.
- Reset is rejected while `results_pending` is true; all final checker results must be settled first.
- Reset requires the current session generation and explicit `confirm: true`.
- Existing migration/schema ledger and unrelated database tables must remain untouched.
- Redis/cache invalidation is best-effort after the PostgreSQL commit; failures are reported and retryable.
- Already-connected clients receive a new-generation `init_scoreboard` event after reset; reconnecting clients fetch the same new snapshot.
- Public routes must not expose the archive or reset operation.

## Approach

Use the existing backup export endpoint from the frontend, then add a dedicated backend `hard_reset` admin game action. The frontend awaits the archive download before invoking the reset action, so the operator has a local archive before destructive work begins. The backend performs one database transaction that clears game state but leaves configuration, teams, and tasks intact, reinitializes team-task cells, bumps the generation, and clears freeze fields. The reset clears all ephemeral competition tables (`Flags`, `StolenFlags`, `TeamTasksLog`, `CheckerJobs`, `CheckerActionLogs`, `DispatchRuns`, `GameRoundSnapshots`, `ScheduleHistory`, and `PublicAnnouncements`), then clears shared Redis live-scoreboard keys and publishes a new-generation `init_scoreboard` event. `GameConfig.start_time` remains unchanged; final start is immediately available after reset, while practice start remains governed by the existing scheduled-start rule and can be enabled by editing the schedule in Game settings.

Alternative frontend-only reset was rejected because it cannot clear PostgreSQL/Redis safely. Reusing the existing CLI reset was rejected because it truncates `GameConfig`, `Teams`, and `Tasks` and requires Compose/terminal access.

## User-visible behavior

Admin Game toolbar after a finished final:

```text
[Pause] [End game] [Publish announcement] [Game settings] [Hard reset]
```

Clicking `Hard reset` opens a destructive confirmation. On confirmation:

1. browser downloads `hard-reset-<timestamp>.tar.gz` through the existing backup endpoint;
2. backend receives `hard_reset` with the current generation and confirmation;
3. backend clears runtime game data and recreates the initial team-task matrix;
4. admin runtime returns to `waiting`, round `0`, generation incremented;
5. the admin page refreshes its settings/scoreboard queries and the normal `Start final` control becomes available; `Start practice` remains available only when the preserved schedule is still in the future.

## Components

- API action schema: add `hard_reset` to the existing admin game action enum.
- Backend game port/usecase: add `HardReset(ctx, generation) error` with final-game guard and state error responses.
- PostgreSQL GameStore: add a reset operation that locks initialization, truncates only game-state tables, preserves configuration/team/task rows, resets the session, and recreates `TeamTasks`.
- Websocket/cache adapter: add an explicit live-scoreboard cache reset for Redis keys and local in-memory frame state.
- HTTP handler: dispatch `hard_reset`, return the post-reset runtime status.
- Frontend GameControls: show the button only for a finished non-practice game, export first, then call the mutation, refresh runtime/scoreboard queries, and surface export/reset errors.
- Admin translations: confirmation, progress, success, and failure messages.

## Acceptance

- A finished final shows `Hard reset`; waiting/running/paused/practice states do not.
- Cancel leaves the game unchanged.
- Export failure prevents reset.
- Confirmed reset preserves teams, services, logos, tokens, and settings; clears game rows and counters; creates initial team-task cells.
- A second final/practice can start without Compose restart.
- Redis live-scoreboard keys and in-memory frame cache are empty after reset.
- Backend focused tests and frontend lint/test/build pass.
