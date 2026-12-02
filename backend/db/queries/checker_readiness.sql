-- name: ReadCheckerReadinessActions :many
WITH readiness_input AS (
    SELECT sqlc.arg(team_id)::UUID AS team_id,
           sqlc.arg(task_id)::UUID AS task_id,
           sqlc.arg(game_mode)::TEXT AS game_mode,
           sqlc.arg(status)::INTEGER AS status
)
SELECT log.round, log.action::TEXT AS action,
       COUNT(DISTINCT log.id) FILTER (
           WHERE log.status = readiness_input.status AND NOT log.timed_out
       )::BIGINT AS successful,
       COUNT(DISTINCT log.id)::BIGINT AS attempts
FROM CheckerActionLogs AS log
JOIN Teams AS team ON team.id = log.team_id
JOIN Tasks AS task ON task.id = log.task_id
JOIN GameSession AS session ON session.id = 1
JOIN GameRoundSnapshots AS snapshot
  ON snapshot.round = log.round
JOIN DispatchRuns AS run
  ON run.round = log.round
 AND run.completed
JOIN CheckerJobs AS job
  ON job.run_id = run.id
 AND job.round = log.round
 AND job.team_id = log.team_id
 AND job.task_id = log.task_id
 AND job.action = log.stage
CROSS JOIN readiness_input
WHERE team.id = readiness_input.team_id
  AND task.id = readiness_input.task_id
  AND team.active
  AND team.kind = 'npc'
  AND task.active
  AND session.practice_start IS NOT NULL
  AND session.final_start IS NULL
  AND NOT session.reset_pending
  AND run.round_start >= FLOOR(EXTRACT(EPOCH FROM session.practice_start)::DOUBLE PRECISION)
  AND snapshot.round_start >= FLOOR(EXTRACT(EPOCH FROM session.practice_start)::DOUBLE PRECISION)
  AND snapshot.created_at >= session.practice_start
  AND job.sent_at >= session.practice_start
  AND job.finished_at IS NOT NULL
  AND job.sent_at <= log.started_at
  AND job.finished_at >= log.finished_at
  AND log.started_at >= session.practice_start
  AND job.payload->>'generation' = session.generation::TEXT
  AND job.payload->'team'->>'name' = team.name
  AND job.payload->'team'->>'ip' = team.ip
  AND job.payload->'team'->>'kind' = team.kind
  AND job.payload->'task'->>'name' = COALESCE(task.name, '')
  AND job.payload->'task'->>'checker' = COALESCE(task.checker, '')
  AND job.payload->'task'->>'env_path' = COALESCE(task.env_path, '')
  AND job.payload->'task'->>'gets' = COALESCE(task.gets, 0)::TEXT
  AND job.payload->'task'->>'puts' = COALESCE(task.puts, 0)::TEXT
  AND job.payload->'task'->>'places' = COALESCE(task.places, 1)::TEXT
  AND job.payload->'task'->>'checker_timeout' = COALESCE(task.checker_timeout, 10)::TEXT
  AND job.payload->'task'->>'checker_type' = COALESCE(task.checker_type, 'hackerdom')
  AND job.payload->'task'->>'get_period' = COALESCE(task.get_period, 60)::TEXT
  AND job.payload->'task'->>'default_score' = COALESCE(task.default_score, 0)::TEXT
  AND job.payload->'task'->>'active' = COALESCE(task.active, FALSE)::TEXT
  AND (
      (
          readiness_input.game_mode = 'classic'
          AND run.is_round
          AND run.schedule_id = 'classic_rounds'
          AND (
              job.action = 'classic'
              OR (job.action = 'check_only' AND log.action = 'check')
          )
      )
      OR (
          readiness_input.game_mode = 'blitz'
          AND (
              (
                  log.action = 'put'
                  AND run.is_round
                  AND run.schedule_id = 'blitz_rounds'
                  AND job.action = 'puts_only'
              )
              OR (
                  log.action IN ('check', 'get')
                  AND NOT run.is_round
                  AND run.schedule_id = 'blitz_check_gets_task_' || task.id::TEXT
                  AND job.action = 'check_gets'
              )
          )
      )
  )
GROUP BY log.round, log.action
ORDER BY log.round, log.action;
