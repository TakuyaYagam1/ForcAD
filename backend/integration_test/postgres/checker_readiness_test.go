package postgres_test

import (
	"encoding/json"
	"testing"
	"time"
	"uuid"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/TakuyaYagam1/ForcAD/integration_test/testutil"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

type checkerReadinessFixture struct {
	pool          *pgxpool.Pool
	store         *postgres.GameStore
	team          domain.Team
	task          domain.Task
	practiceStart time.Time
	generation    int64
}

func newBlitzReadinessFixture(t *testing.T) checkerReadinessFixture {
	t.Helper()
	pool, _ := testutil.Database(t)
	ctx := t.Context()
	document := gameDocument(t)
	document.Game.Mode = "blitz"
	document.Teams[0].Kind = domain.TeamKindNPC
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(ctx, document); err != nil {
		t.Fatal(err)
	}

	teams, err := store.Teams(ctx, true)

	if err != nil {
		t.Fatal(err)
	}

	tasks, err := store.Tasks(ctx, true)

	if err != nil {
		t.Fatal(err)
	}

	var npc domain.Team

	for _, team := range teams {
		if team.Kind == domain.TeamKindNPC {
			npc = team
			break
		}
	}

	if npc.ID == uuid.Nil() || len(tasks) == 0 {
		t.Fatalf("test fixture has no active NPC or task: teams=%+v tasks=%+v", teams, tasks)
	}

	practiceStart := time.Now().UTC().Truncate(time.Second).Add(-time.Hour)

	const generation int64 = 7

	if _, err := pool.Exec(ctx, "UPDATE GameConfig SET real_round = 2 WHERE id = 1"); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx,
		"UPDATE GameSession SET practice_start = $1, generation = $2, reset_pending = FALSE WHERE id = 1",
		practiceStart, generation,
	); err != nil {
		t.Fatal(err)
	}

	return checkerReadinessFixture{
		pool:          pool,
		store:         store,
		team:          npc,
		task:          tasks[0],
		practiceStart: practiceStart,
		generation:    generation,
	}
}

func (f checkerReadinessFixture) insertPracticeSnapshot(
	t *testing.T,
	round int32,
	roundStart, createdAt time.Time,
) {
	t.Helper()

	if _, err := f.pool.Exec(t.Context(), `
INSERT INTO GameRoundSnapshots (round, round_start, snapshot, created_at)
VALUES ($1, $2, '{}'::JSONB, $3)`,
		round,
		float64(roundStart.UnixNano())/float64(time.Second),
		createdAt,
	); err != nil {
		t.Fatal(err)
	}
}

func (f checkerReadinessFixture) insertBlitzActions(
	t *testing.T,
	round int32,
	isRound bool,
	scheduleID string,
	action domain.JobAction,
	startedAt time.Time,
	actions ...string,
) {
	t.Helper()
	ctx := t.Context()

	var runID uuid.UUID

	roundStart := float64(startedAt.UnixNano()) / float64(time.Second)

	if err := f.pool.QueryRow(ctx, `
INSERT INTO DispatchRuns (schedule_id, round, is_round, round_start, completed)
VALUES ($1, $2, $3, $4, TRUE)
RETURNING id`, scheduleID, round, isRound, roundStart).Scan(&runID); err != nil {
		t.Fatal(err)
	}

	payload, err := json.Marshal(domain.JobPayload{
		Team:       f.team,
		Task:       f.task,
		Workflow:   string(action),
		Generation: f.generation,
	})

	if err != nil {
		t.Fatal(err)
	}

	sentAt := startedAt.Add(time.Second)
	finishedAt := sentAt.Add(time.Duration(len(actions)+2) * time.Second)

	if _, err := f.pool.Exec(ctx, `
INSERT INTO CheckerJobs (run_id, round, payload, action, team_id, task_id, sent_at, finished_at)
VALUES ($1, $2, $3::JSONB, $4, $5, $6, $7, $8)`,
		runID, round, string(payload), string(action), f.team.ID, f.task.ID, sentAt, finishedAt,
	); err != nil {
		t.Fatal(err)
	}

	for index, actionName := range actions {
		logStarted := sentAt.Add(time.Duration(index+1) * time.Second)
		logFinished := logStarted.Add(time.Second)

		if _, err := f.pool.Exec(ctx, `
INSERT INTO CheckerActionLogs (
    team_id, task_id, round, action, stage, started_at, finished_at,
    duration_ms, status, timed_out
)
VALUES ($1, $2, $3, $4, $5, $6, $7, 1, 101, FALSE)`,
			f.team.ID, f.task.ID, round, actionName, string(action), logStarted, logFinished,
		); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCheckerReadinessIncludesCompletedBlitzCheckGetsDispatch(t *testing.T) {
	fixture := newBlitzReadinessFixture(t)
	fixture.insertPracticeSnapshot(t, 1, fixture.practiceStart.Add(5*time.Minute), fixture.practiceStart.Add(6*time.Minute))
	fixture.insertPracticeSnapshot(t, 2, fixture.practiceStart.Add(9*time.Minute), fixture.practiceStart.Add(9*time.Minute+30*time.Second))
	fixture.insertBlitzActions(
		t, 1, true, "blitz_rounds", domain.JobActionPutsOnly,
		fixture.practiceStart.Add(5*time.Minute), "put",
	)
	fixture.insertBlitzActions(
		t, 2, false, "blitz_check_gets_task_"+fixture.task.ID.String(), domain.JobActionCheckGets,
		fixture.practiceStart.Add(10*time.Minute), "check", "get",
	)

	evidence, err := fixture.store.ReadCheckerReadiness(t.Context(), fixture.team.Name, fixture.task.Name)

	if err != nil {
		t.Fatal(err)
	}

	if evidence.Mode != "blitz" || evidence.Team.Kind != domain.TeamKindNPC || len(evidence.Rounds) != 2 {
		t.Fatalf("unexpected practice selection: %+v", evidence)
	}

	for action, want := range map[string]int64{
		"check": 1,
		"put":   1,
		"get":   1,
	} {
		if got := evidence.ActionCounts[action].Successful; got != want {
			t.Errorf("successful %s evidence = %d, want %d", action, got, want)
		}
	}
}

func TestCheckerReadinessRejectsPriorGenerationEvidence(t *testing.T) {
	fixture := newBlitzReadinessFixture(t)
	fixture.insertPracticeSnapshot(t, 1, fixture.practiceStart.Add(5*time.Minute), fixture.practiceStart.Add(6*time.Minute))
	fixture.insertPracticeSnapshot(t, 2, fixture.practiceStart.Add(9*time.Minute), fixture.practiceStart.Add(9*time.Minute+30*time.Second))
	fixture.insertBlitzActions(
		t, 1, true, "blitz_rounds", domain.JobActionPutsOnly,
		fixture.practiceStart.Add(5*time.Minute), "put",
	)
	fixture.insertBlitzActions(
		t, 2, false, "blitz_check_gets_task_"+fixture.task.ID.String(), domain.JobActionCheckGets,
		fixture.practiceStart.Add(10*time.Minute), "check", "get",
	)

	if _, err := fixture.pool.Exec(t.Context(), "UPDATE GameSession SET generation = $1 WHERE id = 1", fixture.generation+1); err != nil {
		t.Fatal(err)
	}

	evidence, err := fixture.store.ReadCheckerReadiness(t.Context(), fixture.team.Name, fixture.task.Name)

	if err != nil {
		t.Fatal(err)
	}

	if len(evidence.ActionCounts) != 0 || len(evidence.Rounds) != 0 {
		t.Fatalf("stale generation evidence was accepted: %+v", evidence)
	}
}

func TestCheckerReadinessExcludesUnpublishedPracticeRound(t *testing.T) {
	fixture := newBlitzReadinessFixture(t)
	fixture.insertPracticeSnapshot(t, 1, fixture.practiceStart.Add(5*time.Minute), fixture.practiceStart.Add(6*time.Minute))
	fixture.insertBlitzActions(
		t, 1, true, "blitz_rounds", domain.JobActionPutsOnly,
		fixture.practiceStart.Add(5*time.Minute), "put",
	)
	fixture.insertBlitzActions(
		t, 2, false, "blitz_check_gets_task_"+fixture.task.ID.String(), domain.JobActionCheckGets,
		fixture.practiceStart.Add(10*time.Minute), "check", "get",
	)

	evidence, err := fixture.store.ReadCheckerReadiness(t.Context(), fixture.team.Name, fixture.task.Name)

	if err != nil {
		t.Fatal(err)
	}

	if got := evidence.ActionCounts["put"].Successful; got != 1 {
		t.Fatalf("published PUT evidence = %d, want 1", got)
	}

	if _, found := evidence.ActionCounts["check"]; found {
		t.Fatal("CHECK from unpublished round counted as readiness evidence")
	}

	if _, found := evidence.ActionCounts["get"]; found {
		t.Fatal("GET from unpublished round counted as readiness evidence")
	}

	if len(evidence.Rounds) != 1 || evidence.Rounds[0] != 1 {
		t.Fatalf("evidence rounds = %v, want [1]", evidence.Rounds)
	}
}
