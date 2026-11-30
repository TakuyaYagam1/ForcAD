-- name: ReadCheckerStats :many
WITH actions AS (
    SELECT 'check'::TEXT AS action UNION ALL SELECT 'put' UNION ALL SELECT 'get'
), session_scope AS (
    SELECT GREATEST(
               COALESCE(session.practice_start, session.final_start, config.start_time),
               (SELECT to_timestamp(MIN(run.round_start)) FROM DispatchRuns AS run WHERE run.is_round)
           ) AS started_at
    FROM GameSession AS session
    JOIN GameConfig AS config ON config.id = session.id
    WHERE session.id = 1
), selected_jobs AS (
    SELECT job.*
    FROM CheckerJobs AS job
    JOIN DispatchRuns AS run ON run.id = job.run_id
    CROSS JOIN session_scope AS scope
    WHERE job.team_id = sqlc.arg(team_id)::UUID
      AND (
          (sqlc.arg(round)::INTEGER > 0 AND job.round = sqlc.arg(round)::INTEGER)
          OR (sqlc.arg(round)::INTEGER = -1 AND job.round > 0
              AND run.round = job.round
              AND run.round_start >= FLOOR(EXTRACT(EPOCH FROM scope.started_at)::DOUBLE PRECISION))
      )
), job_limits AS (
    SELECT job.task_id, job.round, a.action, job.finished_at,
           CASE
               WHEN a.action = 'check' AND job.action IN ('classic', 'check_gets', 'check_only') THEN 1
               WHEN a.action = 'put' AND job.action IN ('classic', 'puts_only') THEN (job.payload->'task'->>'puts')::INTEGER
               WHEN a.action = 'get' AND job.action IN ('classic', 'check_gets') THEN (job.payload->'task'->>'gets')::INTEGER
               ELSE 0
           END AS allowance
    FROM selected_jobs AS job CROSS JOIN actions AS a
), planned_by_round AS (
    SELECT task_id, action, round, SUM(allowance) AS maximum,
           SUM(allowance) FILTER (WHERE finished_at IS NOT NULL) AS settled
    FROM job_limits
    GROUP BY task_id, action, round
), observed_by_round AS (
    SELECT log.task_id, log.action, log.round, COUNT(*) AS reported,
           COUNT(*) FILTER (WHERE log.status <> 101) AS failed,
           COUNT(*) FILTER (WHERE log.timed_out) AS timed_out,
           COUNT(*) FILTER (WHERE log.status = 101) AS status_up,
           COUNT(*) FILTER (WHERE log.status = 102) AS status_corrupt,
           COUNT(*) FILTER (WHERE log.status = 103) AS status_mumble,
           COUNT(*) FILTER (WHERE log.status = 104) AS status_down,
           COUNT(*) FILTER (WHERE log.status = 110) AS status_checker_error,
           (ARRAY_AGG(log.public_message ORDER BY log.finished_at DESC, log.id DESC)
               FILTER (WHERE log.status <> 101 AND log.public_message <> ''))[1] AS failure_message,
           (ARRAY_AGG(log.finished_at ORDER BY log.finished_at DESC, log.id DESC)
               FILTER (WHERE log.status <> 101 AND log.public_message <> ''))[1] AS failure_finished_at,
           (ARRAY_AGG(log.id ORDER BY log.finished_at DESC, log.id DESC)
               FILTER (WHERE log.status <> 101 AND log.public_message <> ''))[1] AS failure_id
    FROM CheckerActionLogs AS log
    CROSS JOIN session_scope AS scope
    WHERE log.team_id = sqlc.arg(team_id)::UUID
      AND log.started_at >= scope.started_at
      AND (
          (sqlc.arg(round)::INTEGER > 0 AND log.round = sqlc.arg(round)::INTEGER)
          OR (sqlc.arg(round)::INTEGER = -1 AND log.round > 0)
      )
    GROUP BY log.task_id, log.action, log.round
), planned AS (
    SELECT planned_round.task_id, planned_round.action,
           SUM(planned_round.maximum) AS maximum,
           SUM(GREATEST(
               0,
               COALESCE(planned_round.settled, 0) - COALESCE(observed_round.reported, 0)
           )) AS no_result
    FROM planned_by_round AS planned_round
    LEFT JOIN observed_by_round AS observed_round
        ON observed_round.task_id = planned_round.task_id
       AND observed_round.action = planned_round.action
       AND observed_round.round = planned_round.round
    GROUP BY planned_round.task_id, planned_round.action
), observed AS (
    SELECT task_id, action, SUM(reported) AS reported, SUM(failed) AS failed,
           SUM(timed_out) AS timed_out,
           ARRAY[
               SUM(status_up)::BIGINT,
               SUM(status_corrupt)::BIGINT,
               SUM(status_mumble)::BIGINT,
               SUM(status_down)::BIGINT,
               SUM(status_checker_error)::BIGINT
           ]::BIGINT[] AS statuses,
           (ARRAY_AGG(failure_message ORDER BY failure_finished_at DESC, failure_id DESC)
               FILTER (WHERE failure_message IS NOT NULL))[1] AS failure_message
    FROM observed_by_round
    GROUP BY task_id, action
), diagnostics AS (
    SELECT DISTINCT ON (job.task_id) job.task_id,
           COALESCE(NULLIF(job.result->>'private_message', ''), job.result->>'public_message', '') AS message
    FROM selected_jobs AS job
    WHERE job.finished_at IS NOT NULL AND job.result->>'status' <> '101'
      AND (NULLIF(job.result->>'private_message', '') IS NOT NULL OR NULLIF(job.result->>'public_message', '') IS NOT NULL)
    ORDER BY job.task_id, job.finished_at DESC, job.id DESC
)
SELECT task.id AS task_id, COALESCE(task.name, '')::TEXT AS name, a.action::TEXT AS action,
       (CASE WHEN sqlc.arg(round)::INTEGER <> 0 THEN COALESCE(p.maximum, 0)
             WHEN a.action = 'put' THEN COALESCE(task.puts, 0)
             WHEN game.mode = 'blitz' AND task.get_period < 0 THEN 0
             WHEN a.action = 'get' THEN COALESCE(task.gets, 0)
             ELSE 1 + game.extra_checks END)::BIGINT AS maximum,
       COALESCE(o.reported, 0)::BIGINT AS reported, COALESCE(o.failed, 0)::BIGINT AS failed,
       COALESCE(p.no_result, 0)::BIGINT AS no_result,
       COALESCE(o.timed_out, 0)::BIGINT AS timed_out,
       COALESCE(o.statuses, ARRAY[0, 0, 0, 0, 0]::BIGINT[])::BIGINT[] AS statuses,
       COALESCE(o.failure_message, '')::TEXT AS failure_message,
       COALESCE(d.message, '')::TEXT AS diagnostic
FROM Tasks AS task CROSS JOIN actions AS a
JOIN GameConfig AS game ON game.id = 1
JOIN Teams AS team ON team.id = sqlc.arg(team_id)::UUID
LEFT JOIN planned AS p ON p.task_id = task.id AND p.action = a.action AND sqlc.arg(round)::INTEGER <> 0
LEFT JOIN observed AS o ON o.task_id = task.id AND o.action = a.action AND sqlc.arg(round)::INTEGER <> 0
LEFT JOIN diagnostics AS d ON d.task_id = task.id AND sqlc.arg(round)::INTEGER <> 0
WHERE (task.active AND team.active)
   OR (sqlc.arg(round)::INTEGER <> 0 AND (
       EXISTS (SELECT 1 FROM planned WHERE planned.task_id = task.id)
       OR EXISTS (SELECT 1 FROM observed WHERE observed.task_id = task.id)
       OR d.task_id IS NOT NULL
   ))
ORDER BY task.id, a.action;
