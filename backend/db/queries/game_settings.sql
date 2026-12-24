-- name: UpdateGameSettings :execrows
UPDATE GameConfig
SET flag_lifetime = sqlc.arg(flag_lifetime)::INTEGER,
    game_hardness = sqlc.arg(game_hardness)::DOUBLE PRECISION,
    inflation = sqlc.arg(inflation)::BOOLEAN,
    volga_attacks_mode = sqlc.arg(volga_attacks_mode)::BOOLEAN,
    round_time = sqlc.arg(round_time)::INTEGER,
    rounds = sqlc.narg(rounds)::INTEGER,
    extra_checks = sqlc.arg(extra_checks)::INTEGER,
    public_scoreboard_freeze_rounds = sqlc.arg(public_scoreboard_freeze_rounds)::INTEGER,
    mode = sqlc.arg(mode)::TEXT,
    timezone = sqlc.arg(timezone)::TEXT,
    start_time = sqlc.arg(start_time)::TIMESTAMP WITH TIME ZONE
WHERE id = 1;

-- name: PinCurrentRoundTime :exec
UPDATE GameSession
SET current_round_time = sqlc.narg(current_round_time)
WHERE id = 1 AND current_round_time IS NULL;

-- name: HasIncompatibleExtraCheckTimeout :one
SELECT EXISTS (
    SELECT 1 FROM Tasks
    WHERE COALESCE(checker_timeout, 10)::BIGINT + 3 >= sqlc.arg(round_time)::BIGINT
)::BOOLEAN AS incompatible;
