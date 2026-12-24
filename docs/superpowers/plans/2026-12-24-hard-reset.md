# Hard Reset After Final Game Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a post-final admin Hard reset that downloads a backup, preserves configuration/team/service definitions, clears ephemeral game state, invalidates live caches, and returns the board to a fresh waiting state.

**Architecture:** Reuse the existing backup download endpoint in the browser, then call a new `hard_reset` admin game action. The backend performs a transaction-scoped game-state reset in PostgreSQL, clears Redis live-scoreboard keys and local websocket frame state, and broadcasts a new-generation `init_scoreboard` snapshot. The existing public freeze/admin-live split remains unchanged.

**Tech Stack:** Go 1.27, PostgreSQL/sqlc, Redis, ogen-generated API contracts, React/TypeScript, TanStack Query, Zustand, pnpm/Vite.

**Spec:** `docs/superpowers/specs/2026-12-24-hard-reset-design.md`

## Global Constraints

- Hard reset is available only for `phase=finished`, non-practice games, and `results_pending=false`.
- The browser must complete the existing backup download before invoking reset; export failure must leave the database untouched.
- Reset requires the current session generation and `confirm=true`.
- Preserve `GameConfig`, `Teams`, `Tasks`, tokens, logos, and settings; do not truncate them.
- Clear `Flags`, `StolenFlags`, `TeamTasksLog`, `CheckerJobs`, `CheckerActionLogs`, `DispatchRuns`, `GameRoundSnapshots`, `ScheduleHistory`, and `PublicAnnouncements`.
- Recreate `GameSession` in waiting state and rebuild `TeamTasks` from preserved teams/tasks and task default scores.
- Keep `GameConfig.start_time` unchanged; final start is immediately available, practice remains schedule-gated.
- Public routes remain frozen during a running frozen game; admin routes continue processing live frames/events.

## Review Focus

- Reset while `results_pending=true` must be rejected and leave all data unchanged; owned by the backend guard test in Task 2.
- Export failure must prevent reset; owned by the frontend mutation test or mocked API test in Task 4.
- Repeated hard reset must be idempotent and preserve the same teams/tasks/settings; owned by the PostgreSQL reset integration test in Task 1.
- Stale generation must return conflict and not clear state; owned by the HTTP/usecase test in Task 2.
- Already-connected clients must receive a new-generation snapshot and not reuse old live frames; owned by the websocket/cache test in Task 2 and frontend live-state test in Task 4.

---

### Task 1: Preserve configuration while resetting ephemeral game state

**Files:**
- Modify: `backend/db/queries/initialize.sql`
- Modify: `backend/internal/adapter/secondary/postgres/initialize.go`
- Modify: `backend/internal/port/outbound/game.go`
- Test: `backend/integration_test/postgres/game_test.go`
- Regenerate: `backend/internal/adapter/secondary/postgres/sqlc/initialize.sql.go`

**Interfaces:**
- Produces `GameRepository.ResetGameState(ctx context.Context) error`.
- Reset must return a clean `GameSession` with generation incremented from the previous session.

- [ ] **Step 1: Write the failing PostgreSQL integration test**

Add a test that initializes a game, starts it, inserts flags/stolen rows/checker logs/round snapshots/announcements and non-default team-task values, calls `ResetGameState`, then asserts:

- `GameConfig`, `Teams`, and `Tasks` rows and settings are unchanged;
- all ephemeral tables listed in the global constraints are empty;
- exactly one waiting `GameSession` exists with incremented generation, no freeze, no pause, round zero;
- `TeamTasks` contains one row per team/task with task default score and initial status/counters;
- calling reset a second time succeeds and keeps the same configuration.

- [ ] **Step 2: Run the focused test and verify it fails**

Run: `cd backend && go test ./integration_test/postgres -run TestHardResetPreservesConfiguration -count=1`
Expected: FAIL because `ResetGameState` is not defined.

- [ ] **Step 3: Add `ResetGameState(ctx context.Context) error`**

In `GameStore`, lock initialization, read the current session generation, truncate only ephemeral tables, reset `GameConfig.game_running/real_round`, insert a new `GameSession` with generation+1, and repopulate `TeamTasks` from preserved `Teams`/`Tasks`. Keep the operation in one transaction. Add the SQL query or queries to `initialize.sql`, regenerate sqlc, and expose the method on `outbound.GameRepository`.

- [ ] **Step 4: Run the focused test and verify it passes**

Run: `cd backend && go test ./integration_test/postgres -run TestHardResetPreservesConfiguration -count=1`
Expected: PASS.

- [ ] **Step 5: Run related reset tests**

Run: `cd backend && go test ./integration_test/postgres -run 'TestConfirmedResetPreservesSchemaAndMigrationLedger|TestHardResetPreservesConfiguration' -count=1`
Expected: PASS.

### Task 2: Add the guarded admin hard-reset action and cache invalidation

**Files:**
- Modify: `api/routes/admin-game-by-action.yml`
- Modify: `backend/internal/adapter/primary/http/v1/port.go`
- Modify: `backend/internal/adapter/primary/http/v1/game.go`
- Modify: `backend/internal/usecase/game.go`
- Modify: `backend/internal/adapter/primary/websocket/event.go`
- Modify: `backend/internal/adapter/primary/http/v1/router_test.go`
- Modify: `backend/internal/adapter/primary/http/v1/response/game_test.go`
- Test: `backend/internal/usecase/game_test.go`
- Regenerate: `backend/internal/adapter/primary/http/api/oas_*.go`

**Interfaces:**
- Add `GameService.HardReset(ctx context.Context, generation *int64) error`.
- Add `LiveScoreboardResetter.ResetLiveScoreboard(ctx context.Context) error` implemented by websocket `Events`.

- [ ] **Step 1: Extend the API enum and write failing HTTP/usecase tests**

Add `hard_reset` to the existing action enum. Tests must assert:

- `hard_reset` is rejected unless lifecycle is finished, non-practice, and not results-pending;
- stale generation returns the existing conflict error;
- valid reset calls repository reset, cache reset, and returns waiting runtime with incremented generation;
- the route dispatches `hard_reset` without changing existing pause/freeze actions.

- [ ] **Step 2: Run focused tests and verify failure**

Run: `cd backend && go test ./internal/usecase ./internal/adapter/primary/http/v1 -run 'HardReset|GameAction' -count=1`
Expected: FAIL because action and service method are missing.

- [ ] **Step 3: Implement `Game.HardReset`**

Guard the lifecycle, call `repo.ResetGameState`, clear Redis/local live scoreboard via the publisher’s `LiveScoreboardResetter`, build the new scoreboard snapshot, and publish an `init_scoreboard` event with the new generation. Make cache invalidation retryable/idempotent; database reset remains committed even if a cache adapter reports an error.

- [ ] **Step 4: Implement `Events.ResetLiveScoreboard`**

Delete the shared Redis keys for latest frame, revision, fingerprint, published timestamp, sample permit, and allocated revision. Reset the process-local `live_scoreboard` state under its mutex. Return an error with context; do not clear ordinary public event history.

- [ ] **Step 5: Wire the HTTP action and regenerate API code**

Dispatch `hard_reset` in `ChangeAdminGameState`, pass the generation through the existing request decoder, and return `response.RuntimeStatus` after the operation. Regenerate ogen output from the API schema.

- [ ] **Step 6: Run backend focused tests**

Run: `cd backend && go test ./internal/usecase ./internal/adapter/primary/http/v1 ./internal/adapter/primary/websocket ./internal/adapter/primary/http/v1/response -run 'HardReset|GameAction|RuntimeStatus' -count=1`
Expected: PASS.

### Task 3: Add the admin Hard reset UI and backup-first flow

**Files:**
- Modify: `frontend/src/features/manage-game/ui/GameControls.tsx`
- Modify: `frontend/src/shared/i18n/admin.ts`
- Modify: `frontend/src/shared/api/generated/endpoints/admin/admin.ts` and generated schemas
- Test: `frontend/tests/api-contract.test.ts` or the existing admin mutation test fixture

**Interfaces:**
- Consumes `downloadGameBackup(name)` and generated `changeAdminGameState("hard_reset", { generation, confirm: true })`.
- Produces a button rendered only for `phase === "finished" && !practice && !resultsPending`.

- [ ] **Step 1: Add failing UI/API contract assertions**

Pin that the generated action union contains `hard_reset`, and that the hard-reset flow does not call the mutation when `downloadGameBackup` rejects.

- [ ] **Step 2: Run the focused frontend test and verify failure**

Run: `pnpm --dir frontend test`
Expected: FAIL on the new action/flow assertion.

- [ ] **Step 3: Add the button beside Game settings**

Extend the existing GameControls action types and mutation. Render `Hard reset` only after a non-practice final has finished and results are not pending. Open a destructive confirmation dialog. On confirmation, await `downloadGameBackup("hard-reset")`, then call `changeAdminGameState("hard_reset", { generation, confirm: true })`. On success, update runtime, clear stale query snapshots, and refresh scoreboard/settings queries. On export/reset failure, keep the current game view and show a localized error.

- [ ] **Step 4: Add RU/EN translations**

Add button label, confirmation title/body, export-in-progress label, reset-in-progress label, success, and failure messages. State that the archive is downloaded before the reset and that teams/services/settings are preserved.

- [ ] **Step 5: Run frontend checks**

Run: `pnpm --dir frontend lint && pnpm --dir frontend test && pnpm --dir frontend build`
Expected: lint clean, 87+ tests pass, build succeeds.

### Task 4: Documentation and end-to-end verification

**Files:**
- Modify: `docs/CONTROL.md`
- Modify: `docs/OPERATIONS.md` if reset behavior is documented there
- Test: `backend/integration_test/postgres/game_test.go`, frontend checks, and manual demo flow

- [ ] **Step 1: Document the admin flow**

Document that Hard reset is final-game-only, exports a backup first, preserves configuration/team/service definitions, clears ephemeral game data, increments generation, and does not restart Compose. Document that practice availability remains controlled by the preserved scheduled start.

- [ ] **Step 2: Run all focused backend tests**

Run: `cd backend && go test ./config ./internal/domain ./internal/usecase ./internal/adapter/primary/http/v1 ./internal/adapter/primary/http/v1/response ./internal/adapter/primary/websocket ./internal/adapter/secondary/postgres ./internal/bootstrap ./internal/backup ./integration_test/postgres`
Expected: PASS except any unrelated pre-existing integration failures must be reported explicitly.

- [ ] **Step 3: Verify the browser flow on demo**

Start a final game, finish it, click Hard reset, confirm the archive download, and assert the runtime returns to waiting with round zero. Assert the admin button is absent before finish and that Start final is available after reset. Check the preserved teams/tasks/settings and that old public scoreboard frames/events do not reappear.

- [ ] **Step 4: Commit**

Commit backend, API, frontend, tests, and docs as one feature commit after all focused checks pass.
