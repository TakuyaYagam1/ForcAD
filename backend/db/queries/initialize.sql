-- name: LockInitialization :exec
SELECT pg_advisory_xact_lock(718221946);

-- name: GameIsInitialized :one
SELECT EXISTS(SELECT 1 FROM GameConfig)::BOOLEAN;

-- name: InitializeGame :exec
INSERT INTO GameConfig(id,game_running,real_round,flag_lifetime,game_hardness,inflation,
                      volga_attacks_mode,round_time,rounds,mode,timezone,start_time,extra_checks,
                      public_scoreboard_freeze_rounds)
VALUES(1,FALSE,0,$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11);

-- name: InitializeGameCells :exec
INSERT INTO TeamTasks(team_id,task_id,status,score)
SELECT team.id AS team_id,task.id AS task_id,-1,task.default_score FROM Teams AS team CROSS JOIN Tasks AS task
ON CONFLICT(team_id,task_id) DO NOTHING;

-- name: ResetGameTables :exec
TRUNCATE TABLE GameRoundSnapshots, CheckerJobs, DispatchRuns, PublicAnnouncements, StolenFlags, Flags,
    TeamTasksLog, TeamTasks, ScheduleHistory, GameSession, GameConfig, Tasks, Teams, backup_team_logos;
-- name: ReadSessionGeneration :one
SELECT generation FROM GameSession WHERE id = 1 FOR UPDATE;

-- name: ResetEphemeralGameTables :exec
DO $$
BEGIN
    DELETE FROM CheckerJobs;
    DELETE FROM DispatchRuns;
    DELETE FROM StolenFlags;
    DELETE FROM Flags;
    DELETE FROM TeamTasksLog;
    DELETE FROM TeamTasks;
    DELETE FROM GameRoundSnapshots;
    DELETE FROM CheckerActionLogs;
    DELETE FROM PublicAnnouncements;
    DELETE FROM ScheduleHistory;
    DELETE FROM GameSession;
END;
$$;

-- name: ResetGameConfigRuntime :exec
UPDATE GameConfig SET game_running = FALSE, real_round = 0 WHERE id = 1;

-- name: InitializeSessionGeneration :exec
INSERT INTO GameSession(id, generation) VALUES (1, $1);


-- name: InitializeEmptySession :exec
INSERT INTO GameSession(id) VALUES (1);
