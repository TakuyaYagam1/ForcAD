package postgres_test

import (
	"errors"
	"reflect"
	"testing"
	"uuid"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestLiveScoreboardProjectionFiltersParticipantsAndReducesReads(t *testing.T) {
	f := newSubmissionFixture(t)

	if _, err := f.pool.Exec(t.Context(), `UPDATE Teams SET active=FALSE`); err != nil {
		t.Fatal(err)
	}

	if _, err := f.pool.Exec(t.Context(), `UPDATE Tasks SET active=FALSE`); err != nil {
		t.Fatal(err)
	}

	playerOne := uuid.MustParse("00000000-0000-7000-8000-000000000010")
	playerTwo := uuid.MustParse("00000000-0000-7000-8000-000000000011")
	npc := uuid.MustParse("00000000-0000-7000-8000-000000000012")
	inactivePlayer := uuid.MustParse("00000000-0000-7000-8000-000000000013")
	activeTask := uuid.MustParse("00000000-0000-7000-8000-000000000020")
	inactiveTask := uuid.MustParse("00000000-0000-7000-8000-000000000021")

	if _, err := f.pool.Exec(t.Context(), `
		INSERT INTO Teams (id, name, ip, token, active, kind)
		VALUES
			($1, 'one', '192.0.2.10', '0000000000000010', TRUE, 'player'),
			($2, 'two', '192.0.2.11', '0000000000000011', TRUE, 'player'),
			($3, 'npc', '192.0.2.12', '0000000000000012', TRUE, 'npc'),
			($4, 'inactive', '192.0.2.13', '0000000000000013', FALSE, 'player')`,
		playerOne, playerTwo, npc, inactivePlayer,
	); err != nil {
		t.Fatal(err)
	}

	if _, err := f.pool.Exec(t.Context(), `
		INSERT INTO Tasks (id, name, active)
		VALUES ($1, 'active', TRUE), ($2, 'inactive', FALSE)`,
		activeTask, inactiveTask,
	); err != nil {
		t.Fatal(err)
	}

	if _, err := f.pool.Exec(t.Context(), `
		INSERT INTO TeamTasks
			(team_id, task_id, status, score, checks, checks_passed, stolen, lost,
			 public_message, private_message, command)
		VALUES
			($1, $2, 101, 12.5, 4, 3, 6, 7, 'public one', 'private one', 'command one'),
			($3, $2, 102, 22.5, 5, 4, 8, 9, 'public two', 'private two', 'command two'),
			($4, $2, 103, 32.5, 6, 5, 10, 11, 'npc public', 'npc private', 'npc command'),
			($5, $2, 104, 42.5, 7, 6, 12, 13, 'inactive public', 'inactive private', 'inactive command'),
			($1, $6, 105, 52.5, 8, 7, 14, 15, 'task public', 'task private', 'task command')`,
		playerOne, activeTask, playerTwo, npc, inactivePlayer, inactiveTask,
	); err != nil {
		t.Fatal(err)
	}

	if _, err := f.pool.Exec(t.Context(), `UPDATE GameConfig SET game_running=TRUE, real_round=3 WHERE id=1`); err != nil {
		t.Fatal(err)
	}

	if _, err := f.pool.Exec(t.Context(), `
		UPDATE GameSession
		SET reset_pending=FALSE, generation=7,
		    paused_at=clock_timestamp(), practice_start=clock_timestamp()
		WHERE id=1`); err != nil {
		t.Fatal(err)
	}

	trace := &lifecycleTrace{}
	settings := f.pool.Config()
	settings.ConnConfig.Tracer = trace
	pool, err := pgxpool.NewWithConfig(t.Context(), settings)

	if err != nil {
		t.Fatal(err)
	}

	defer pool.Close()

	game := postgres.NewGameStore(pool)

	if _, err := game.Board(t.Context()); err != nil {
		t.Fatal(err)
	}

	boardReads := trace.queries.Swap(0)

	if boardReads <= 1 {
		t.Fatalf("full board read used %d SQL commands, want more than one", boardReads)
	}

	got, err := game.LiveScoreboard(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	liveReads := trace.queries.Load()

	if liveReads != 1 || liveReads >= boardReads {
		t.Fatalf("live projection used %d SQL commands versus %d for Board, want one fewer read", liveReads, boardReads)
	}

	want := domain.LiveScoreboardData{
		GameRunning: true,
		Round:       3,
		Generation:  7,
		TeamTasks: []domain.LiveScoreboardCell{
			{
				TeamID:       playerOne,
				TaskID:       activeTask,
				Score:        12.5,
				Checks:       4,
				ChecksPassed: 3,
				Stolen:       6,
				Lost:         7,
				Status:       101,
			},
			{
				TeamID:       playerTwo,
				TaskID:       activeTask,
				Score:        22.5,
				Checks:       5,
				ChecksPassed: 4,
				Stolen:       8,
				Lost:         9,
				Status:       102,
			},
		},
	}

	if !reflect.DeepEqual(got, want) {
		t.Fatalf("live scoreboard projection = %+v, want %+v", got, want)
	}

	if _, err := f.pool.Exec(t.Context(), `UPDATE GameSession SET public_board_frozen=TRUE WHERE id=1`); err != nil {
		t.Fatal(err)
	}

	frozen, err := game.LiveScoreboard(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if len(frozen.TeamTasks) != len(want.TeamTasks) {
		t.Fatalf("live scoreboard during public freeze returned %d cells, want %d", len(frozen.TeamTasks), len(want.TeamTasks))
	}

	if _, err := f.pool.Exec(t.Context(), `UPDATE GameSession SET public_board_frozen=FALSE WHERE id=1`); err != nil {
		t.Fatal(err)
	}

	t.Logf("Board SQL commands: %d; live projection SQL commands: %d", boardReads, liveReads)

	if _, err := f.pool.Exec(t.Context(), `UPDATE GameConfig SET game_running=FALSE, real_round=0 WHERE id=1`); err != nil {
		t.Fatal(err)
	}

	trace.queries.Store(0)
	idle, err := game.LiveScoreboard(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if idle.GameRunning || idle.Round != 0 || idle.ResetPending || idle.TeamTasks == nil || len(idle.TeamTasks) != 0 {
		t.Fatalf("idle live projection = %+v, want initialized lifecycle without cells", idle)
	}

	if got := trace.queries.Load(); got != 1 {
		t.Fatalf("idle live projection used %d SQL commands, want one", got)
	}

	if _, err := f.pool.Exec(t.Context(), `UPDATE GameConfig SET game_running=TRUE, real_round=3 WHERE id=1`); err != nil {
		t.Fatal(err)
	}

	if _, err := f.pool.Exec(t.Context(), `UPDATE GameSession SET reset_pending=TRUE WHERE id=1`); err != nil {
		t.Fatal(err)
	}

	trace.queries.Store(0)
	reset, err := game.LiveScoreboard(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if !reset.GameRunning || reset.Round != 3 || !reset.ResetPending || reset.TeamTasks == nil || len(reset.TeamTasks) != 0 {
		t.Fatalf("reset-pending live projection = %+v, want initialized lifecycle without cells", reset)
	}

	if got := trace.queries.Load(); got != 1 {
		t.Fatalf("reset-pending live projection used %d SQL commands, want one", got)
	}

	if _, err := f.pool.Exec(t.Context(), `UPDATE GameSession SET reset_pending=FALSE WHERE id=1`); err != nil {
		t.Fatal(err)
	}

	if _, err := f.pool.Exec(t.Context(), `UPDATE Teams SET active=FALSE`); err != nil {
		t.Fatal(err)
	}

	if _, err := f.pool.Exec(t.Context(), `UPDATE Tasks SET active=FALSE`); err != nil {
		t.Fatal(err)
	}

	trace.queries.Store(0)
	empty, err := game.LiveScoreboard(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if empty.TeamTasks == nil || len(empty.TeamTasks) != 0 {
		t.Fatalf("empty live inventory = %#v, want a non-nil empty slice", empty.TeamTasks)
	}

	if got := trace.queries.Load(); got != 1 {
		t.Fatalf("empty live projection used %d SQL commands, want one", got)
	}

	if _, err := f.pool.Exec(t.Context(), `DELETE FROM GameConfig WHERE id=1`); err != nil {
		t.Fatal(err)
	}

	trace.queries.Store(0)
	_, err = game.LiveScoreboard(t.Context())

	if !errors.Is(err, pgx.ErrNoRows) {
		t.Fatalf("uninitialized live projection error = %v, want pgx.ErrNoRows", err)
	}

	if got := trace.queries.Load(); got != 1 {
		t.Fatalf("uninitialized live projection used %d SQL commands, want one", got)
	}
}
