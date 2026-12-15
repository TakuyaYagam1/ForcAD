package postgres_test

import (
	"errors"
	"testing"
	"time"

	"github.com/TakuyaYagam1/ForcAD/integration_test/testutil"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestFlagRevocationSurvivesRoundRollbackAfterReactivation(t *testing.T) {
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

	const value = "revoked-before-round-rollback"

	if _, err := repository.Create(ctx, domain.Flag{
		Value:  value,
		TeamID: teams[1],
		TaskID: tasks[0],
		Round:  1,
	}, nil); err != nil {
		t.Fatal(err)
	}

	if _, err := repository.FindLiveByValue(ctx, value, 1); err != nil {
		t.Fatalf("round-one flag was not initially live: %v", err)
	}

	finishRollbackDispatchRun(t, pool, repository, firstRun, start.Add(55*time.Second))
	secondRun, err := repository.Prepare(ctx, request(start.Add(time.Minute)))

	if err != nil || secondRun == nil || secondRun.Round != 2 {
		t.Fatalf("prepare round two = %+v, %v", secondRun, err)
	}

	if _, err := game.DeactivateTeams(ctx, teams[1:2]); err != nil {
		t.Fatal(err)
	}

	if _, err := game.ActivateTeams(ctx, teams[1:2]); err != nil {
		t.Fatal(err)
	}

	if _, err := repository.FindLiveByValue(ctx, value, 1); !errors.Is(err, domain.ErrFlagNotFound) {
		t.Fatalf("reactivation revived the old flag: %v", err)
	}

	finishRollbackDispatchRun(t, pool, repository, secondRun, start.Add(115*time.Second))
	pausedAt := start.Add(121 * time.Second)

	if err := game.ChangeState(ctx, "pause", &generation, pausedAt); err != nil {
		t.Fatal(err)
	}

	rollback, err := game.RollbackRound(ctx, domain.RoundRollbackRequest{
		Generation:   generation,
		CurrentRound: 2,
		Round:        1,
	})

	if err != nil {
		t.Fatal(err)
	}

	if rollback.Round != 1 || rollback.Generation != generation+1 || rollback.Phase != "paused" {
		t.Fatalf("rollback status = %+v", rollback)
	}

	var storedRound int32

	if err := pool.QueryRow(ctx, `SELECT round FROM Flags WHERE flag = $1`, value).Scan(&storedRound); err != nil || storedRound != 1 {
		t.Fatalf("revoked flag storage after rollback: round=%d, %v", storedRound, err)
	}

	resumeAt := pausedAt.Add(time.Second)
	nextGeneration := rollback.Generation

	if err := game.ChangeState(ctx, "resume", &nextGeneration, resumeAt); err != nil {
		t.Fatal(err)
	}

	replayedAt := resumeAt.Add(time.Second)
	replayedRun, err := repository.Prepare(ctx, request(replayedAt))

	if err != nil || replayedRun == nil || replayedRun.Round != 2 || replayedRun.Generation != nextGeneration {
		t.Fatalf("replay round after rollback = %+v, %v", replayedRun, err)
	}

	// The round-one flag is still within gameDocument's three-round lifetime.
	if _, err := repository.FindLiveByValue(ctx, value, replayedRun.Round); !errors.Is(err, domain.ErrFlagNotFound) {
		t.Fatalf("rollback revived a still-live-by-age revoked flag: %v", err)
	}

	const freshValue = "fresh-after-rollback-replay"

	receivedAt := publishAndCompleteClaimedFlag(t, repository, replayedRun, domain.Flag{
		Value:  freshValue,
		TeamID: teams[1],
		TaskID: tasks[0],
	})
	results, err := repository.SubmitBatch(ctx, domain.FlagSubmission{
		TeamID:     teams[0],
		Values:     []string{value, freshValue},
		Generation: nextGeneration,
		ReceivedAt: receivedAt,
	})

	if err != nil || len(results) != 2 {
		t.Fatalf("submit after rollback: %+v, %v", results, err)
	}

	if !errors.Is(results[0].Err, domain.ErrFlagNotFound) {
		t.Fatalf("rollback revived the revoked flag: %+v", results[0])
	}

	if results[1].Err != nil || results[1].Attack.AttackerDelta <= 0 || results[1].Attack.VictimDelta >= 0 {
		t.Fatalf("fresh replay flag was not accepted for positive points: %+v", results[1])
	}
}
