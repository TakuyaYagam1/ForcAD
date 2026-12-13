-- name: CanStartScheduledGame :one
SELECT (
    NOT COALESCE(game.game_running, FALSE)
    AND COALESCE(game.real_round, 0) = 0
    AND game.start_time IS NOT NULL
    AND game.start_time <= sqlc.arg(at)
    AND session.practice_start IS NULL
    AND session.final_start IS NULL
    AND NOT session.reset_pending
    AND session.paused_at IS NULL
)::BOOLEAN AS eligible
FROM GameConfig AS game
JOIN GameSession AS session ON session.id = game.id
WHERE game.id = 1;

-- name: NeedsSchedulerMaintenance :one
SELECT (
    session.reset_pending
    OR (
        session.practice_start IS NOT NULL
        AND (
            NOT COALESCE(game.game_running, FALSE)
            OR (game.start_time IS NOT NULL AND game.start_time <= sqlc.arg(at))
        )
    )
    OR (
        NOT COALESCE(game.game_running, FALSE)
        AND COALESCE(game.real_round, 0) >= 1
        AND NOT session.reset_pending
        AND session.practice_start IS NULL
        AND (session.snapshot_round IS DISTINCT FROM game.real_round OR session.snapshot IS NULL)
        AND NOT EXISTS (SELECT 1 FROM CheckerJobs WHERE finished_at IS NULL)
    )
)::BOOLEAN AS needed
FROM GameConfig AS game
JOIN GameSession AS session ON session.id = game.id
WHERE game.id = 1;

-- name: LockSchedulerGame :one
SELECT COALESCE(real_round, 0)::INTEGER AS real_round,
       COALESCE(game_running, FALSE)::BOOLEAN AS game_running,
       rounds, COALESCE(mode, 'classic')::TEXT AS mode, start_time,
       COALESCE(round_time, 60)::INTEGER AS round_time, extra_checks
FROM GameConfig
WHERE id = 1
FOR UPDATE;

-- name: LockSchedulerSession :one
SELECT session.practice_start, session.final_start, session.reset_pending,
       session.generation, session.paused_at, session.paused_seconds,
       session.schedule_paused_seconds, session.round_started_at,
       session.snapshot_round, session.snapshot, session.current_round_time,
       COALESCE((
           COALESCE(game.game_running, FALSE)
           AND NOT session.reset_pending
           AND session.snapshot_round = game.real_round
           AND EXISTS (
               SELECT 1 FROM GameRoundSnapshots AS snapshot
               WHERE snapshot.round = game.real_round
                 AND snapshot.recovery_snapshot IS NOT NULL
           )
       ), FALSE)::BOOLEAN AS replay_pending
FROM GameSession AS session
JOIN GameConfig AS game ON game.id = session.id
WHERE session.id = 1
FOR UPDATE OF session;

-- name: StartScheduledGame :execrows
UPDATE GameConfig
SET game_running = TRUE
WHERE id = 1
  AND NOT game_running
  AND real_round = 0
  AND start_time IS NOT NULL
  AND start_time <= sqlc.arg(at)
  AND EXISTS (
      SELECT 1 FROM GameSession AS session
      WHERE session.id = 1
        AND session.practice_start IS NULL
        AND session.final_start IS NULL
        AND NOT session.reset_pending
        AND session.paused_at IS NULL
  );

-- name: StartScheduledFinalSession :execrows
UPDATE GameSession
SET final_start = sqlc.arg(started_at),
    paused_at = NULL,
    paused_seconds = 0,
    schedule_paused_seconds = 0,
    generation = generation + 1
WHERE id = 1
  AND practice_start IS NULL
  AND final_start IS NULL
  AND NOT reset_pending
  AND paused_at IS NULL;

-- name: PendingSchedulerRun :one
SELECT id, schedule_id, round, is_round, round_start, snapshot, completed,
       snapshot_round, snapshot_round_start, scheduled_at
FROM DispatchRuns
WHERE schedule_id = sqlc.arg(schedule_id) AND NOT completed
FOR UPDATE;

-- name: HasSchedulerJobsThroughRound :one
SELECT EXISTS (
    SELECT 1 FROM CheckerJobs
    WHERE round <= sqlc.arg(round) AND finished_at IS NULL
)::BOOLEAN AS has_unfinished;

-- name: HasBlockingRoundRollbackJobs :one
SELECT EXISTS (
    SELECT 1
    FROM CheckerJobs
    WHERE finished_at IS NULL
      AND (
          round <= sqlc.arg(round)
          OR action IS DISTINCT FROM 'check_only'
          OR (claim_token IS NOT NULL AND claim_deadline_at > clock_timestamp())
      )
)::BOOLEAN AS blocked;

-- name: GetSchedulerTeamTaskSnapshot :one
SELECT COALESCE(
    jsonb_agg(to_jsonb(cell) ORDER BY cell.team_id, cell.task_id),
    '[]'::JSONB
)::TEXT AS snapshot
FROM TeamTasks AS cell
JOIN Teams AS team ON team.id = cell.team_id
JOIN Tasks AS task ON task.id = cell.task_id
WHERE team.active AND task.active;

-- name: GetSchedulerRecoverySnapshot :one
SELECT jsonb_build_object(
    'team_tasks', COALESCE((
        SELECT jsonb_agg(to_jsonb(cell) ORDER BY cell.team_id, cell.task_id)
        FROM TeamTasks AS cell
    ), '[]'::JSONB),
    'schedule_history', COALESCE((
        SELECT jsonb_agg(to_jsonb(schedule) ORDER BY schedule.id)
        FROM ScheduleHistory AS schedule
    ), '[]'::JSONB),
    'current_round_time', session.current_round_time
)::TEXT AS recovery_snapshot
FROM GameSession AS session
WHERE session.id = 1;

-- name: CreateSchedulerRun :one
INSERT INTO DispatchRuns (
    id, schedule_id, round, is_round, round_start, snapshot,
    snapshot_round, snapshot_round_start, scheduled_at
)
VALUES (
    sqlc.arg(id), sqlc.arg(schedule_id), sqlc.arg(round), sqlc.arg(is_round),
    sqlc.arg(round_start), sqlc.arg(snapshot)::JSONB,
    sqlc.narg(snapshot_round), sqlc.narg(snapshot_round_start), sqlc.arg(scheduled_at)
)
RETURNING id, schedule_id, round, is_round, round_start, snapshot, completed,
          snapshot_round, snapshot_round_start, scheduled_at;

-- name: InsertSchedulerJobs :exec
INSERT INTO CheckerJobs (
    id, run_id, round, payload, action, team_id, task_id, not_before,
    expires_at, deadline_at, aggregate_round, flag_epoch
)
SELECT job.id, job.run_id, job.round, job.payload, job.action, job.team_id, job.task_id,
       job.not_before, job.expires_at, job.expires_at AS deadline_at, job.aggregate_round, cell.flag_epoch
FROM jsonb_to_recordset(sqlc.arg(jobs)::JSONB) AS job(
    id UUID, run_id UUID, round INTEGER, payload JSONB, action VARCHAR(16),
    team_id UUID, task_id UUID, not_before TIMESTAMP WITH TIME ZONE,
    expires_at TIMESTAMP WITH TIME ZONE, aggregate_round BOOLEAN
)
LEFT JOIN TeamTasks AS cell ON cell.team_id = job.team_id AND cell.task_id = job.task_id;

-- name: SetSchedulerRound :execrows
UPDATE GameConfig
SET real_round = sqlc.arg(round)
WHERE id = 1;

-- name: StopAtRoundLimit :execrows
UPDATE GameConfig
SET game_running = FALSE
WHERE id = 1 AND game_running;

-- name: SaveSchedulerRoundRuntime :execrows
UPDATE GameSession
SET round_started_at = sqlc.arg(round_started_at),
    current_round_time = sqlc.narg(current_round_time),
    paused_seconds = 0,
    snapshot_round = sqlc.arg(snapshot_round),
    snapshot = sqlc.arg(snapshot)::JSONB
WHERE id = 1;

-- name: PendingSchedulerJobs :many
SELECT id, run_id, round, action, team_id, task_id, payload, sent_at,
       publish_token, publish_deadline_at, claim_token, claim_deadline_at,
       put_started_at, finished_at, deadline_at
FROM CheckerJobs
WHERE run_id = sqlc.arg(run_id)
  AND sent_at IS NULL AND finished_at IS NULL
ORDER BY id
LIMIT sqlc.arg(job_limit);

-- name: InsertCompletedRoundSnapshot :execrows
INSERT INTO GameRoundSnapshots (round, round_start, snapshot, recovery_snapshot)
VALUES (
    sqlc.arg(round), sqlc.arg(round_start), sqlc.arg(snapshot)::JSONB,
    sqlc.arg(recovery_snapshot)::JSONB
)
ON CONFLICT (round) DO NOTHING;

-- name: ListCompletedRoundSnapshots :many
SELECT round, round_start, snapshot
FROM GameRoundSnapshots
WHERE round > sqlc.arg(after_round)
ORDER BY round
LIMIT sqlc.arg(snapshot_limit);

-- name: ReadRoundRollbackPreview :one
SELECT session.generation,
       COALESCE(game.real_round, 0)::INTEGER AS current_round,
       COALESCE(
           array_agg(snapshot.round ORDER BY snapshot.round DESC) FILTER (
               WHERE snapshot.round < COALESCE(game.real_round, 0)
                 AND (game.rounds IS NULL OR snapshot.round < game.rounds)
                 AND jsonb_typeof(snapshot.recovery_snapshot -> 'team_tasks') = 'array'
                 AND jsonb_typeof(snapshot.recovery_snapshot -> 'schedule_history') = 'array'
           ),
           ARRAY[]::INTEGER[]
       )::INTEGER[] AS available_rounds
FROM GameConfig AS game
JOIN GameSession AS session ON session.id = game.id
LEFT JOIN GameRoundSnapshots AS snapshot
    ON snapshot.round > 0 AND snapshot.round < COALESCE(game.real_round, 0)
WHERE game.id = 1
  AND COALESCE(game.game_running, FALSE)
  AND COALESCE(game.real_round, 0) > 0
  AND session.paused_at IS NOT NULL
  AND NOT session.reset_pending
GROUP BY session.generation, game.real_round;

-- name: GetRoundRollbackSnapshot :one
SELECT round, snapshot, recovery_snapshot
FROM GameRoundSnapshots
WHERE round = sqlc.arg(round)
  AND jsonb_typeof(recovery_snapshot -> 'team_tasks') = 'array'
  AND jsonb_typeof(recovery_snapshot -> 'schedule_history') = 'array';

-- name: RestoreRoundTeamTasks :execrows
WITH checkpoint AS (
    SELECT (entries.entry->>'team_id')::UUID AS team_id,
           (entries.entry->>'task_id')::UUID AS task_id,
           (entries.entry->>'status')::INTEGER AS status,
           (entries.entry->>'stolen')::INTEGER AS stolen,
           (entries.entry->>'lost')::INTEGER AS lost,
           (entries.entry->>'score')::DOUBLE PRECISION AS score,
           (entries.entry->>'checks')::INTEGER AS checks,
           (entries.entry->>'checks_passed')::INTEGER AS checks_passed,
           entries.entry->>'public_message' AS public_message,
           entries.entry->>'private_message' AS private_message,
           entries.entry->>'command' AS command
    FROM jsonb_array_elements(sqlc.arg(recovery_snapshot)::JSONB -> 'team_tasks') AS entries(entry)
)
UPDATE TeamTasks AS current
SET status = CASE WHEN checkpoint.task_id IS NULL THEN -1 ELSE checkpoint.status END,
    stolen = CASE WHEN checkpoint.task_id IS NULL THEN 0 ELSE checkpoint.stolen END,
    lost = CASE WHEN checkpoint.task_id IS NULL THEN 0 ELSE checkpoint.lost END,
    score = CASE WHEN checkpoint.task_id IS NULL THEN COALESCE(task.default_score, 0) ELSE checkpoint.score END,
    checks = CASE WHEN checkpoint.task_id IS NULL THEN 0 ELSE checkpoint.checks END,
    checks_passed = CASE WHEN checkpoint.task_id IS NULL THEN 0 ELSE checkpoint.checks_passed END,
    public_message = CASE WHEN checkpoint.task_id IS NULL THEN '' ELSE checkpoint.public_message END,
    private_message = CASE WHEN checkpoint.task_id IS NULL THEN '' ELSE checkpoint.private_message END,
    command = CASE WHEN checkpoint.task_id IS NULL THEN '' ELSE checkpoint.command END
FROM TeamTasks AS previous
JOIN Tasks AS task ON task.id = previous.task_id
LEFT JOIN checkpoint ON checkpoint.team_id = previous.team_id AND checkpoint.task_id = previous.task_id
WHERE current.team_id = previous.team_id AND current.task_id = previous.task_id;

-- name: DeleteRoundRollbackScheduleHistory :exec
DELETE FROM ScheduleHistory;

-- name: RestoreRoundRollbackScheduleHistory :execrows
INSERT INTO ScheduleHistory (id, last_run)
SELECT entries.entry->>'id', (entries.entry->>'last_run')::TIMESTAMPTZ
FROM jsonb_array_elements(sqlc.arg(recovery_snapshot)::JSONB -> 'schedule_history') AS entries(entry)
ON CONFLICT (id) DO UPDATE SET last_run = EXCLUDED.last_run;

-- name: ClearRoundRollbackScheduleCursors :exec
DELETE FROM ScheduleHistory
WHERE id IN ('classic_rounds', 'blitz_rounds')
   OR id LIKE 'blitz_check_gets_task_%';

-- name: RebaseRoundRollbackScheduleCursor :exec
INSERT INTO ScheduleHistory (id, last_run)
SELECT CASE WHEN COALESCE(game.mode, 'classic') = 'blitz' THEN 'blitz_rounds' ELSE 'classic_rounds' END,
       session.paused_at - session.schedule_paused_seconds * INTERVAL '1 second'
           - sqlc.arg(round_time)::DOUBLE PRECISION * INTERVAL '1 second'
FROM GameConfig AS game
JOIN GameSession AS session ON session.id = game.id
WHERE game.id = 1 AND session.paused_at IS NOT NULL
ON CONFLICT (id) DO UPDATE SET last_run = EXCLUDED.last_run;

-- name: RebaseRoundRollbackBlitzSchedules :exec
INSERT INTO ScheduleHistory (id, last_run)
SELECT 'blitz_check_gets_task_' || task.id::TEXT,
       session.paused_at - session.schedule_paused_seconds * INTERVAL '1 second'
FROM Tasks AS task
JOIN GameConfig AS game ON game.id = 1 AND COALESCE(game.mode, 'classic') = 'blitz'
JOIN GameSession AS session ON session.id = 1 AND session.paused_at IS NOT NULL
WHERE task.active AND task.get_period >= 0
ON CONFLICT (id) DO UPDATE SET last_run = EXCLUDED.last_run;

-- name: DeleteRoundRollbackCaptures :exec
DELETE FROM StolenFlags AS stolen
USING Flags AS flag
WHERE stolen.flag_id = flag.id
  AND (stolen.applied_round > sqlc.arg(round) OR flag.round > sqlc.arg(round));

-- name: DeleteRoundRollbackFlags :exec
DELETE FROM Flags WHERE round > sqlc.arg(round);

-- name: DeleteRoundRollbackJobs :exec
DELETE FROM CheckerJobs WHERE round > sqlc.arg(round);

-- name: DeleteRoundRollbackRuns :exec
DELETE FROM DispatchRuns WHERE round > sqlc.arg(round);

-- name: CompleteRoundRollbackRuns :execrows
UPDATE DispatchRuns AS run
SET completed = TRUE
WHERE run.round <= sqlc.arg(round)
  AND NOT run.completed
  AND NOT EXISTS (
      SELECT 1 FROM CheckerJobs AS job
      WHERE job.run_id = run.id AND job.finished_at IS NULL
  );

-- name: DeleteRoundRollbackTaskLogs :exec
DELETE FROM TeamTasksLog WHERE round > sqlc.arg(round);

-- name: DeleteRoundRollbackCheckerLogs :exec
DELETE FROM CheckerActionLogs WHERE round > sqlc.arg(round);

-- name: DeleteRoundRollbackSnapshots :exec
DELETE FROM GameRoundSnapshots WHERE round > sqlc.arg(round);

-- name: RestoreRoundRollbackSession :execrows
UPDATE GameSession
SET generation = generation + 1,
    round_started_at = paused_at - (
        paused_seconds + sqlc.arg(round_time)::INTEGER
    ) * INTERVAL '1 second',
    current_round_time = sqlc.arg(round_time)::INTEGER,
    snapshot_round = sqlc.arg(round),
    snapshot = sqlc.arg(snapshot)::JSONB
WHERE id = 1
  AND generation = sqlc.arg(generation)
  AND paused_at IS NOT NULL
  AND NOT reset_pending;

-- name: GetSchedulerLastRun :one
SELECT last_run
FROM ScheduleHistory
WHERE id = sqlc.arg(schedule_id);

-- name: IsSchedulerScheduleDue :one
SELECT sqlc.arg(schedule_at)::TIMESTAMPTZ >= sqlc.arg(start_at)::TIMESTAMPTZ
   AND COALESCE(
       (
           SELECT last_run IS NULL OR
               last_run + sqlc.arg(interval_seconds)::DOUBLE PRECISION * INTERVAL '1 second'
                   <= sqlc.arg(schedule_at)::TIMESTAMPTZ
           FROM ScheduleHistory
           WHERE id = sqlc.arg(schedule_id)
       ),
       TRUE
   )::BOOLEAN AS due;

-- name: ExpiredSchedulerJobs :many
SELECT id
FROM CheckerJobs
WHERE finished_at IS NULL AND deadline_at <= sqlc.arg(at)
  AND (action IS DISTINCT FROM 'check_only' OR EXISTS (
      SELECT 1 FROM GameSession s JOIN GameConfig g USING (id)
      WHERE s.id = 1 AND (s.paused_at IS NULL OR NOT g.game_running)
  ))
ORDER BY deadline_at, id
LIMIT sqlc.arg(job_limit);

-- name: HasUnfinishedSchedulerJobs :one
SELECT EXISTS (
    SELECT 1 FROM CheckerJobs WHERE finished_at IS NULL
)::BOOLEAN AS has_unfinished;

-- name: StopPracticeSession :exec
UPDATE GameConfig SET game_running = FALSE WHERE id = 1;

-- name: CancelPracticeOutbox :exec
UPDATE CheckerJobs
SET finished_at = sqlc.arg(at)
WHERE sent_at IS NULL AND finished_at IS NULL;

-- name: MarkPracticeResetPending :exec
UPDATE GameSession SET reset_pending = TRUE WHERE id = 1;

-- name: ResetPracticeTeamTasks :exec
UPDATE TeamTasks AS cell
SET status = -1, stolen = 0, lost = 0, score = COALESCE(task.default_score, 0),
    checks = 0, checks_passed = 0,
    public_message = '', private_message = '', command = ''
FROM Tasks AS task
WHERE task.id = cell.task_id;

-- name: DeletePracticeRuntime :exec
DELETE FROM GameRoundSnapshots;

-- name: DeletePracticeJobs :exec
DELETE FROM CheckerJobs;

-- name: DeletePracticeRuns :exec
DELETE FROM DispatchRuns;

-- name: DeletePracticeStolenFlags :exec
DELETE FROM StolenFlags;

-- name: DeletePracticeAnnouncements :exec
DELETE FROM PublicAnnouncements;

-- name: DeletePracticeFlags :exec
DELETE FROM Flags;

-- name: DeletePracticeHistory :exec
DELETE FROM TeamTasksLog;

-- name: DeletePracticeScheduleHistory :exec
DELETE FROM ScheduleHistory;

-- name: ResetPracticeGame :exec
UPDATE GameConfig SET real_round = 0, game_running = FALSE WHERE id = 1;

-- name: ResetPracticeSession :exec
UPDATE GameSession
SET practice_start = NULL, reset_pending = FALSE, generation = generation + 1,
    paused_at = NULL, paused_seconds = 0, schedule_paused_seconds = 0,
    round_started_at = NULL, current_round_time = NULL, snapshot_round = NULL, snapshot = NULL
WHERE id = 1;
