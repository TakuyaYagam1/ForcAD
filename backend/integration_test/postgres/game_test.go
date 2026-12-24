package postgres_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/config"
	"github.com/TakuyaYagam1/ForcAD/integration_test/testutil"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/v1/response"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/jackc/pgx/v5/pgxpool"
)

func gameDocument(t *testing.T) config.Document {
	t.Helper()
	document, err := config.DecodeDocument(strings.NewReader(`game:
  mode: classic
  round_time: 60
  rounds: 3
  start_time: 2050-01-01 00:00:00
  flag_lifetime: 3
tasks:
  - name: example
    checker: example/checker.py
teams:
  - name: first
    ip: 127.0.0.1
    token: "0000000000000001"
  - name: second
    ip: 127.0.0.2
    token: "0000000000000002"
`))

	if err != nil {
		t.Fatal(err)
	}

	return document
}

func TestInitializationPreservesExistingGame(t *testing.T) {
	pool, _ := testutil.Database(t)
	ctx := context.Background()
	store := postgres.NewGameStore(pool)
	document := gameDocument(t)
	created, err := store.Initialize(ctx, document)

	if err != nil || !created {
		t.Fatalf("initialize: %v %v", created, err)
	}

	board, err := store.Board(ctx)

	if err != nil {
		t.Fatal(err)
	}

	if len(board.Teams) != 2 || len(board.Tasks) != 1 || len(board.Cells) != 2 {
		t.Fatalf("initial board: %+v", board)
	}

	var snapshot domain.GameState

	if err := json.Unmarshal(board.Lifecycle.Session.Snapshot, &snapshot); err != nil {
		t.Fatal(err)
	}

	if snapshot.Round != 0 || len(snapshot.TeamTasks) != 2 || snapshot.TeamTasks[0].Score != 2500 {
		t.Fatalf("initial snapshot: %+v", snapshot)
	}

	team := board.Teams[0]
	teamVersion := team.EditVersion()
	team.Name = "edited"

	if _, err := store.UpdateTeam(ctx, team, teamVersion); err != nil {
		t.Fatal(err)
	}

	created, err = store.Initialize(ctx, document)

	if err != nil || created {
		t.Fatalf("repeated initialization: %v %v", created, err)
	}

	teams, err := store.Teams(ctx, false)

	if err != nil || teams[0].Name != "edited" || teams[0].Token != "0000000000000001" {
		t.Fatalf("existing data overwritten: %+v %v", teams, err)
	}
}

func TestGameActionsPersistPauseAndRejectStaleGeneration(t *testing.T) {
	pool, _ := testutil.Database(t)
	ctx := context.Background()
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(ctx, gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	now := time.Date(2026, 10, 11, 10, 0, 0, 0, time.UTC)

	if err := store.ChangeState(ctx, "start_final", new(int64(0)), now); err != nil {
		t.Fatal(err)
	}

	life, err := store.Lifecycle(ctx)

	if err != nil {
		t.Fatal(err)
	}

	if !life.Config.GameRunning || life.Session.FinalStart == nil || life.Session.PracticeStart != nil || life.Session.Generation != 1 {
		t.Fatalf("start final: %+v", life)
	}

	if err := store.ChangeState(ctx, "pause", new(int64(0)), now); err == nil {
		t.Fatal("accepted stale generation")
	}

	if err := store.ChangeState(ctx, "pause", new(int64(1)), now); err != nil {
		t.Fatal(err)
	}

	if err := store.ChangeState(ctx, "resume", new(int64(1)), now.Add(12*time.Second)); err != nil {
		t.Fatal(err)
	}

	life, err = store.Lifecycle(ctx)

	if err != nil {
		t.Fatal(err)
	}

	if life.Session.PausedAt != nil || life.Session.PausedSeconds != 12 {
		t.Fatalf("pause accounting: %+v", life.Session)
	}

	if err := store.ChangeState(ctx, "finish", nil, now.Add(15*time.Second)); err != nil {
		t.Fatal(err)
	}

	if err := store.ChangeState(ctx, "resume", nil, now.Add(16*time.Second)); err == nil {
		t.Fatal("resumed finished final")
	}

	if err := store.ChangeState(ctx, "start_final", nil, now.Add(17*time.Second)); err == nil {
		t.Fatal("restarted finished final")
	}

	if err := store.ChangeState(ctx, "unknown", nil, now); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("unknown action: %v", err)
	}
}

func TestPublicHistoryIncludesOnlyCompletedRoundSnapshots(t *testing.T) {
	pool, _ := testutil.Database(t)
	ctx := context.Background()
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(ctx, gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	teams, tasks := gameEntityIDs(ctx, t, store)

	var extraTaskID uuid.UUID

	if err := pool.QueryRow(ctx, `INSERT INTO Tasks (name) VALUES ('history-extra') RETURNING id`).Scan(&extraTaskID); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `INSERT INTO TeamTasksLog(team_id,task_id,round,status,public_message,private_message,command)
		VALUES($1,$2,2,103,'unfinished','private diagnostic','private command')`, teams[0], tasks[0]); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `UPDATE TeamTasksLog SET ts = now() - interval '1 minute' WHERE round = 2 AND team_id = $1`, teams[0]); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `INSERT INTO TeamTasksLog(team_id,task_id,round,status,public_message,private_message,command)
		VALUES($1,$2,1,101,'completed','private completed','private command')`, teams[0], extraTaskID); err != nil {
		t.Fatal(err)
	}

	snapshot, err := json.Marshal(domain.RoundSnapshot{
		Round:      1,
		RoundStart: 1700000000,
		TeamTasks: []domain.PublicCell{{
			TeamID:       teams[0],
			TaskID:       tasks[0],
			Status:       101,
			Score:        2500,
			Checks:       1,
			ChecksPassed: 1,
			Message:      "UP",
		}, {
			TeamID: teams[1],
			TaskID: tasks[0],
			Status: 104,
		}},
	})

	if err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `INSERT INTO GameRoundSnapshots(round,round_start,snapshot) VALUES(1,1700000000,$1)`, snapshot); err != nil {
		t.Fatal(err)
	}

	public, err := store.PublicHistory(ctx, teams[0], nil, nil)

	if err != nil {
		t.Fatal(err)
	}

	if len(public) != 1 || public[0].Round != 1 || public[0].TeamID != teams[0] || public[0].Status != 101 || public[0].Message != "UP" {
		t.Fatalf("public history: %+v", public)
	}

	private, err := store.History(ctx, teams[0], nil)

	if err != nil {
		t.Fatal(err)
	}

	if len(private) != 2 || private[0].PrivateMessage != "private completed" || private[0].Round != 1 ||
		private[1].PrivateMessage != "private diagnostic" || private[1].Round != 2 {
		t.Fatalf("organizer history: %+v", private)
	}

	filtered, err := store.History(ctx, teams[0], &tasks[0])

	if err != nil {
		t.Fatal(err)
	}

	if len(filtered) != 1 || filtered[0].Round != 2 {
		t.Fatalf("task-filtered organizer history: %+v", filtered)
	}

	if filtered[0].RoundDelta.FPKnown || filtered[0].RoundDelta.CountsKnown {
		t.Fatalf("unpublished round has deltas: %+v", filtered[0].RoundDelta)
	}

	if _, err := pool.Exec(ctx, `
		UPDATE GameRoundSnapshots SET snapshot = jsonb_set(snapshot, '{team_tasks,0,lost}', '305') WHERE round=1;
		INSERT INTO GameRoundSnapshots(round,round_start,snapshot)
		SELECT 2,1700000060,jsonb_set(jsonb_set(jsonb_set(snapshot, '{team_tasks,0,score}', '2530.5'),
			'{team_tasks,0,stolen}', '7'), '{team_tasks,0,checks}', '2')
		FROM GameRoundSnapshots WHERE round=1;
	`); err != nil {
		t.Fatal(err)
	}

	filtered, err = store.History(ctx, teams[0], &tasks[0])

	if err != nil || len(filtered) != 1 || filtered[0].RoundDelta != (domain.RoundCellDelta{
		FP:          30.5,
		Captured:    7,
		Lost:        0,
		Checks:      1,
		FPKnown:     true,
		CountsKnown: true,
	}) {
		t.Fatalf("expected round delta rather than cumulative loss of 305: %+v, err=%v", filtered, err)
	}
}

func TestPublicHistoryUsesAppliedRoundWithoutNextDispatch(t *testing.T) {
	pool, _ := testutil.Database(t)
	ctx := t.Context()
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(ctx, gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	teams, tasks := gameEntityIDs(ctx, t, store)
	victim, attacker, task := teams[0], teams[1], tasks[0]

	if _, err := pool.Exec(ctx, `
		WITH planted AS (
		    INSERT INTO Flags (team_id, task_id, round, flag, public_flag_data, private_flag_data)
		    VALUES ($1, $3, 1, 'capture-before-round-start', '', '')
		    RETURNING id
		)
		INSERT INTO StolenFlags (flag_id, attacker_id, submit_time, attacker_delta, applied_round)
		SELECT id, $2::UUID, to_timestamp(1700000059), 13.5, 2 FROM planted`, victim, attacker, task); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO GameRoundSnapshots (round, round_start, snapshot, recovery_snapshot)
		SELECT round, started, jsonb_build_object(
		    'team_tasks', jsonb_build_array(jsonb_build_object('team_id', $1::UUID, 'task_id', $2::UUID))
		), '{}'::JSONB
		FROM (VALUES (1, 1700000000), (2, 1700000060)) AS rounds(round, started)`, victim, task); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO DispatchRuns (schedule_id, round, is_round, completed, round_start)
		VALUES ('classic_rounds', 1, TRUE, TRUE, 1700000000), ('classic_rounds', 2, TRUE, TRUE, 1700000060)`); err != nil {
		t.Fatal(err)
	}

	history, err := store.PublicHistory(ctx, victim, &task, nil)

	if err != nil || len(history) != 2 {
		t.Fatalf("history: %+v, %v", history, err)
	}

	current, previous := history[0], history[1]

	if current.Round != 2 || current.RoundFlagsLost == nil || *current.RoundFlagsLost != 1 ||
		current.RoundOpponentFP == nil || *current.RoundOpponentFP != 13.5 ||
		len(current.RoundAttackers) != 1 || current.RoundAttackers[0].TeamID != attacker {
		t.Fatalf("capture not attributed to applied round: %+v", current)
	}

	if previous.Round != 1 || previous.RoundFlagsLost == nil || *previous.RoundFlagsLost != 0 {
		t.Fatalf("capture attributed to receipt round: %+v", previous)
	}
}

func TestPublicHistoryPagesMatchingCompletedRounds(t *testing.T) {
	pool, _ := testutil.Database(t)
	ctx := t.Context()
	store := postgres.NewGameStore(pool)
	document := gameDocument(t)
	otherTask := document.Tasks[0]
	otherTask.Name = "other"
	document.Tasks = append(document.Tasks, otherTask)

	if _, err := store.Initialize(ctx, document); err != nil {
		t.Fatal(err)
	}

	lookupID := func(query string) uuid.UUID {
		t.Helper()

		var id uuid.UUID

		if err := pool.QueryRow(ctx, query).Scan(&id); err != nil {
			t.Fatal(err)
		}

		return id
	}

	teamID := lookupID(`SELECT id FROM Teams WHERE name = 'first'`)
	otherTeamID := lookupID(`SELECT id FROM Teams WHERE name = 'second'`)
	taskID := lookupID(`SELECT id FROM Tasks WHERE name = 'example'`)
	otherTaskID := lookupID(`SELECT id FROM Tasks WHERE name = 'other'`)

	if _, err := pool.Exec(ctx, `
		INSERT INTO GameRoundSnapshots (round, round_start, snapshot)
		SELECT round_number, start_epoch::DOUBLE PRECISION,
		       jsonb_build_object(
		           'round', round_number,
		           'round_start', start_epoch,
		           'team_tasks',
		           jsonb_build_array(
		               jsonb_build_object(
		                   'team_id', $1::UUID, 'task_id', $2::UUID,
		                   'status', 101, 'score', 2500
		               ),
		               jsonb_build_object(
		                   'team_id', $3::UUID, 'task_id', $4::UUID,
		                   'status', 102, 'score', 2400
		               )
		           ) || CASE WHEN round_number % 3 = 0 THEN
		               jsonb_build_array(jsonb_build_object(
		                   'team_id', $5::UUID, 'task_id', $6::UUID,
		                   'status', 101, 'score', 2500
		               ))
		           ELSE '[]'::JSONB END
		       )
		FROM (
		    SELECT round_number, 1700000000 + round_number * 60 AS start_epoch
		    FROM generate_series(1, 420) AS rounds(round_number)
		) AS snapshot_data`,
		teamID, otherTaskID, otherTeamID, taskID, teamID, taskID,
	); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO DispatchRuns (schedule_id, round, is_round, completed, round_start)
		SELECT 'public-history', round_number, TRUE, round_number <= 420,
		       (1700000000 + round_number * 60)::DOUBLE PRECISION
		FROM generate_series(1, 421) AS rounds(round_number)`); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO TeamTasksLog (team_id, task_id, round, status, public_message, private_message, command)
		VALUES ($1, $2, 0, 103, 'unfinished', 'private diagnostic', 'private command'),
		       ($1, $2, 421, 103, 'unfinished', 'private diagnostic', 'private command')`,
		teamID, taskID,
	); err != nil {
		t.Fatal(err)
	}

	var capturedFlagID, lostFlagID uuid.UUID

	if err := pool.QueryRow(ctx, `
		INSERT INTO Flags (team_id, task_id, round, flag, public_flag_data, private_flag_data)
		VALUES ($1, $2, 300, 'history-captured', '', '')
		RETURNING id`, otherTeamID, taskID).Scan(&capturedFlagID); err != nil {
		t.Fatal(err)
	}

	if err := pool.QueryRow(ctx, `
		INSERT INTO Flags (team_id, task_id, round, flag, public_flag_data, private_flag_data)
		VALUES ($1, $2, 299, 'history-lost', '', '')
		RETURNING id`, teamID, taskID).Scan(&lostFlagID); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO StolenFlags (flag_id, attacker_id, submit_time, attacker_delta)
		VALUES ($1, $2, to_timestamp($3::DOUBLE PRECISION + 1), 7.5),
		       ($4, $5, to_timestamp($3::DOUBLE PRECISION + 2), 3.25)`,
		capturedFlagID, teamID, 1700000000+300*60, lostFlagID, otherTeamID,
	); err != nil {
		t.Fatal(err)
	}

	var thirdTeamID uuid.UUID

	if err := pool.QueryRow(ctx, `
		INSERT INTO Teams (name, ip, token) VALUES ('third', '127.0.0.3', '0000000000000003')
		RETURNING id`).Scan(&thirdTeamID); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		WITH flags AS (
		    INSERT INTO Flags (team_id, task_id, round, flag, public_flag_data, private_flag_data)
		    VALUES ($1, $2, 299, 'history-lost-again', '', ''),
		           ($1, $3, 299, 'history-other-service', '', ''),
		           ($1, $2, 300, 'history-at-boundary', '', '')
		    RETURNING id, flag
		)
		INSERT INTO StolenFlags (flag_id, attacker_id, submit_time, attacker_delta)
		SELECT id, $4::UUID, to_timestamp($6::DOUBLE PRECISION +
		           CASE WHEN flag = 'history-at-boundary' THEN 60 ELSE 3 END),
		       CASE WHEN flag = 'history-lost-again' THEN 4.25 ELSE 99 END
		FROM flags
		UNION ALL
		SELECT $5, $7::UUID, to_timestamp($6::DOUBLE PRECISION + 4), NULL`,
		teamID, taskID, otherTaskID, otherTeamID, lostFlagID, 1700000000+300*60, thirdTeamID,
	); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `UPDATE Teams SET active = FALSE WHERE id = $1`, teamID); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `UPDATE Tasks SET active = FALSE WHERE id = $1`, taskID); err != nil {
		t.Fatal(err)
	}

	defaultHistory, err := store.PublicHistory(ctx, teamID, nil, nil)

	if err != nil {
		t.Fatal(err)
	}

	defaultRounds := make(map[int32]struct{}, 50)
	targetRows := 0

	for _, row := range defaultHistory {
		if row.TeamID != teamID || row.Round < 371 || row.Round > 420 {
			t.Fatalf("default history escaped the latest 50 team snapshots: %+v", row)
		}

		defaultRounds[row.Round] = struct{}{}

		if row.TaskID == taskID {
			targetRows++
		}
	}

	if len(defaultRounds) != 50 || len(defaultHistory) != 67 || targetRows != 17 {
		t.Fatalf("default history: rounds=%d rows=%d matching service=%d", len(defaultRounds), len(defaultHistory), targetRows)
	}

	if defaultHistory[0].Round != 420 || defaultHistory[len(defaultHistory)-1].Round != 371 {
		t.Fatalf("default history not newest first: first=%d last=%d", defaultHistory[0].Round, defaultHistory[len(defaultHistory)-1].Round)
	}

	readServicePage := func(throughRound *int32) []domain.PublicCell {
		t.Helper()
		rows, err := store.PublicHistory(ctx, teamID, &taskID, throughRound)

		if err != nil {
			t.Fatal(err)
		}

		return rows
	}

	assertServicePage := func(
		name string,
		rows []domain.PublicCell,
		wantCount, wantFirst, wantLast int32,
	) {
		t.Helper()

		if len(rows) != int(wantCount) {
			t.Fatalf("%s page size = %d, want %d", name, len(rows), wantCount)
		}

		for i, row := range rows {
			if row.TeamID != teamID || row.TaskID != taskID || row.Round == 0 || row.Round > 420 {
				t.Fatalf("%s page exposed a non-snapshot/non-service row: %+v", name, row)
			}

			if i > 0 && rows[i-1].Round-row.Round != 3 {
				t.Fatalf("%s page rounds are not unique, descending sparse rounds: %d then %d",
					name, rows[i-1].Round, row.Round)
			}
		}

		if rows[0].Round != wantFirst || rows[len(rows)-1].Round != wantLast {
			t.Fatalf("%s page range = %d..%d, want %d..%d",
				name, rows[0].Round, rows[len(rows)-1].Round, wantFirst, wantLast)
		}
	}

	firstPage := readServicePage(nil)
	assertServicePage("first", firstPage, 50, 420, 273)
	cursor := firstPage[len(firstPage)-1].Round - 1
	secondPage := readServicePage(&cursor)
	assertServicePage("second", secondPage, 50, 270, 123)

	if firstPage[len(firstPage)-1].Round-secondPage[0].Round < 2 {
		t.Fatalf("cursor crossed fewer than two round numbers: %d then %d",
			firstPage[len(firstPage)-1].Round, secondPage[0].Round)
	}

	cursor = secondPage[len(secondPage)-1].Round - 1
	thirdPage := readServicePage(&cursor)
	assertServicePage("third", thirdPage, 40, 120, 3)
	cursor = thirdPage[len(thirdPage)-1].Round - 1

	if remaining := readServicePage(&cursor); len(remaining) != 0 {
		t.Fatalf("history remained below the final cursor: %+v", remaining)
	}

	inclusiveRound := int32(300)
	inclusivePage := readServicePage(&inclusiveRound)
	assertServicePage("inclusive", inclusivePage, 50, 300, 153)
	round300 := firstPage[(420-300)/3]

	if round300.Round != 300 || round300.RoundFlagsCaptured == nil || *round300.RoundFlagsCaptured != 1 ||
		round300.RoundFPGained == nil || *round300.RoundFPGained != 7.5 ||
		round300.RoundFlagsLost == nil || *round300.RoundFlagsLost != 3 ||
		round300.RoundOpponentFP != nil {
		t.Fatalf("round 300 FP projection changed: %+v", round300)
	}

	data, err := json.Marshal(response.PublicHistory(round300))

	if err != nil {
		t.Fatal(err)
	}

	var breakdown struct {
		RoundAttackers []struct {
			TeamID uuid.UUID `json:"team_id"`
			Name   string    `json:"name"`
			Flags  int64     `json:"flags"`
			FP     *float64  `json:"fp"`
		} `json:"round_attackers"`
	}

	if err := json.Unmarshal(data, &breakdown); err != nil {
		t.Fatal(err)
	}

	attackers := breakdown.RoundAttackers

	if len(attackers) != 2 ||
		attackers[0].TeamID != otherTeamID || attackers[0].Name != "second" ||
		attackers[0].Flags != 2 || attackers[0].FP == nil || *attackers[0].FP != 7.5 ||
		attackers[1].TeamID != thirdTeamID || attackers[1].Name != "third" ||
		attackers[1].Flags != 1 || attackers[1].FP != nil {
		t.Fatalf("round 300 attacker breakdown = %s", data)
	}
}

func TestRoundLimitUpdatePreservesFinishedGame(t *testing.T) {
	pool, _ := testutil.Database(t)
	ctx := t.Context()
	game := postgres.NewGameStore(pool)

	if _, err := game.Initialize(ctx, gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	if err := game.ChangeState(ctx, "start_final", nil, time.Now()); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `UPDATE GameConfig SET real_round=7`); err != nil {
		t.Fatal(err)
	}

	if err := game.ChangeState(ctx, "finish", nil, time.Now()); err != nil {
		t.Fatal(err)
	}

	before, err := game.Lifecycle(ctx)

	if err != nil {
		t.Fatal(err)
	}

	for _, rounds := range []*int32{new(int32(300)), nil} {
		if err := game.SetRoundLimit(ctx, rounds); err != nil {
			t.Fatal(err)
		}

		after, err := game.Lifecycle(ctx)

		if err != nil {
			t.Fatal(err)
		}

		if !after.Finished() || after.Config.RealRound != before.Config.RealRound || after.Session.Generation != before.Session.Generation {
			t.Fatalf("round limit changed terminal lifecycle: %+v", after)
		}

		if (rounds == nil) != (after.Config.Rounds == nil) || rounds != nil && *rounds != *after.Config.Rounds {
			t.Fatalf("round limit not updated: %v", after.Config.Rounds)
		}
	}
}

func TestConfirmedResetPreservesSchemaAndMigrationLedger(t *testing.T) {
	pool, _ := testutil.Database(t)
	ctx := t.Context()
	store := postgres.NewGameStore(pool)
	document := gameDocument(t)

	if _, err := store.Initialize(ctx, document); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `CREATE TABLE unrelated (value TEXT); INSERT INTO unrelated VALUES ('keep')`); err != nil {
		t.Fatal(err)
	}

	var migrationsBefore int

	if err := pool.QueryRow(ctx, `SELECT count(*) FROM goose_db_version`).Scan(&migrationsBefore); err != nil {
		t.Fatal(err)
	}

	for range 2 {
		if err := store.ResetGameData(ctx); err != nil {
			t.Fatal(err)
		}

		var games, teams, sessions, migrations, unrelated int

		if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM GameConfig), (SELECT count(*) FROM Teams), (SELECT count(*) FROM GameSession), (SELECT count(*) FROM goose_db_version), (SELECT count(*) FROM unrelated)`).Scan(&games, &teams, &sessions, &migrations, &unrelated); err != nil {
			t.Fatal(err)
		}

		if games != 0 || teams != 0 || sessions != 1 || migrations != migrationsBefore || unrelated != 1 {
			t.Fatalf("reset affected schema or unrelated data: %d %d %d %d %d", games, teams, sessions, migrations, unrelated)
		}
	}

	if created, err := store.Initialize(ctx, document); err != nil || !created {
		t.Fatalf("reinitialize after reset: created=%v err=%v", created, err)
	}

	teams, err := store.Teams(ctx, false)

	if err != nil || len(teams) != len(document.Teams) || teams[0].Token != document.Teams[0].Token {
		t.Fatalf("configured teams/tokens not restored: %v %v", teams, err)
	}
}

func TestHardResetPreservesConfigurationAndClearsRuntime(t *testing.T) {
	pool, _ := testutil.Database(t)
	ctx := t.Context()
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(ctx, gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	teams, tasks := gameEntityIDs(ctx, t, store)
	now := time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)

	if err := store.ChangeState(ctx, "start_final", new(int64(0)), now); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `UPDATE GameConfig SET real_round = 1`); err != nil {
		t.Fatal(err)
	}

	if err := store.ChangeState(ctx, "finish", new(int64(1)), now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}

	configBefore, err := store.Lifecycle(ctx)

	if err != nil {
		t.Fatal(err)
	}

	teamsBefore, err := store.Teams(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	tasksBefore, err := store.Tasks(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	var flagID uuid.UUID

	if err := pool.QueryRow(ctx, `
		INSERT INTO Flags(flag, team_id, task_id, round, public_flag_data, private_flag_data)
		VALUES ('flag-hard-reset', $1, $2, 1, 'public', 'private')
		RETURNING id`, teams[0], tasks[0]).Scan(&flagID); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `INSERT INTO StolenFlags(flag_id, attacker_id) VALUES ($1, $2)`, flagID, teams[1]); err != nil {
		t.Fatal(err)
	}

	var runID uuid.UUID

	if err := pool.QueryRow(ctx, `
		INSERT INTO DispatchRuns(schedule_id, round, is_round, round_start)
		VALUES ('hard-reset', 1, TRUE, 1)
		RETURNING id`).Scan(&runID); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO CheckerJobs(run_id, round, payload, action)
		VALUES ($1, 1, '{}'::JSONB, 'check_only')`,
		runID); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO CheckerActionLogs(team_id, task_id, round, action, stage, started_at, finished_at, duration_ms, status)
		VALUES ($1, $2, 1, 'check', 'check_only', $3, $3, 0, 101)`,
		teams[0], tasks[0], now); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO TeamTasksLog(team_id, task_id, round, status)
		VALUES ($1, $2, 1, 103)`,
		teams[0], tasks[0]); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO GameRoundSnapshots(round, round_start, snapshot)
		VALUES (1, 1, '{}'::JSONB);
		INSERT INTO ScheduleHistory(id) VALUES ('hard-reset');
		INSERT INTO PublicAnnouncements(title, markdown, author)
		VALUES ('title', 'announcement', 'admin')`); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		UPDATE TeamTasks
		SET status = 103, stolen = 2, lost = 1, score = 99, checks = 3, checks_passed = 2,
		    public_message = 'public', private_message = 'private', command = 'command'
		WHERE team_id = $1 AND task_id = $2`, teams[0], tasks[0]); err != nil {
		t.Fatal(err)
	}

	if err := store.ResetGameState(ctx); err != nil {
		t.Fatal(err)
	}

	life, err := store.Lifecycle(ctx)

	if err != nil {
		t.Fatal(err)
	}

	if life.Config.GameRunning || life.Config.RealRound != 0 || life.Session.Generation != configBefore.Session.Generation+1 ||
		life.Session.FinalStart != nil || life.Session.PracticeStart != nil || life.Session.PausedAt != nil {
		t.Fatalf("reset lifecycle: %+v", life)
	}

	teamsAfter, err := store.Teams(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	tasksAfter, err := store.Tasks(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	if len(teamsAfter) != len(teamsBefore) || len(tasksAfter) != len(tasksBefore) ||
		teamsAfter[0].ID != teamsBefore[0].ID || teamsAfter[0].Token != teamsBefore[0].Token ||
		tasksAfter[0].ID != tasksBefore[0].ID || tasksAfter[0].DefaultScore != tasksBefore[0].DefaultScore {
		t.Fatalf("configuration changed: teams=%+v tasks=%+v", teamsAfter, tasksAfter)
	}

	var flags, stolen, logs, jobs, actionLogs, runs, snapshots, schedule, announcements int

	if err := pool.QueryRow(ctx, `
		SELECT (SELECT count(*) FROM Flags), (SELECT count(*) FROM StolenFlags),
		       (SELECT count(*) FROM TeamTasksLog), (SELECT count(*) FROM CheckerJobs),
		       (SELECT count(*) FROM CheckerActionLogs), (SELECT count(*) FROM DispatchRuns),
		       (SELECT count(*) FROM GameRoundSnapshots), (SELECT count(*) FROM ScheduleHistory),
		       (SELECT count(*) FROM PublicAnnouncements)`).Scan(
		&flags, &stolen, &logs, &jobs, &actionLogs, &runs, &snapshots, &schedule, &announcements); err != nil {
		t.Fatal(err)
	}

	if flags != 0 || stolen != 0 || logs != 0 || jobs != 0 || actionLogs != 0 || runs != 0 ||
		snapshots != 0 || schedule != 0 || announcements != 0 {
		t.Fatalf("ephemeral rows remain: %d %d %d %d %d %d %d %d %d",
			flags, stolen, logs, jobs, actionLogs, runs, snapshots, schedule, announcements)
	}

	cells, err := store.Cells(ctx)

	if err != nil {
		t.Fatal(err)
	}

	if len(cells) != len(teamsBefore)*len(tasksBefore) {
		t.Fatalf("team task cells = %d, want %d", len(cells), len(teamsBefore)*len(tasksBefore))
	}

	for _, cell := range cells {
		if cell.Status != -1 || cell.Stolen != 0 || cell.Lost != 0 || cell.Checks != 0 || cell.ChecksPassed != 0 ||
			cell.Score != float64(tasksBefore[0].DefaultScore) || cell.PublicMessage != "" || cell.PrivateMessage != "" || cell.Command != "" {
			t.Fatalf("team task was not reinitialized: %+v", cell)
		}
	}

	if err := store.ResetGameState(ctx); err != nil {
		t.Fatal(err)
	}

	life, err = store.Lifecycle(ctx)

	if err != nil {
		t.Fatal(err)
	}

	if life.Session.Generation != configBefore.Session.Generation+2 {
		t.Fatalf("second reset generation = %d, want %d", life.Session.Generation, configBefore.Session.Generation+2)
	}
}

func finishRollbackDispatchRun(
	t *testing.T,
	pool *pgxpool.Pool,
	repository *postgres.Repository,
	run *domain.DispatchRun,
	at time.Time,
) {
	t.Helper()
	ctx := t.Context()

	if _, err := pool.Exec(ctx, `
		UPDATE CheckerJobs
		SET sent_at = COALESCE(sent_at, $2), finished_at = $2, result = '{}'::JSONB
		WHERE run_id = $1 AND finished_at IS NULL`, run.ID, at); err != nil {
		t.Fatal(err)
	}

	if finished, err := repository.Finish(ctx, run.ID, at); err != nil || !finished {
		t.Fatalf("finish round %d run = %t, %v", run.Round, finished, err)
	}
}

func TestRoundRollbackRestoresCheckpointAndReplaysNextRound(t *testing.T) {
	pool, _ := testutil.Database(t)
	ctx := t.Context()
	game := postgres.NewGameStore(pool)

	if _, err := game.Initialize(ctx, gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	teams, tasks := gameEntityIDs(ctx, t, game)
	repository := postgres.New(pool)
	start := time.Now().Add(-2 * time.Minute).Truncate(time.Second)

	if err := game.ChangeState(ctx, "start_final", nil, start); err != nil {
		t.Fatal(err)
	}

	life, err := game.Lifecycle(ctx)

	if err != nil {
		t.Fatal(err)
	}

	generation := life.Session.Generation

	request := func(at time.Time) domain.ScheduleRequest {
		return domain.ScheduleRequest{
			ScheduleID:    "classic_rounds",
			At:            at,
			StartAt:       start,
			Interval:      time.Minute,
			AdvancesRound: true,
			Workflow:      domain.JobActionClassic,
		}
	}

	firstRun, err := repository.Prepare(ctx, request(start))

	if err != nil || firstRun == nil || firstRun.Round != 1 {
		t.Fatalf("prepare round one = %+v, %v", firstRun, err)
	}

	firstFlag, err := repository.Create(ctx, domain.Flag{
		Value:  "round-one-flag",
		TeamID: teams[1],
		TaskID: tasks[0],
		Round:  1,
	}, nil)

	if err != nil {
		t.Fatal(err)
	}

	lateFirstRoundFlag, err := repository.Create(ctx, domain.Flag{
		Value:  "late-round-one-flag",
		TeamID: teams[1],
		TaskID: tasks[0],
		Round:  1,
	}, nil)

	if err != nil {
		t.Fatal(err)
	}

	results, err := repository.SubmitBatch(ctx, domain.FlagSubmission{
		TeamID:     teams[0],
		Values:     []string{firstFlag.Value},
		Generation: generation,
		ReceivedAt: start.Add(30 * time.Second),
	})

	if err != nil || len(results) != 1 || results[0].Err != nil {
		t.Fatalf("capture in round one = %+v, %v", results, err)
	}

	firstDelta := results[0].Attack.AttackerDelta

	if _, err := pool.Exec(ctx, `
		UPDATE TeamTasks SET status = 103, checks = 4, checks_passed = 2,
		    public_message = 'round one', private_message = 'round one detail',
		    command = 'round one command'
		WHERE team_id = $1 AND task_id = $2`, teams[0], tasks[0]); err != nil {
		t.Fatal(err)
	}

	var expectedCells string

	if err := pool.QueryRow(ctx, `
		SELECT COALESCE(jsonb_agg(to_jsonb(cell) ORDER BY cell.team_id, cell.task_id), '[]'::JSONB)::TEXT
		FROM TeamTasks AS cell`).Scan(&expectedCells); err != nil {
		t.Fatal(err)
	}

	finishRollbackDispatchRun(t, pool, repository, firstRun, start.Add(55*time.Second))
	secondRun, err := repository.Prepare(ctx, request(start.Add(time.Minute)))

	if err != nil || secondRun == nil || secondRun.Round != 2 {
		t.Fatalf("prepare round two = %+v, %v", secondRun, err)
	}

	secondFlag, err := repository.Create(ctx, domain.Flag{
		Value:  "round-two-flag",
		TeamID: teams[1],
		TaskID: tasks[0],
		Round:  2,
	}, nil)

	if err != nil {
		t.Fatal(err)
	}

	results, err = repository.SubmitBatch(ctx, domain.FlagSubmission{
		TeamID:     teams[0],
		Values:     []string{secondFlag.Value},
		Generation: generation,
		ReceivedAt: start.Add(75 * time.Second),
	})

	if err != nil || len(results) != 1 || results[0].Err != nil {
		t.Fatalf("capture in round two = %+v, %v", results, err)
	}

	lateResults, err := repository.SubmitBatch(ctx, domain.FlagSubmission{
		TeamID:     teams[0],
		Values:     []string{lateFirstRoundFlag.Value},
		Generation: generation,
		ReceivedAt: start.Add(76 * time.Second),
	})

	if err != nil || len(lateResults) != 1 || lateResults[0].Err != nil {
		t.Fatalf("capture of prior-round flag during round two = %+v, %v", lateResults, err)
	}

	var lateAppliedRound int32

	if err := pool.QueryRow(ctx, `SELECT applied_round FROM StolenFlags WHERE flag_id = $1`, lateFirstRoundFlag.ID).
		Scan(&lateAppliedRound); err != nil || lateAppliedRound != 2 {
		t.Fatalf("prior-round flag applied round = %d, %v", lateAppliedRound, err)
	}

	thirdFlag, err := repository.Create(ctx, domain.Flag{
		Value:  "round-three-flag",
		TeamID: teams[1],
		TaskID: tasks[0],
		Round:  3,
	}, nil)

	if err != nil {
		t.Fatal(err)
	}

	if _, err := repository.CreateAnnouncement(ctx, "Rollback", "Keep this message.", "admin"); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO TeamTasksLog(team_id, task_id, round, status, public_message)
		VALUES ($1, $2, 2, 103, 'canceled history')`, teams[0], tasks[0]); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, `
		INSERT INTO CheckerActionLogs(team_id, task_id, round, action, stage, started_at, finished_at,
		    duration_ms, status)
		VALUES ($1, $2, 2, 'check', 'classic', $3, $3, 10, 101)`,
		teams[0], tasks[0], start.Add(70*time.Second)); err != nil {
		t.Fatal(err)
	}

	finishRollbackDispatchRun(t, pool, repository, secondRun, start.Add(115*time.Second))
	thirdRun, err := repository.Prepare(ctx, request(start.Add(2*time.Minute)))

	if err != nil || thirdRun == nil || thirdRun.Round != 3 {
		t.Fatalf("prepare round three = %+v, %v", thirdRun, err)
	}

	pausedAt := start.Add(121 * time.Second)

	if err := game.ChangeState(ctx, "pause", &generation, pausedAt); err != nil {
		t.Fatal(err)
	}

	preview, err := game.RoundRollbackPreview(ctx)

	if err != nil || preview.Generation != generation || preview.CurrentRound != 3 ||
		len(preview.AvailableRounds) != 2 || preview.AvailableRounds[0] != 2 || preview.AvailableRounds[1] != 1 {
		t.Fatalf("round rollback preview = %+v, %v", preview, err)
	}

	if _, err := game.RollbackRound(ctx, domain.RoundRollbackRequest{
		Generation:   generation - 1,
		CurrentRound: 3,
		Round:        1,
	}); !errors.Is(err, domain.ErrRoundRollbackConflict) {
		t.Fatalf("stale rollback request error = %v, want conflict", err)
	}

	rollback := domain.RoundRollbackRequest{
		Generation:   generation,
		CurrentRound: 3,
		Round:        1,
	}

	if _, err := game.RollbackRound(ctx, rollback); !errors.Is(err, domain.ErrRoundRollbackConflict) {
		t.Fatalf("rollback with unfinished round jobs error = %v, want conflict", err)
	}

	finishRollbackDispatchRun(t, pool, repository, thirdRun, start.Add(122*time.Second))
	checkID := uuid.NewV7()

	if _, err := pool.Exec(ctx, `
		INSERT INTO CheckerJobs(id, run_id, round, payload, action, team_id, task_id,
		    sent_at, claim_token, claim_deadline_at)
		VALUES ($1, $2, 3, $3::JSONB, 'check_only', $4, $5,
		    clock_timestamp(), 'active-lease', clock_timestamp() + interval '1 minute')`,
		checkID, thirdRun.ID, `{"generation":1,"workflow":"check_only"}`, teams[0], tasks[0]); err != nil {
		t.Fatal(err)
	}

	if _, err := game.RollbackRound(ctx, rollback); !errors.Is(err, domain.ErrRoundRollbackConflict) {
		t.Fatalf("rollback with a live extra-check lease error = %v, want conflict", err)
	}

	if _, err := pool.Exec(ctx, `UPDATE CheckerJobs SET claim_token = NULL, claim_deadline_at = NULL WHERE id = $1`, checkID); err != nil {
		t.Fatal(err)
	}

	status, err := game.RollbackRound(ctx, rollback)

	if err != nil {
		t.Fatal(err)
	}

	if status.Round != 1 || status.Generation != generation+1 || status.Phase != "paused" {
		t.Fatalf("rollback runtime status = %+v", status)
	}

	life, err = game.Lifecycle(ctx)

	if err != nil {
		t.Fatal(err)
	}

	if !life.Config.GameRunning || life.Config.RealRound != 1 || life.Session.ResetPending ||
		life.Session.PausedAt == nil || life.Session.Generation != generation+1 {
		t.Fatalf("rollback changed active lifecycle unexpectedly: %+v", life)
	}

	var restoredCells string

	if err := pool.QueryRow(ctx, `
		SELECT COALESCE(jsonb_agg(to_jsonb(cell) ORDER BY cell.team_id, cell.task_id), '[]'::JSONB)::TEXT
		FROM TeamTasks AS cell`).Scan(&restoredCells); err != nil {
		t.Fatal(err)
	}

	if restoredCells != expectedCells {
		t.Fatalf("restored team tasks differ from round one checkpoint:\n got %s\nwant %s", restoredCells, expectedCells)
	}

	var futureFlags, futureCaptures, futureJobs, futureRuns, futureTaskLogs, futureCheckerLogs, futureSnapshots, announcements int

	if err := pool.QueryRow(ctx, `
		SELECT (SELECT count(*) FROM Flags WHERE round > 1),
		       (SELECT count(*) FROM StolenFlags WHERE applied_round > 1),
		       (SELECT count(*) FROM CheckerJobs WHERE round > 1),
		       (SELECT count(*) FROM DispatchRuns WHERE round > 1),
		       (SELECT count(*) FROM TeamTasksLog WHERE round > 1),
		       (SELECT count(*) FROM CheckerActionLogs WHERE round > 1),
		       (SELECT count(*) FROM GameRoundSnapshots WHERE round > 1),
		       (SELECT count(*) FROM PublicAnnouncements)`).Scan(
		&futureFlags, &futureCaptures, &futureJobs, &futureRuns, &futureTaskLogs, &futureCheckerLogs, &futureSnapshots, &announcements,
	); err != nil {
		t.Fatal(err)
	}

	if futureFlags != 0 || futureCaptures != 0 || futureJobs != 0 || futureRuns != 0 ||
		futureTaskLogs != 0 || futureCheckerLogs != 0 || futureSnapshots != 0 || announcements != 1 {
		t.Fatalf("rollback cleanup: flags=%d captures=%d jobs=%d runs=%d task_logs=%d checker_logs=%d snapshots=%d announcements=%d",
			futureFlags, futureCaptures, futureJobs, futureRuns, futureTaskLogs, futureCheckerLogs, futureSnapshots, announcements)
	}

	public, err := game.PublicHistory(ctx, teams[0], &tasks[0], nil)

	if err != nil || len(public) != 1 || public[0].Round != 1 ||
		public[0].RoundFlagsCaptured == nil || *public[0].RoundFlagsCaptured != 1 ||
		public[0].RoundFPGained == nil || *public[0].RoundFPGained != firstDelta {
		t.Fatalf("rewound round one public history = %+v, %v", public, err)
	}

	resumeAt := pausedAt.Add(time.Second)

	if err := game.ChangeState(ctx, "resume", new(generation+1), resumeAt); err != nil {
		t.Fatal(err)
	}

	if _, err := repository.SubmitBatch(ctx, domain.FlagSubmission{
		TeamID:     teams[0],
		Values:     []string{lateFirstRoundFlag.Value},
		Generation: generation + 1,
		ReceivedAt: resumeAt,
	}); !errors.Is(err, domain.ErrGameUnavailable) {
		t.Fatalf("submission before the next dispatch = %v, want unavailable", err)
	}

	replayedAt := resumeAt.Add(time.Second)
	replayedRun, err := repository.Prepare(ctx, request(replayedAt))

	if err != nil || replayedRun == nil || replayedRun.Round != 2 || replayedRun.Generation != generation+1 {
		t.Fatalf("replay first round after rollback = %+v, %v", replayedRun, err)
	}

	var replayGeneration int64

	if err := pool.QueryRow(ctx, `SELECT (payload->>'generation')::BIGINT FROM CheckerJobs WHERE run_id = $1 LIMIT 1`, replayedRun.ID).
		Scan(&replayGeneration); err != nil {
		t.Fatal(err)
	}

	if replayGeneration != generation+1 {
		t.Fatalf("replay job generation = %d, want %d", replayGeneration, generation+1)
	}

	if _, err := repository.Create(ctx, domain.Flag{
		Value:  "fresh-round-two-flag",
		TeamID: teams[1],
		TaskID: tasks[0],
		Round:  2,
	}, nil); err != nil {
		t.Fatal(err)
	}

	if _, err := repository.SubmitBatch(ctx, domain.FlagSubmission{
		TeamID:     teams[0],
		Values:     []string{firstFlag.Value},
		Generation: generation,
		ReceivedAt: replayedAt,
	}); !errors.Is(err, domain.ErrGameUnavailable) {
		t.Fatalf("old-generation submission error = %v, want unavailable", err)
	}

	var oldFlagExists bool

	if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM Flags WHERE id = $1)`, secondFlag.ID).Scan(&oldFlagExists); err != nil {
		t.Fatal(err)
	}

	if oldFlagExists {
		t.Fatalf("future flag %s survived rollback", secondFlag.Value)
	}

	if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM Flags WHERE id = $1)`, thirdFlag.ID).Scan(&oldFlagExists); err != nil {
		t.Fatal(err)
	}

	if oldFlagExists {
		t.Fatalf("round three flag %s survived rollback", thirdFlag.Value)
	}
}
