package db_test

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"
	"uuid"

	"github.com/jackc/pgx/v5"

	"github.com/TakuyaYagam1/ForcAD/db"
)

func TestMigrateFreshSchema(t *testing.T) {
	fixture := newMigrationFixture(t)

	if err := db.Migrate(fixture.ctx, fixture.dsn); err != nil {
		t.Fatalf("migrate fresh schema: %v", err)
	}

	var version, tables, sessions, snapshots, dispatchColumns int
	var uuidColumns, uuidDefaults int
	var actionNullable, snapshotIndex, historyIndex, checkerIndex, feedIndex bool
	var deltaColumn, configSingleton, integerSession, scheduleHistoryText bool
	var teamKindColumn, teamKindConstraint, singleNPCIndex bool

	err := fixture.conn.QueryRow(fixture.ctx, `
		SELECT (SELECT max(version_id)::INTEGER FROM goose_db_version WHERE is_applied),
		       (SELECT count(*) FROM pg_class
		        WHERE relnamespace = current_schema()::regnamespace
		          AND relkind IN ('r', 'p')
		          AND relname IN ('gameconfig', 'teams', 'tasks', 'flags', 'stolenflags',
		                          'teamtasks', 'teamtaskslog', 'schedulehistory', 'gamesession',
		                          'dispatchruns', 'checkerjobs', 'gameroundsnapshots',
		                          'checkeractionlogs', 'publicannouncements', 'backup_team_logos')),
		       (SELECT count(*) FROM GameSession WHERE id = 1),
		       (SELECT count(*) FROM GameRoundSnapshots),
	       (SELECT count(*) FROM information_schema.columns
	        WHERE table_schema = current_schema() AND table_name = 'dispatchruns'
	          AND column_name IN ('snapshot_round', 'snapshot_round_start', 'scheduled_at')),
	       (SELECT count(*) FROM information_schema.columns
	        WHERE table_schema = current_schema() AND data_type = 'uuid'
	          AND (table_name, column_name) IN (
	              ('teams', 'id'), ('tasks', 'id'),
	              ('flags', 'id'), ('flags', 'team_id'), ('flags', 'task_id'),
	              ('stolenflags', 'flag_id'), ('stolenflags', 'attacker_id'),
	              ('teamtasks', 'team_id'), ('teamtasks', 'task_id'),
	              ('teamtaskslog', 'id'), ('teamtaskslog', 'team_id'), ('teamtaskslog', 'task_id'),
	              ('dispatchruns', 'id'),
	              ('checkerjobs', 'id'), ('checkerjobs', 'run_id'),
	              ('checkerjobs', 'team_id'), ('checkerjobs', 'task_id'),
	              ('checkeractionlogs', 'id'), ('checkeractionlogs', 'team_id'),
	              ('checkeractionlogs', 'task_id'), ('publicannouncements', 'id'))),
	       (SELECT count(*) FROM information_schema.columns
	        WHERE table_schema = current_schema() AND column_default LIKE '%uuidv7()%'
	          AND (table_name, column_name) IN (
	              ('teams', 'id'), ('tasks', 'id'), ('flags', 'id'), ('teamtaskslog', 'id'),
	              ('dispatchruns', 'id'), ('checkerjobs', 'id'),
	              ('checkeractionlogs', 'id'), ('publicannouncements', 'id'))),
	       (SELECT is_nullable = 'YES' FROM information_schema.columns
	        WHERE table_schema = current_schema() AND table_name = 'checkerjobs'
	          AND column_name = 'action'),
	       to_regclass('game_round_snapshots_created') IS NOT NULL,
	       to_regclass('idx_teamtaskslog_history') IS NOT NULL
	         AND pg_get_indexdef(to_regclass('idx_teamtaskslog_history')::oid)
	             LIKE '%(team_id, ts DESC, id DESC)%',
	       to_regclass('idx_checker_action_logs_team_task_id') IS NOT NULL,
	       to_regclass('idx_stolenflags_public_feed') IS NOT NULL,
	       (SELECT is_nullable = 'YES' FROM information_schema.columns
	        WHERE table_schema = current_schema() AND table_name = 'stolenflags'
	          AND column_name = 'attacker_delta'),
	       (SELECT data_type = 'integer' FROM information_schema.columns
	        WHERE table_schema = current_schema() AND table_name = 'gameconfig' AND column_name = 'id'
	          AND EXISTS (SELECT 1 FROM pg_constraint
	                      WHERE conrelid = 'gameconfig'::regclass AND contype = 'c'
	                        AND pg_get_constraintdef(oid) LIKE '%id = 1%')),
	       (SELECT data_type = 'integer' FROM information_schema.columns
	        WHERE table_schema = current_schema() AND table_name = 'gamesession' AND column_name = 'id'),
	       (SELECT data_type = 'text' AND is_nullable = 'NO' AND column_default = '''player''::text'
	        FROM information_schema.columns
	        WHERE table_schema = current_schema() AND table_name = 'teams' AND column_name = 'kind'),
	       EXISTS (SELECT 1 FROM pg_constraint
	               WHERE conrelid = 'teams'::regclass AND conname = 'teams_kind_check'
	                 AND pg_get_constraintdef(oid) LIKE '%kind = ANY%player%npc%'),
	       EXISTS (SELECT 1 FROM pg_index
	               WHERE indexrelid = to_regclass('teams_single_npc') AND indisunique
	                 AND pg_get_expr(indpred, indrelid) LIKE '%kind = ''npc''%'),
	       (SELECT data_type = 'text' FROM information_schema.columns
	        WHERE table_schema = current_schema() AND table_name = 'schedulehistory' AND column_name = 'id')`).Scan(
		&version, &tables, &sessions, &snapshots, &dispatchColumns, &uuidColumns, &uuidDefaults,
		&actionNullable, &snapshotIndex, &historyIndex, &checkerIndex, &feedIndex, &deltaColumn,
		&configSingleton, &integerSession, &teamKindColumn, &teamKindConstraint, &singleNPCIndex,
		&scheduleHistoryText,
	)

	if err != nil {
		t.Fatal(err)
	}

	if version != 1 || tables != 15 || sessions != 1 || snapshots != 0 || dispatchColumns != 3 ||
		uuidColumns != 21 || uuidDefaults != 8 || !actionNullable || !snapshotIndex || !historyIndex ||
		!checkerIndex || !feedIndex || !deltaColumn ||
		!configSingleton || !integerSession || !teamKindColumn || !teamKindConstraint ||
		!singleNPCIndex || !scheduleHistoryText {
		t.Fatalf("fresh schema: version=%d tables=%d sessions=%d snapshots=%d dispatch_columns=%d uuid_columns=%d uuid_defaults=%d action_nullable=%t snapshot_index=%t history_index=%t checker_index=%t feed_index=%t delta_column=%t config_singleton=%t integer_session=%t team_kind_column=%t team_kind_constraint=%t single_npc_index=%t schedule_history_text=%t",
			version, tables, sessions, snapshots, dispatchColumns, uuidColumns, uuidDefaults, actionNullable,
			snapshotIndex, historyIndex, checkerIndex, feedIndex, deltaColumn,
			configSingleton, integerSession, teamKindColumn, teamKindConstraint, singleNPCIndex, scheduleHistoryText)
	}

	var statsIndexes int

	if err := fixture.conn.QueryRow(fixture.ctx, `
		SELECT count(*) FROM pg_indexes
		WHERE schemaname = current_schema() AND indexdef LIKE '% USING btree (team_id, round)'
		  AND (tablename, indexname) IN (('checkerjobs', 'checker_jobs_team_round'),
		                                ('checkeractionlogs', 'checker_action_logs_team_round'))
	`).Scan(&statsIndexes); err != nil || statsIndexes != 2 {
		t.Fatalf("checker statistics indexes on fresh schema: got %d, want 2; err=%v", statsIndexes, err)
	}

	var appliedRoundNullable, recoverySnapshotNullable, appliedRoundIndex bool

	if err := fixture.conn.QueryRow(fixture.ctx, `
		SELECT (SELECT is_nullable = 'YES' FROM information_schema.columns
		        WHERE table_schema = current_schema() AND table_name = 'stolenflags'
		          AND column_name = 'applied_round'),
		       (SELECT is_nullable = 'YES' FROM information_schema.columns
		        WHERE table_schema = current_schema() AND table_name = 'gameroundsnapshots'
		          AND column_name = 'recovery_snapshot'),
		       to_regclass('idx_stolenflags_applied_round') IS NOT NULL`).
		Scan(&appliedRoundNullable, &recoverySnapshotNullable, &appliedRoundIndex); err != nil {
		t.Fatal(err)
	}

	if !appliedRoundNullable || !recoverySnapshotNullable || !appliedRoundIndex {
		t.Fatalf("round rollback schema: applied_round_nullable=%t recovery_snapshot_nullable=%t applied_round_index=%t",
			appliedRoundNullable, recoverySnapshotNullable, appliedRoundIndex)
	}
}

func TestUUIDv7DefaultsAndRelationships(t *testing.T) {
	fixture := newMigrationFixture(t)

	if err := db.Migrate(fixture.ctx, fixture.dsn); err != nil {
		t.Fatalf("migrate fresh schema: %v", err)
	}

	var teamID, attackerID, taskID, flagID, logID, runID, jobID string

	for _, item := range []struct {
		query string
		dest  *string
	}{
		{`INSERT INTO Teams (name, ip, token) VALUES ('owner', '127.0.0.1', '0123456789abcdef') RETURNING id::text`, &teamID},
		{`INSERT INTO Teams (name, ip, token) VALUES ('attacker', '127.0.0.2', '1123456789abcdef') RETURNING id::text`, &attackerID},
		{`INSERT INTO Tasks (name) VALUES ('task') RETURNING id::text`, &taskID},
	} {
		if err := fixture.conn.QueryRow(fixture.ctx, item.query).Scan(item.dest); err != nil {
			t.Fatal(err)
		}

		assertUUIDv7(t, fixture, *item.dest)
	}

	if err := fixture.conn.QueryRow(fixture.ctx, `INSERT INTO Flags
		(flag, team_id, task_id, round, public_flag_data, private_flag_data)
		VALUES ('FLAG', $1, $2, 1, 'public', 'private') RETURNING id::text`, teamID, taskID).Scan(&flagID); err != nil {
		t.Fatal(err)
	}

	assertUUIDv7(t, fixture, flagID)

	if _, err := fixture.conn.Exec(fixture.ctx, `INSERT INTO StolenFlags (flag_id, attacker_id) VALUES ($1, $2)`, flagID, attackerID); err != nil {
		t.Fatalf("insert UUID stolen-flag links: %v", err)
	}

	if _, err := fixture.conn.Exec(fixture.ctx, `INSERT INTO TeamTasks (team_id, task_id) VALUES ($1, $2)`, teamID, taskID); err != nil {
		t.Fatalf("insert UUID team-task links: %v", err)
	}

	if err := fixture.conn.QueryRow(fixture.ctx, `INSERT INTO TeamTasksLog (team_id, task_id, round)
		VALUES ($1, $2, 1) RETURNING id::text`, teamID, taskID).Scan(&logID); err != nil {
		t.Fatal(err)
	}

	assertUUIDv7(t, fixture, logID)

	if err := fixture.conn.QueryRow(fixture.ctx, `INSERT INTO DispatchRuns
		(schedule_id, round, is_round, round_start) VALUES ('schedule', 1, TRUE, 0) RETURNING id::text`).Scan(&runID); err != nil {
		t.Fatal(err)
	}

	assertUUIDv7(t, fixture, runID)

	if err := fixture.conn.QueryRow(fixture.ctx, `INSERT INTO CheckerJobs
		(run_id, round, payload, team_id, task_id) VALUES ($1, 1, '{}'::JSONB, $2, $3) RETURNING id::text`,
		runID, teamID, taskID).Scan(&jobID); err != nil {
		t.Fatal(err)
	}

	assertUUIDv7(t, fixture, jobID)

	var links int

	if err := fixture.conn.QueryRow(fixture.ctx, `SELECT
		(SELECT count(*) FROM Flags WHERE id = $1 AND team_id = $2 AND task_id = $3) +
		(SELECT count(*) FROM StolenFlags WHERE flag_id = $1 AND attacker_id = $4) +
		(SELECT count(*) FROM TeamTasks WHERE team_id = $2 AND task_id = $3) +
		(SELECT count(*) FROM TeamTasksLog WHERE id = $5 AND team_id = $2 AND task_id = $3) +
		(SELECT count(*) FROM CheckerJobs WHERE id = $6 AND run_id = $7 AND team_id = $2 AND task_id = $3)`,
		flagID, teamID, taskID, attackerID, logID, jobID, runID).Scan(&links); err != nil {
		t.Fatal(err)
	}

	if links != 5 {
		t.Fatalf("UUID entity/link rows = %d, want 5", links)
	}
}

func assertUUIDv7(t *testing.T, fixture *migrationFixture, id string) {
	t.Helper()

	if _, err := uuid.Parse(id); err != nil {
		t.Fatalf("default ID %q is not a UUID: %v", id, err)
	}

	var version int16

	if err := fixture.conn.QueryRow(fixture.ctx, `SELECT uuid_extract_version($1::UUID)`, id).Scan(&version); err != nil {
		t.Fatal(err)
	}

	if version != 7 {
		t.Fatalf("default UUID %s has version %d, want 7", id, version)
	}
}

func TestMigrateRejectsAppliedIntegerIDSchemaWithoutChangingIt(t *testing.T) {
	fixture := newMigrationFixture(t)
	statements := []string{
		`CREATE TABLE goose_db_version (
			id BIGSERIAL PRIMARY KEY, version_id BIGINT NOT NULL,
			is_applied BOOLEAN NOT NULL, tstamp TIMESTAMPTZ NOT NULL DEFAULT now())`,
		`INSERT INTO goose_db_version (version_id, is_applied) VALUES (1, TRUE)`,
		`CREATE TABLE Teams (id INTEGER PRIMARY KEY)`,
		`INSERT INTO Teams (id) VALUES (41)`,
		`CREATE TABLE Tasks (id UUID PRIMARY KEY)`,
		`CREATE TABLE Flags (id UUID, team_id UUID, task_id UUID)`,
		`CREATE TABLE StolenFlags (flag_id UUID, attacker_id UUID)`,
		`CREATE TABLE TeamTasks (team_id UUID, task_id UUID)`,
		`CREATE TABLE TeamTasksLog (id UUID, team_id UUID, task_id UUID)`,
		`CREATE TABLE DispatchRuns (id UUID)`,
		`CREATE TABLE CheckerJobs (id UUID, run_id UUID, team_id UUID, task_id UUID)`,
	}

	for _, statement := range statements {
		if _, err := fixture.conn.Exec(fixture.ctx, statement); err != nil {
			t.Fatalf("prepare applied integer-ID schema: %v", err)
		}
	}

	err := db.Migrate(fixture.ctx, fixture.dsn)

	if err == nil || !strings.Contains(err.Error(), "teams.id has type integer") ||
		!strings.Contains(err.Error(), "initialize a fresh database") {
		t.Fatalf("migration error = %v, want a descriptive integer-ID schema refusal", err)
	}

	var teamIDType string
	var versionRows, maxVersion, teamRows int
	var markerPreserved bool
	var configCreated bool

	if err := fixture.conn.QueryRow(fixture.ctx, `SELECT
		(SELECT data_type FROM information_schema.columns
		 WHERE table_schema = current_schema() AND table_name = 'teams' AND column_name = 'id'),
		(SELECT count(*) FROM goose_db_version),
		(SELECT max(version_id)::INTEGER FROM goose_db_version WHERE is_applied),
		(SELECT count(*) FROM Teams),
		EXISTS (SELECT 1 FROM Teams WHERE id = 41),
		to_regclass('gameconfig') IS NOT NULL`).Scan(
		&teamIDType, &versionRows, &maxVersion, &teamRows, &markerPreserved, &configCreated,
	); err != nil {
		t.Fatal(err)
	}

	if teamIDType != "integer" || versionRows != 1 || maxVersion != 1 || teamRows != 1 ||
		!markerPreserved || configCreated {
		t.Fatalf("refusal changed existing schema: teams.id=%s team_rows=%d marker_preserved=%t ledger_rows=%d version=%d gameconfig_created=%t",
			teamIDType, teamRows, markerPreserved, versionRows, maxVersion, configCreated)
	}
}

func TestMigrateRejectsPreSquashVersionOneSchemaWithoutChangingData(t *testing.T) {
	fixture := newMigrationFixture(t)

	if err := db.Migrate(fixture.ctx, fixture.dsn); err != nil {
		t.Fatalf("migrate fresh schema: %v", err)
	}

	teamID := uuid.NewV7()

	if _, err := fixture.conn.Exec(fixture.ctx, `
		INSERT INTO Teams (id, name, ip, token)
		VALUES ($1, 'legacy-team', '127.0.0.1', '0123456789abcdef')`, teamID); err != nil {
		t.Fatalf("insert legacy team: %v", err)
	}

	if _, err := fixture.conn.Exec(fixture.ctx, `
		DROP INDEX idx_stolenflags_public_feed;
		DROP TABLE PublicAnnouncements;
		DROP VIEW checker_teams;
		DROP VIEW checker_services;
		DROP VIEW checker_action_events;
		ALTER TABLE StolenFlags DROP COLUMN attacker_delta;
		DROP INDEX idx_checker_action_logs_team_task_id;
		DROP TABLE CheckerActionLogs`); err != nil {
		t.Fatalf("prepare pre-squash version-one schema: %v", err)
	}

	before := migrationSchemaState(t, fixture)
	err := db.Migrate(fixture.ctx, fixture.dsn)

	if err == nil || !strings.Contains(err.Error(), "applied migration version 1 has incompatible schema") ||
		!strings.Contains(err.Error(), "initialize a fresh database") {
		t.Fatalf("migration error = %v, want pre-squash version-one schema refusal", err)
	}

	if after := migrationSchemaState(t, fixture); after != before {
		t.Fatalf("refusal changed schema, ledger or team data:\nbefore: %s\nafter: %s", before, after)
	}
}

func TestMigrateRejectsPreSquashVersionThreeWithoutIndex(t *testing.T) {
	fixture := newMigrationFixture(t)

	if err := db.Migrate(fixture.ctx, fixture.dsn); err != nil {
		t.Fatalf("migrate fresh schema: %v", err)
	}

	teamID := uuid.NewV7()

	if _, err := fixture.conn.Exec(fixture.ctx, `
		INSERT INTO Teams (id, name, ip, token)
		VALUES ($1, 'legacy-team', '127.0.0.1', '0123456789abcdef')`, teamID); err != nil {
		t.Fatalf("insert legacy team: %v", err)
	}

	if _, err := fixture.conn.Exec(fixture.ctx, `DROP INDEX idx_stolenflags_public_feed`); err != nil {
		t.Fatalf("prepare pre-squash version-three schema: %v", err)
	}

	if _, err := fixture.conn.Exec(fixture.ctx, `
		INSERT INTO goose_db_version (version_id, is_applied) VALUES (2, TRUE), (3, TRUE)`); err != nil {
		t.Fatalf("prepare pre-squash version-three ledger: %v", err)
	}

	before := migrationSchemaState(t, fixture)
	err := db.Migrate(fixture.ctx, fixture.dsn)

	if err == nil || !strings.Contains(err.Error(), "applied migration version 1 has incompatible schema") ||
		!strings.Contains(err.Error(), "initialize a fresh database") {
		t.Fatalf("migration error = %v, want pre-squash version-three schema refusal", err)
	}

	if after := migrationSchemaState(t, fixture); after != before {
		t.Fatalf("refusal changed schema, ledger or team data:\nbefore: %s\nafter: %s", before, after)
	}
}

func migrationSchemaState(t *testing.T, fixture *migrationFixture) string {
	t.Helper()

	var result string

	if err := fixture.conn.QueryRow(fixture.ctx, `
		SELECT jsonb_build_object(
		    'teams', (SELECT jsonb_agg(t ORDER BY t.id) FROM Teams AS t),
		    'ledger', (SELECT jsonb_agg(v ORDER BY v.id) FROM goose_db_version AS v),
		    'action_logs_table', to_regclass('checkeractionlogs') IS NOT NULL,
		    'announcements_table', to_regclass('publicannouncements') IS NOT NULL,
		    'backup_logos_table', to_regclass('backup_team_logos') IS NOT NULL,
		    'current_round_time', EXISTS (
		        SELECT 1 FROM information_schema.columns
		        WHERE table_schema = current_schema()
		          AND table_name = 'gamesession' AND column_name = 'current_round_time'
		    ),
		    'attacker_delta', EXISTS (
		        SELECT 1 FROM information_schema.columns
		        WHERE table_schema = current_schema()
		          AND table_name = 'stolenflags' AND column_name = 'attacker_delta'
		    ),
		    'team_kind', EXISTS (
		        SELECT 1 FROM information_schema.columns
		        WHERE table_schema = current_schema()
		          AND table_name = 'teams' AND column_name = 'kind'
		    ),
		    'team_kind_constraint', EXISTS (
		        SELECT 1 FROM pg_constraint
		        WHERE conrelid = 'teams'::regclass AND conname = 'teams_kind_check'
		    ),
		    'single_npc_index', to_regclass('teams_single_npc') IS NOT NULL,
		    'feed_index', to_regclass('idx_stolenflags_public_feed') IS NOT NULL
		)::TEXT`).Scan(&result); err != nil {
		t.Fatal(err)
	}

	return result
}

func TestMigrateRepeatPreservesCurrentRows(t *testing.T) {
	fixture := newMigrationFixture(t)

	if err := db.Migrate(fixture.ctx, fixture.dsn); err != nil {
		t.Fatalf("initial migration: %v", err)
	}

	teamID, taskID, runID, jobID := uuid.NewV7(), uuid.NewV7(), uuid.NewV7(), uuid.NewV7()

	populate := func(query string, args ...any) {
		t.Helper()

		if _, err := fixture.conn.Exec(fixture.ctx, query, args...); err != nil {
			t.Fatalf("populate current schema: %v\n%s", err, query)
		}
	}

	populate(`INSERT INTO GameConfig
		(id, game_running, real_round, flag_lifetime, game_hardness, inflation,
		 volga_attacks_mode, round_time, rounds, mode, timezone, start_time)
		VALUES (1, TRUE, 4, 3, 2.5, TRUE, FALSE, 60, 10, 'classic', 'UTC', '2050-01-01T00:00:00Z')`)
	populate(`INSERT INTO Teams (id, name, ip, token) VALUES ($1, 'operator-owned', '127.0.0.1', '0123456789abcdef')`, teamID)
	populate(`INSERT INTO Tasks
		(id, name, checker, gets, puts, places, checker_timeout, default_score)
		VALUES ($1, 'current-task', 'checker.py', 1, 1, 1, 15, 1000)`, taskID)
	populate(`INSERT INTO TeamTasks (team_id, task_id, status, score, checks, checks_passed)
		VALUES ($1, $2, 101, 875, 8, 7)`, teamID, taskID)
	populate(`UPDATE TeamTasks SET public_message = 'current public', private_message = 'current private', command = 'current command'
		WHERE team_id = $1 AND task_id = $2`, teamID, taskID)
	populate(`UPDATE GameSession
		SET generation = 7, snapshot_round = 4,
		    snapshot = jsonb_build_object('round', 4, 'round_start', 1700000000,
		        'team_tasks', jsonb_build_array(jsonb_build_object(
		            'team_id', $1::TEXT, 'task_id', $2::TEXT, 'status', 101,
		            'stolen', 0, 'lost', 0, 'score', 875, 'checks', 8,
		            'checks_passed', 7, 'message', 'current public', 'round', 4)))
		WHERE id = 1`, teamID, taskID)
	populate(`INSERT INTO Flags (flag, team_id, task_id, round, public_flag_data, private_flag_data, vuln_number)
		VALUES ('CURRENT-FLAG', $1, $2, 4, 'public flag', 'private flag', 12)`, teamID, taskID)
	populate(`INSERT INTO GameRoundSnapshots (round, round_start, snapshot)
		VALUES (4, 1700000000, jsonb_build_object('round', 4, 'round_start', 1700000000,
		    'team_tasks', jsonb_build_array(jsonb_build_object(
		        'team_id', $1::TEXT, 'task_id', $2::TEXT, 'status', 101,
		        'stolen', 0, 'lost', 0, 'score', 875, 'checks', 8,
		        'checks_passed', 7, 'message', 'current public', 'round', 4))))`, teamID, taskID)
	populate(`INSERT INTO DispatchRuns
		(id, schedule_id, round, is_round, round_start, snapshot,
		 snapshot_round, snapshot_round_start, scheduled_at)
		VALUES ($1, 'schedule-current', 4, TRUE, 1700000000,
		        jsonb_build_array(jsonb_build_object(
		            'team_id', $2::TEXT, 'task_id', $3::TEXT, 'status', 101,
		            'stolen', 0, 'lost', 0, 'score', 875, 'checks', 8,
		            'checks_passed', 7, 'public_message', 'current public',
		            'private_message', 'current private', 'command', 'current command', 'round', 4)),
		        4, 1700000000, '2026-10-11T10:00:00Z')`, runID, teamID, taskID)
	populate(`INSERT INTO CheckerJobs (id, run_id, round, payload, action, team_id, task_id)
		VALUES ($1, $2, 4,
		        jsonb_build_object('team', jsonb_build_object('id', $3::UUID),
		                           'task', jsonb_build_object('id', $4::UUID),
		                           'workflow', 'classic', 'generation', 7),
		        'classic', $3, $4)`, jobID, runID, teamID, taskID)

	if err := db.Migrate(fixture.ctx, fixture.dsn); err != nil {
		t.Fatalf("repeat migration: %v", err)
	}

	var teamName, token, jobAction, sessionRound, historyRound, flag, publicFlag, privateFlag, dispatchMessage string
	var realRound, generation, score, status, snapshotRound, dispatchStatus int

	if err := fixture.conn.QueryRow(fixture.ctx, `
		SELECT team.name, team.token, config.real_round, session.generation,
		       cell.score::INTEGER, cell.status, session.snapshot_round, job.action,
		       session.snapshot ->> 'round', history.snapshot ->> 'round',
		       flag.flag, flag.public_flag_data, flag.private_flag_data,
		       (dispatch.snapshot -> 0 ->> 'status')::INTEGER, dispatch.snapshot -> 0 ->> 'public_message'
		FROM Teams AS team
		JOIN GameConfig AS config ON config.id = 1
		JOIN GameSession AS session ON session.id = 1
	JOIN TeamTasks AS cell ON cell.team_id = team.id AND cell.task_id = $2
	JOIN CheckerJobs AS job ON job.id = $4
		JOIN GameRoundSnapshots AS history ON history.round = 4
		JOIN Flags AS flag ON flag.flag = 'CURRENT-FLAG'
	JOIN DispatchRuns AS dispatch ON dispatch.id = $3
	WHERE team.id = $1`, teamID, taskID, runID, jobID).Scan(
		&teamName, &token, &realRound, &generation, &score, &status, &snapshotRound,
		&jobAction, &sessionRound, &historyRound, &flag, &publicFlag, &privateFlag,
		&dispatchStatus, &dispatchMessage,
	); err != nil {
		t.Fatal(err)
	}

	if teamName != "operator-owned" || token != "0123456789abcdef" || realRound != 4 || generation != 7 ||
		score != 875 || status != 101 || snapshotRound != 4 || jobAction != "classic" || sessionRound != "4" || historyRound != "4" ||
		flag != "CURRENT-FLAG" || publicFlag != "public flag" || privateFlag != "private flag" || dispatchStatus != 101 || dispatchMessage != "current public" {
		t.Fatalf("current rows changed after repeat migration: team=%q token=%q round=%d generation=%d score=%d status=%d snapshot_round=%d action=%q session_snapshot=%q history_snapshot=%q flag=%q public_flag=%q private_flag=%q dispatch_status=%d dispatch_message=%q",
			teamName, token, realRound, generation, score, status, snapshotRound, jobAction, sessionRound, historyRound,
			flag, publicFlag, privateFlag, dispatchStatus, dispatchMessage)
	}
}

func TestMigrateRejectsUnversionedObjectsWithoutChangingThem(t *testing.T) {
	t.Run("table data", func(t *testing.T) {
		fixture := newMigrationFixture(t)

		if _, err := fixture.conn.Exec(fixture.ctx, `CREATE TABLE owner_data (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`); err != nil {
			t.Fatal(err)
		}

		if _, err := fixture.conn.Exec(fixture.ctx, `INSERT INTO owner_data VALUES (1, 'keep')`); err != nil {
			t.Fatal(err)
		}

		assertUnversionedSchemaRejected(t, fixture)

		var value string
		var appTables int

		if err := fixture.conn.QueryRow(fixture.ctx, `
			SELECT (SELECT value FROM owner_data WHERE id = 1),
			       (SELECT count(*) FROM pg_class
			        WHERE relnamespace = current_schema()::regnamespace
			          AND relname IN ('gameconfig', 'teams', 'gamesession'))`).Scan(&value, &appTables); err != nil {
			t.Fatal(err)
		}

		if value != "keep" || appTables != 0 {
			t.Fatalf("foreign table changed or application DDL ran: value=%q app_tables=%d", value, appTables)
		}
	})

	t.Run("routine", func(t *testing.T) {
		fixture := newMigrationFixture(t)

		if _, err := fixture.conn.Exec(fixture.ctx, `CREATE FUNCTION migration_sentinel() RETURNS INTEGER LANGUAGE SQL AS 'SELECT 7'`); err != nil {
			t.Fatal(err)
		}

		assertUnversionedSchemaRejected(t, fixture)

		var result int

		if err := fixture.conn.QueryRow(fixture.ctx, `SELECT migration_sentinel()`).Scan(&result); err != nil || result != 7 {
			t.Fatalf("foreign routine changed: result=%d error=%v", result, err)
		}
	})

	t.Run("enum type", func(t *testing.T) {
		fixture := newMigrationFixture(t)

		if _, err := fixture.conn.Exec(fixture.ctx, `CREATE TYPE migration_state AS ENUM ('kept')`); err != nil {
			t.Fatal(err)
		}

		assertUnversionedSchemaRejected(t, fixture)

		var values string

		if err := fixture.conn.QueryRow(fixture.ctx, `SELECT enum_range(NULL::migration_state)::TEXT`).Scan(&values); err != nil || values != "{kept}" {
			t.Fatalf("foreign enum changed: values=%q error=%v", values, err)
		}
	})

	t.Run("composite type", func(t *testing.T) {
		fixture := newMigrationFixture(t)

		if _, err := fixture.conn.Exec(fixture.ctx, `CREATE TYPE migration_record AS (value INTEGER)`); err != nil {
			t.Fatal(err)
		}

		assertUnversionedSchemaRejected(t, fixture)

		var typeExists bool

		if err := fixture.conn.QueryRow(fixture.ctx, `SELECT to_regtype('migration_record') IS NOT NULL`).Scan(&typeExists); err != nil || !typeExists {
			t.Fatalf("foreign composite type changed: exists=%t error=%v", typeExists, err)
		}
	})
}

func assertUnversionedSchemaRejected(t *testing.T, fixture *migrationFixture) {
	t.Helper()
	err := db.Migrate(fixture.ctx, fixture.dsn)

	if err == nil || !strings.Contains(err.Error(), "refusing to migrate nonempty unversioned schema") {
		t.Fatalf("migration error = %v, want nonempty unversioned schema refusal", err)
	}

	var version int

	if err := fixture.conn.QueryRow(fixture.ctx, `SELECT max(version_id)::INTEGER FROM goose_db_version WHERE is_applied`).Scan(&version); err != nil {
		t.Fatal(err)
	}

	if version != 0 {
		t.Fatalf("failed migration advanced goose version to %d", version)
	}
}

type migrationFixture struct {
	ctx  context.Context
	dsn  string
	conn *pgx.Conn
}

func newMigrationFixture(t *testing.T) *migrationFixture {
	t.Helper()
	raw := os.Getenv("FORCAD_TEST_DATABASE_URL")

	if raw == "" {
		t.Skip("FORCAD_TEST_DATABASE_URL is not set")
	}

	address, err := url.Parse(raw)

	if err != nil || !strings.HasSuffix(address.Path, "_test") {
		t.Fatal("integration database name must end with _test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	t.Cleanup(cancel)
	admin, err := pgx.Connect(ctx, raw)

	if err != nil {
		t.Fatal(err)
	}

	var random [8]byte

	if _, err := rand.Read(random[:]); err != nil {
		t.Fatal(err)
	}

	schema := "migration_" + hex.EncodeToString(random[:])
	identifier := pgx.Identifier{schema}.Sanitize()

	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+identifier); err != nil {
		_ = admin.Close(context.Background())
		t.Fatal(err)
	}

	t.Cleanup(func() {
		cleanup, done := context.WithTimeout(context.Background(), 10*time.Second)

		defer done()

		if _, err := admin.Exec(cleanup, "DROP SCHEMA "+identifier+" CASCADE"); err != nil {
			t.Error(err)
		}

		_ = admin.Close(cleanup)
	})
	query := address.Query()
	query.Set("search_path", schema)
	address.RawQuery = query.Encode()
	conn, err := pgx.Connect(ctx, address.String())

	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() {
		_ = conn.Close(context.Background())
	})
	return &migrationFixture{
		ctx:  ctx,
		dsn:  address.String(),
		conn: conn,
	}
}
