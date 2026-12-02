package postgres_test

import (
	"testing"
	"time"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/integration_test/testutil"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestCheckerOverviewUsesCompletedCurrentSessionRounds(t *testing.T) {
	pool, _ := testutil.Database(t)
	ctx := t.Context()
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(ctx, gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	teams, tasks := gameEntityIDs(ctx, t, store)

	if len(teams) != 2 || len(tasks) == 0 {
		t.Fatalf("test fixture has %d teams and %d services", len(teams), len(tasks))
	}

	exec := func(query string, args ...any) {
		t.Helper()

		if _, err := pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}

	now := time.Now().UTC().Truncate(time.Second)
	sessionStart := now.Add(-time.Hour).Add(500 * time.Millisecond)
	roundOneStart := sessionStart.Truncate(time.Second)
	roundTwoStart := now.Add(-30 * time.Minute)
	roundThreeStart := now.Add(-10 * time.Minute)
	roundFourStart := now.Add(-5 * time.Minute)
	roundFiveStart := now.Add(-time.Minute)
	exec("UPDATE GameSession SET final_start = $1 WHERE id = 1", sessionStart)
	exec("UPDATE GameConfig SET real_round = 5 WHERE id = 1")

	insertRun := func(
		round int32,
		startedAt time.Time,
		completed, isRound bool,
	) uuid.UUID {
		t.Helper()

		var id uuid.UUID

		err := pool.QueryRow(ctx, `INSERT INTO DispatchRuns(
			schedule_id, round, is_round, round_start, completed
		) VALUES ($1, $2, $5, $3, $4) RETURNING id`,
			"checker_overview", round, float64(startedAt.Unix()), completed, isRound,
		).Scan(&id)

		if err != nil {
			t.Fatal(err)
		}

		return id
	}

	insertSnapshot := func(round int32, startedAt time.Time) {
		t.Helper()
		exec(`INSERT INTO GameRoundSnapshots(round, round_start, snapshot)
			VALUES ($1, $2, '{}'::JSONB)`, round, float64(startedAt.Unix()))
	}

	insertJob := func(
		runID, teamID uuid.UUID,
		round int32,
		action string,
		finished bool,
		status int32,
	) {
		t.Helper()
		exec(`INSERT INTO CheckerJobs(
			run_id, round, team_id, task_id, action, payload, result, finished_at
		) VALUES ($1, $2, $3, $4, $5, '{"task":{"puts":3,"gets":1}}'::JSONB,
			CASE WHEN $6 THEN jsonb_build_object('status', $7::integer) END,
			CASE WHEN $6 THEN now() END)`,
			runID, round, teamID, tasks[0], action, finished, status)
	}

	insertLog := func(
		teamID uuid.UUID,
		round int32,
		action string,
		status int32,
		timedOut bool,
		startedAt time.Time,
	) {
		t.Helper()
		exec(`INSERT INTO CheckerActionLogs(
			team_id, task_id, round, action, stage, started_at, finished_at, duration_ms, status, timed_out
		) VALUES ($1, $2, $3, $4, 'classic', $5, $5, 1, $6, $7)`,
			teamID, tasks[0], round, action, startedAt, status, timedOut)
	}

	roundOneRun := insertRun(1, roundOneStart, true, true)
	blitzChecksRun := insertRun(1, now.Add(-25*time.Minute), true, false)
	insertRun(2, roundTwoStart, true, true)
	roundThreeRun := insertRun(3, roundThreeStart, true, true)
	roundFourRun := insertRun(4, roundFourStart, true, true)
	openRoundRun := insertRun(5, roundFiveStart, false, true)
	insertSnapshot(1, roundOneStart)
	insertSnapshot(2, roundTwoStart)
	insertSnapshot(3, roundThreeStart)
	insertSnapshot(4, roundFourStart)

	insertJob(roundOneRun, teams[0], 1, "classic", true, 101)
	insertJob(blitzChecksRun, teams[1], 1, "check_gets", true, 101)
	insertJob(roundThreeRun, teams[0], 3, "classic", false, 0)
	insertJob(roundThreeRun, teams[0], 3, "classic", true, 110)
	insertJob(roundThreeRun, teams[1], 3, "classic", false, 0)
	insertJob(roundFourRun, teams[0], 4, "classic", true, 104)
	insertJob(roundFourRun, teams[1], 4, "classic", true, 104)
	insertJob(openRoundRun, teams[0], 5, "classic", false, 0)

	// Prior-session DOWN results must not turn a current cell into telemetry.
	insertLog(teams[1], 1, "put", 104, false, now.Add(-2*time.Hour))
	insertLog(teams[1], 2, "check", 104, false, now.Add(-2*time.Hour))
	insertLog(teams[0], 1, "check", 101, false, now.Add(-20*time.Minute))
	insertLog(teams[0], 1, "put", 101, false, now.Add(-20*time.Minute))
	insertLog(teams[0], 1, "put", 101, false, now.Add(-19*time.Minute))
	insertLog(teams[0], 1, "put", 101, false, now.Add(-18*time.Minute))
	insertLog(teams[0], 3, "check", 103, false, now.Add(-9*time.Minute))
	insertLog(teams[0], 3, "put", 102, false, now.Add(-8*time.Minute))
	insertLog(teams[0], 4, "check", 104, true, now.Add(-4*time.Minute))
	insertLog(teams[1], 4, "check", 104, false, now.Add(-3*time.Minute))
	insertLog(teams[0], 5, "check", 104, false, now.Add(-time.Minute))

	overview, err := store.CheckerOverview(ctx, tasks[0], 10)

	if err != nil {
		t.Fatal(err)
	}

	if overview.ServiceID != tasks[0] || overview.CurrentRound != 5 || len(overview.Rounds) != 4 ||
		overview.Rounds[0] != 4 || overview.Rounds[1] != 3 || overview.Rounds[2] != 2 ||
		overview.Rounds[3] != 1 || len(overview.Cells) != 8 {
		t.Fatalf("unexpected current completed-round window: %+v", overview)
	}

	cell := func(teamID uuid.UUID, round int32) domain.CheckerOverviewCell {
		t.Helper()

		for _, candidate := range overview.Cells {
			if candidate.TeamID == teamID && candidate.Round == round {
				return candidate
			}
		}

		t.Fatalf("missing cell for team %s round %d", teamID, round)
		return domain.CheckerOverviewCell{}
	}

	if got := cell(teams[0], 1); got.State != domain.CheckerOverviewUp || !got.SuccessfulPut {
		t.Errorf("successful first-round actions without a GET log = %+v, want UP with successful PUT", got)
	}

	if got := cell(teams[1], 1); got.State != domain.CheckerOverviewNoResult || got.SuccessfulPut {
		t.Errorf("blitz check_gets job without logs = %+v, want no_result", got)
	}

	if got := cell(teams[0], 2); got.State != domain.CheckerOverviewNoTelemetry {
		t.Errorf("cell without current-session jobs or logs = %+v, want no_telemetry", got)
	}

	if got := cell(teams[1], 2); got.State != domain.CheckerOverviewNoTelemetry {
		t.Errorf("prior-session DOWN telemetry = %+v, want no_telemetry", got)
	}

	if got := cell(teams[0], 3); got.State != domain.CheckerOverviewProblem {
		t.Errorf("known failures with pending work = %+v, want problem", got)
	}

	if got := cell(teams[1], 3); got.State != domain.CheckerOverviewPending {
		t.Errorf("unfinished checker job = %+v, want pending", got)
	}

	if got := cell(teams[0], 4); got.State != domain.CheckerOverviewTimedOut {
		t.Errorf("timed-out DOWN code = %+v, want timed_out rather than DOWN", got)
	}

	if got := cell(teams[1], 4); got.State != domain.CheckerOverviewDown {
		t.Errorf("non-timeout DOWN code = %+v, want DOWN", got)
	}

	if len(overview.RoundPutCoverage) != 4 {
		t.Fatalf("coverage rounds = %+v, want four", overview.RoundPutCoverage)
	}

	coverage := overview.RoundPutCoverage[3]

	if coverage.Round != 1 || !coverage.HasTelemetry || coverage.SuccessfulTeams != 1 || coverage.TotalTeams != 2 {
		t.Errorf("round-one PUT coverage = %+v, want 1/2 teams despite three successful PUT actions", coverage)
	}

	coverage = overview.RoundPutCoverage[2]

	if coverage.Round != 2 || coverage.HasTelemetry || coverage.SuccessfulTeams != 0 || coverage.TotalTeams != 2 {
		t.Errorf("round-two archive-only PUT coverage = %+v, want no telemetry rather than measured zero", coverage)
	}

	coverage = overview.RoundPutCoverage[1]

	if coverage.Round != 3 || !coverage.HasTelemetry || coverage.SuccessfulTeams != 0 || coverage.TotalTeams != 2 {
		t.Errorf("round-three PUT coverage = %+v, want measured zero of two teams", coverage)
	}

	// Published rounds and surviving action logs are still valid if an archive
	// has no dispatch record for an earlier round.
	exec("DELETE FROM DispatchRuns WHERE round = 1")
	overview, err = store.CheckerOverview(ctx, tasks[0], 10)

	if err != nil || len(overview.Rounds) != 4 {
		t.Fatalf("published round without dispatch records disappeared: rounds=%v, err=%v", overview.Rounds, err)
	}

	if got := cell(teams[0], 1); got.State != domain.CheckerOverviewUp || !got.SuccessfulPut {
		t.Errorf("surviving current-session action evidence was discarded: %+v", got)
	}

	if got := cell(teams[1], 1); got.State != domain.CheckerOverviewNoTelemetry {
		t.Errorf("archive-only cell reported execution: %+v", got)
	}

	exec("DELETE FROM GameRoundSnapshots WHERE round > 1")
	exec("UPDATE GameConfig SET real_round = 1 WHERE id = 1")
	afterRollback, err := store.CheckerOverview(ctx, tasks[0], 10)

	if err != nil {
		t.Fatal(err)
	}

	if len(afterRollback.Rounds) != 1 || afterRollback.Rounds[0] != 1 || len(afterRollback.Cells) != 2 {
		t.Fatalf("overview after rollback retained removed rounds: %+v", afterRollback)
	}
}
