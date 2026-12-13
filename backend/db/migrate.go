package db

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"fmt"
	"io/fs"

	// Register the pgx driver used by the migration connection.
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/lock"
)

//go:embed migrations/*.sql
var migrations embed.FS

// Migrate is an explicit initializer operation. Application replicas do not
// compete to change the schema while accepting traffic.
func Migrate(ctx context.Context, databaseURL string) (resultErr error) {
	const location = "db.Migrate"

	database, err := sql.Open("pgx", databaseURL)

	if err != nil {
		return fmt.Errorf("%s - open database connection: %w", location, err)
	}

	defer func() {
		if err := database.Close(); err != nil {
			resultErr = errors.Join(resultErr, fmt.Errorf("%s - close database connection: %w", location, err))
		}
	}()

	database.SetMaxOpenConns(1)

	if err := validateAppliedSchema(ctx, database); err != nil {
		return fmt.Errorf("%s - validate existing database schema: %w", location, err)
	}

	files, err := fs.Sub(migrations, "migrations")

	if err != nil {
		return fmt.Errorf("%s - locate embedded migrations: %w", location, err)
	}

	locker, err := lock.NewPostgresSessionLocker()

	if err != nil {
		return fmt.Errorf("%s - create migration lock: %w", location, err)
	}

	provider, err := goose.NewProvider(goose.DialectPostgres, database, files, goose.WithSessionLocker(locker), goose.WithDisableGlobalRegistry(true))

	if err != nil {
		return fmt.Errorf("%s - create migration provider: %w", location, err)
	}

	_, err = provider.Up(ctx)

	if err != nil {
		return fmt.Errorf("%s - apply database migrations: %w", location, err)
	}

	return nil
}

func validateAppliedSchema(ctx context.Context, database *sql.DB) error {
	const location = "db.validateAppliedSchema"

	var versionTableExists bool

	if err := database.QueryRowContext(ctx, `SELECT to_regclass('goose_db_version') IS NOT NULL`).Scan(&versionTableExists); err != nil {
		return fmt.Errorf("%s - check migration ledger: %w", location, err)
	}

	if !versionTableExists {
		return nil
	}

	var versionOneApplied bool

	if err := database.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM goose_db_version
			WHERE version_id = 1 AND is_applied
		)
	`).Scan(&versionOneApplied); err != nil {
		return fmt.Errorf("%s - read migration ledger: %w", location, err)
	}

	if !versionOneApplied {
		return nil
	}

	var tableName, columnName string
	var dataType sql.NullString

	err := database.QueryRowContext(ctx, `
		WITH expected(table_name, column_name, data_type) AS (
			VALUES
				('teams', 'id', 'uuid'), ('teams', 'kind', 'text'),
				('tasks', 'id', 'uuid'),
				('flags', 'id', 'uuid'), ('flags', 'team_id', 'uuid'), ('flags', 'task_id', 'uuid'),
				('flags', 'flag_epoch', 'bigint'), ('teamtasks', 'flag_epoch', 'bigint'),
				('checkerjobs', 'flag_epoch', 'bigint'),
				('stolenflags', 'flag_id', 'uuid'), ('stolenflags', 'attacker_id', 'uuid'),
				('stolenflags', 'applied_round', 'integer'),
				('gameroundsnapshots', 'recovery_snapshot', 'jsonb'),
				('teamtasks', 'team_id', 'uuid'), ('teamtasks', 'task_id', 'uuid'),
				('teamtaskslog', 'id', 'uuid'), ('teamtaskslog', 'team_id', 'uuid'), ('teamtaskslog', 'task_id', 'uuid'),
				('dispatchruns', 'id', 'uuid'),
				('checkerjobs', 'id', 'uuid'), ('checkerjobs', 'run_id', 'uuid'),
				('checkerjobs', 'team_id', 'uuid'), ('checkerjobs', 'task_id', 'uuid'),
				('checkeractionlogs', 'id', 'uuid'),
				('checkeractionlogs', 'team_id', 'uuid'),
				('checkeractionlogs', 'task_id', 'uuid'),
				('publicannouncements', 'id', 'uuid'),
				('stolenflags', 'attacker_delta', 'double precision'),
				('gameconfig', 'extra_checks', 'integer'),
				('gamesession', 'current_round_time', 'integer'),
				('checkerjobs', 'not_before', 'timestamp with time zone'),
				('checkerjobs', 'expires_at', 'timestamp with time zone'),
				('checkerjobs', 'aggregate_round', 'boolean'),
				('checkerjobs', 'result', 'jsonb')
		)
		SELECT expected.table_name, expected.column_name, actual.data_type
		FROM expected
		LEFT JOIN information_schema.columns AS actual
		  ON actual.table_schema = current_schema()
		 AND actual.table_name = expected.table_name
		 AND actual.column_name = expected.column_name
		WHERE actual.data_type IS DISTINCT FROM expected.data_type
		ORDER BY actual.data_type IS NULL, expected.data_type <> 'uuid', expected.table_name, expected.column_name
		LIMIT 1
	`).Scan(&tableName, &columnName, &dataType)

	if errors.Is(err, sql.ErrNoRows) {
		var feedIndexExists bool

		if err := database.QueryRowContext(ctx, `SELECT to_regclass('idx_stolenflags_public_feed') IS NOT NULL`).Scan(&feedIndexExists); err != nil {
			return fmt.Errorf("%s - inspect public event index: %w", location, err)
		}

		if !feedIndexExists {
			return fmt.Errorf("%s - applied migration version 1 has incompatible schema: missing idx_stolenflags_public_feed; initialize a fresh database", location)
		}

		var npcIndexExists bool

		if err := database.QueryRowContext(ctx, `SELECT to_regclass('teams_single_npc') IS NOT NULL`).Scan(&npcIndexExists); err != nil {
			return fmt.Errorf("%s - inspect single NPC index: %w", location, err)
		}

		if !npcIndexExists {
			return fmt.Errorf("%s - applied migration version 1 has incompatible schema: missing teams_single_npc; initialize a fresh database", location)
		}

		var appliedRoundIndexExists bool

		if err := database.QueryRowContext(ctx, `SELECT to_regclass('idx_stolenflags_applied_round') IS NOT NULL`).Scan(&appliedRoundIndexExists); err != nil {
			return fmt.Errorf("%s - inspect applied-round index: %w", location, err)
		}

		if !appliedRoundIndexExists {
			return fmt.Errorf("%s - applied migration version 1 has incompatible schema: missing idx_stolenflags_applied_round; initialize a fresh database", location)
		}

		return validateFlagEpochTriggers(ctx, database)
	}

	if err != nil {
		return fmt.Errorf("%s - inspect schema columns: %w", location, err)
	}

	actualType := "missing"

	if dataType.Valid {
		actualType = dataType.String
	}

	return fmt.Errorf(
		"%s - applied migration version 1 has incompatible schema: %s.%s has type %s; initialize a fresh database",
		location, tableName, columnName, actualType,
	)
}

func validateFlagEpochTriggers(ctx context.Context, database *sql.DB) error {
	const location = "db.validateFlagEpochTriggers"

	var enabled bool

	if err := database.QueryRowContext(ctx, `
		SELECT count(*) = 2 FROM pg_trigger
		WHERE (tgrelid, tgname) IN (('teams'::regclass, 'team_flag_epoch'), ('tasks'::regclass, 'task_flag_epoch'))
		  AND tgenabled IN ('O', 'A')
	`).Scan(&enabled); err != nil {
		return fmt.Errorf("%s - inspect flag revocation triggers: %w", location, err)
	}

	if !enabled {
		return fmt.Errorf("%s - applied migration version 1 has incompatible schema: missing flag revocation triggers; initialize a fresh database", location)
	}

	return nil
}
