-- name: ReadCheckerOverview :one
WITH session_scope AS MATERIALIZED (
    SELECT GREATEST(
               COALESCE(session.practice_start, session.final_start, config.start_time),
               (SELECT to_timestamp(MIN(run.round_start))
                FROM DispatchRuns AS run
                WHERE run.is_round)
           ) AS started_at
    FROM GameSession AS session
    JOIN GameConfig AS config ON config.id = session.id
    WHERE session.id = 1
), selected_rounds AS MATERIALIZED (
    SELECT snapshot.round, snapshot.round_start
    FROM GameRoundSnapshots AS snapshot
    CROSS JOIN session_scope AS scope
    CROSS JOIN GameConfig AS game
    WHERE game.id = 1
      AND snapshot.round <= COALESCE(game.real_round, 0)
      AND snapshot.round_start >= FLOOR(EXTRACT(EPOCH FROM scope.started_at)::DOUBLE PRECISION)
    ORDER BY snapshot.round DESC
    LIMIT sqlc.arg(round_limit)::INTEGER
), active_teams AS MATERIALIZED (
    SELECT id, COALESCE(name, '')::TEXT AS name
    FROM Teams
    WHERE active
), selected_jobs AS MATERIALIZED (
    SELECT job.team_id, job.round, job.finished_at, job.result
    FROM CheckerJobs AS job
    JOIN DispatchRuns AS run ON run.id = job.run_id
    JOIN selected_rounds AS selected ON selected.round = job.round AND selected.round = run.round
    JOIN active_teams AS team ON team.id = job.team_id
    CROSS JOIN session_scope AS scope
    WHERE job.task_id = sqlc.arg(service_id)::UUID
      AND run.round_start >= FLOOR(EXTRACT(EPOCH FROM scope.started_at)::DOUBLE PRECISION)
), jobs_by_cell AS (
    SELECT team_id, round, COUNT(*)::BIGINT AS job_count,
           COUNT(*) FILTER (WHERE finished_at IS NULL)::BIGINT AS pending_jobs,
           COUNT(*) FILTER (
               WHERE result->>'status' IS NOT NULL AND result->>'status' <> '101'
           )::BIGINT AS failure_jobs
    FROM selected_jobs
    GROUP BY team_id, round
), logs_by_cell AS (
    SELECT log.team_id, log.round, COUNT(*)::BIGINT AS log_count,
           COUNT(*) FILTER (WHERE log.status = 101 AND NOT log.timed_out)::BIGINT AS up_count,
           COUNT(*) FILTER (WHERE log.status = 104 AND NOT log.timed_out)::BIGINT AS down_count,
           COUNT(*) FILTER (WHERE log.timed_out)::BIGINT AS timeout_count,
           COUNT(*) FILTER (
               WHERE log.status NOT IN (101, 104) AND NOT log.timed_out
           )::BIGINT AS failure_count,
           BOOL_OR(log.action = 'put' AND log.status = 101 AND NOT log.timed_out)::BOOLEAN AS successful_put
    FROM CheckerActionLogs AS log
    JOIN selected_rounds AS selected ON selected.round = log.round
    JOIN active_teams AS team ON team.id = log.team_id
    CROSS JOIN session_scope AS scope
    WHERE log.task_id = sqlc.arg(service_id)::UUID
      AND log.started_at >= scope.started_at
    GROUP BY log.team_id, log.round
), cells AS (
    SELECT team.id AS team_id, selected.round,
           CASE
               WHEN COALESCE(logs.down_count, 0) > 0 THEN 'down'
               WHEN COALESCE(logs.timeout_count, 0) > 0 THEN 'timed_out'
               WHEN COALESCE(logs.failure_count, 0) > 0 OR COALESCE(jobs.failure_jobs, 0) > 0 THEN 'problem'
               WHEN COALESCE(jobs.pending_jobs, 0) > 0 THEN 'pending'
               WHEN COALESCE(jobs.job_count, 0) > 0 AND COALESCE(logs.log_count, 0) = 0 THEN 'no_result'
               WHEN COALESCE(logs.log_count, 0) > 0 AND logs.up_count = logs.log_count THEN 'up'
               WHEN COALESCE(logs.log_count, 0) > 0 THEN 'problem'
               ELSE 'no_telemetry'
           END::TEXT AS state,
           COALESCE(logs.successful_put, FALSE)::BOOLEAN AS successful_put,
           (COALESCE(jobs.job_count, 0) > 0 OR COALESCE(logs.log_count, 0) > 0)::BOOLEAN AS has_telemetry
    FROM active_teams AS team
    CROSS JOIN selected_rounds AS selected
    LEFT JOIN jobs_by_cell AS jobs ON jobs.team_id = team.id AND jobs.round = selected.round
    LEFT JOIN logs_by_cell AS logs ON logs.team_id = team.id AND logs.round = selected.round
), round_put_coverage AS (
    SELECT selected.round,
           COALESCE(BOOL_OR(cells.has_telemetry), FALSE)::BOOLEAN AS has_telemetry,
           COUNT(cells.team_id) FILTER (WHERE cells.successful_put)::INTEGER AS successful_teams,
           (SELECT COUNT(*)::INTEGER FROM active_teams) AS total_teams
    FROM selected_rounds AS selected
    LEFT JOIN cells ON cells.round = selected.round
    GROUP BY selected.round
)
SELECT COALESCE(game.real_round, 0)::INTEGER AS current_round,
       COALESCE((SELECT jsonb_agg(round ORDER BY round DESC) FROM selected_rounds), '[]'::JSONB)::JSONB AS rounds,
       COALESCE((
           SELECT jsonb_agg(jsonb_build_object('team_id', team.id, 'name', team.name) ORDER BY team.id)
           FROM active_teams AS team
       ), '[]'::JSONB)::JSONB AS teams,
       COALESCE((
           SELECT jsonb_agg(
               jsonb_build_object(
                   'team_id', cell.team_id,
                   'round', cell.round,
                   'state', cell.state,
                   'successful_put', cell.successful_put
               ) ORDER BY cell.round DESC, cell.team_id
           )
           FROM cells AS cell
       ), '[]'::JSONB)::JSONB AS cells,
       COALESCE((
           SELECT jsonb_agg(
               jsonb_build_object(
                   'round', coverage.round,
                   'has_telemetry', coverage.has_telemetry,
                   'successful_teams', coverage.successful_teams,
                   'total_teams', coverage.total_teams
               ) ORDER BY coverage.round DESC
           )
           FROM round_put_coverage AS coverage
       ), '[]'::JSONB)::JSONB AS round_put_coverage
FROM GameConfig AS game
WHERE game.id = 1;
