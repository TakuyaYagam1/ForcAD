package postgres_test

import (
	"errors"
	"testing"
	"time"

	"github.com/TakuyaYagam1/ForcAD/integration_test/testutil"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func gameSettingsInput(life domain.Lifecycle) domain.GameSettingsUpdate {
	return domain.GameSettingsUpdate{
		SettingsVersion:  life.Config.SettingsVersion(),
		Generation:       life.Session.Generation,
		Rounds:           life.Config.Rounds,
		FlagLifetime:     life.Config.FlagLifetime,
		GameHardness:     life.Config.GameHardness,
		Inflation:        life.Config.Inflation,
		VolgaAttacksMode: life.Config.VolgaAttacksMode,
		RoundTime:        life.Config.RoundTime,
		ExtraChecks:      life.Config.ExtraChecks,
		Mode:             life.Config.Mode,
		Timezone:         life.Config.Timezone,
		StartTime:        life.Config.StartTime,
	}
}

func TestUpdateGameSettingsReturnsUpdatedLifecycle(t *testing.T) {
	pool, _ := testutil.Database(t)
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(t.Context(), gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	before, err := store.Lifecycle(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	input := gameSettingsInput(before)
	input.Rounds = new(int32(40))
	input.FlagLifetime = 5
	input.GameHardness = 12
	input.Inflation = false
	input.VolgaAttacksMode = true
	input.RoundTime = 90
	input.StartTime = input.StartTime.Add(time.Hour)

	after, err := store.UpdateGameSettings(t.Context(), input)

	if err != nil {
		t.Fatal(err)
	}

	if after.Config.Rounds == nil || *after.Config.Rounds != 40 || after.Config.FlagLifetime != 5 ||
		after.Config.GameHardness != 12 || after.Config.Inflation || !after.Config.VolgaAttacksMode ||
		after.Config.RoundTime != 90 || !after.Config.StartTime.Equal(input.StartTime) {
		t.Fatalf("updated lifecycle = %+v", after)
	}

	if runtime := after.Runtime(time.Now()); runtime.RoundTime != 90 || runtime.Generation != input.Generation {
		t.Fatalf("updated runtime = %+v", runtime)
	}
}

func TestUpdateGameSettingsRejectsStaleGenerationWithoutChanges(t *testing.T) {
	pool, _ := testutil.Database(t)
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(t.Context(), gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	before, err := store.Lifecycle(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	input := gameSettingsInput(before)
	input.Generation++
	input.FlagLifetime++

	_, err = store.UpdateGameSettings(t.Context(), input)

	var stateErr *domain.StateError

	if !errors.As(err, &stateErr) {
		t.Fatalf("UpdateGameSettings() error = %v, want StateError", err)
	}

	after, err := store.Lifecycle(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if after.Config.FlagLifetime != before.Config.FlagLifetime || after.Session.Generation != before.Session.Generation {
		t.Fatalf("stale update changed lifecycle: before=%+v after=%+v", before, after)
	}
}

func TestUpdateGameSettingsConcurrentSameVersionOnlyOneWins(t *testing.T) {
	pool, _ := testutil.Database(t)
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(t.Context(), gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	before, err := store.Lifecycle(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if before.Config.RoundTime == 90 || (before.Config.Rounds != nil && *before.Config.Rounds == 360) {
		t.Fatalf("fixture already has a requested test value: %+v", before.Config)
	}

	roundsInput := gameSettingsInput(before)
	rounds := int32(360)
	roundsInput.Rounds = &rounds

	durationInput := gameSettingsInput(before)
	durationInput.RoundTime = 90

	if roundsInput.Generation != durationInput.Generation ||
		roundsInput.SettingsVersion != durationInput.SettingsVersion {
		t.Fatal("concurrent drafts must share generation and settings version")
	}

	type updateResult struct {
		input domain.GameSettingsUpdate
		err   error
	}

	ctx := t.Context()
	start := make(chan struct{})
	results := make(chan updateResult, 2)

	for _, input := range []domain.GameSettingsUpdate{roundsInput, durationInput} {
		go func(input domain.GameSettingsUpdate) {
			<-start
			_, err := store.UpdateGameSettings(ctx, input)
			results <- updateResult{
				input: input,
				err:   err,
			}
		}(input)
	}

	close(start)

	var winner domain.GameSettingsUpdate

	successes := 0
	conflicts := 0

	for range 2 {
		result := <-results

		if result.err == nil {
			successes++
			winner = result.input
			continue
		}

		var stateErr *domain.StateError

		if !errors.As(result.err, &stateErr) || stateErr.Message != "Game settings have changed" {
			t.Fatalf("UpdateGameSettings() error = %v, want stale-settings StateError", result.err)
		}

		conflicts++
	}

	if successes != 1 || conflicts != 1 {
		t.Fatalf("concurrent updates: successes=%d conflicts=%d, want one each", successes, conflicts)
	}

	after, err := store.Lifecycle(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if after.Session.Generation != before.Session.Generation {
		t.Fatalf("same-generation settings edit changed generation: before=%d after=%d",
			before.Session.Generation, after.Session.Generation)
	}

	if winner.RoundTime == before.Config.RoundTime {
		if after.Config.Rounds == nil || *after.Config.Rounds != 360 ||
			after.Config.RoundTime != before.Config.RoundTime {
			t.Fatalf("persisted settings are not the winning rounds edit: %+v", after.Config)
		}
	} else if after.Config.RoundTime != 90 || !sameGameSettingsRounds(after.Config.Rounds, before.Config.Rounds) {
		t.Fatalf("persisted settings are not the winning duration edit: %+v", after.Config)
	}
}

func sameGameSettingsRounds(a, b *int32) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}

	return *a == *b
}

func TestUpdateGameSettingsRollsBackConstraintFailure(t *testing.T) {
	pool, _ := testutil.Database(t)
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(t.Context(), gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	before, err := store.Lifecycle(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	input := gameSettingsInput(before)
	input.FlagLifetime = 99
	input.Mode = "blitz"
	input.ExtraChecks = 1

	if _, err = store.UpdateGameSettings(t.Context(), input); !errors.Is(err, domain.ErrConflict) {
		t.Fatalf("UpdateGameSettings() error = %v, want ErrConflict", err)
	}

	after, err := store.Lifecycle(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	if after.Config.FlagLifetime != before.Config.FlagLifetime || after.Config.Mode != before.Config.Mode ||
		after.Config.ExtraChecks != before.Config.ExtraChecks {
		t.Fatalf("failed update was partially committed: before=%+v after=%+v", before.Config, after.Config)
	}
}

func TestUpdateGameSettingsAllowsRoundSettingsWhileRunning(t *testing.T) {
	pool, _ := testutil.Database(t)
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(t.Context(), gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	if err := store.ChangeState(t.Context(), "start_final", new(int64(0)), time.Now()); err != nil {
		t.Fatal(err)
	}

	running, err := store.Lifecycle(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	input := gameSettingsInput(running)
	input.Rounds = new(int32(10))
	input.RoundTime = 90
	updated, err := store.UpdateGameSettings(t.Context(), input)

	if err != nil {
		t.Fatalf("round settings update before the first round: %v", err)
	}

	if updated.Runtime(time.Now()).RoundTime != 90 {
		t.Fatalf("first round duration = %d, want 90", updated.Runtime(time.Now()).RoundTime)
	}

	input.FlagLifetime++

	var stateErr *domain.StateError

	if _, err = store.UpdateGameSettings(t.Context(), input); !errors.As(err, &stateErr) {
		t.Fatalf("active non-round update error = %v, want StateError", err)
	}
}

func TestRoundDurationChangesAtNextRound(t *testing.T) {
	for _, tc := range []struct {
		name, action, mode, scheduleID string
		workflow                       domain.JobAction
		next                           int32
		pause                          time.Duration
	}{
		{"practice lengthens", "start_practice", "classic", "classic_rounds", domain.JobActionClassic, 90, 15 * time.Second},
		{"final shortens", "start_final", "blitz", "blitz_rounds", domain.JobActionPutsOnly, 20, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pool, _ := testutil.Database(t)
			ctx := t.Context()
			game := postgres.NewGameStore(pool)

			if _, err := game.Initialize(ctx, scheduledGameDocumentWithMode(t, tc.mode)); err != nil {
				t.Fatal(err)
			}

			initial, err := game.Lifecycle(ctx)

			if err != nil {
				t.Fatal(err)
			}

			initialInput := gameSettingsInput(initial)
			initialInput.Rounds = new(int32(300))
			initialInput.RoundTime = 60

			if _, err := game.UpdateGameSettings(ctx, initialInput); err != nil {
				t.Fatal(err)
			}

			start := time.Now().UTC().Truncate(time.Second)

			if err := game.ChangeState(ctx, tc.action, nil, start); err != nil {
				t.Fatal(err)
			}

			repo := postgres.New(pool)
			request := domain.ScheduleRequest{
				ScheduleID:    tc.scheduleID,
				StartAt:       start,
				Interval:      time.Minute,
				AdvancesRound: true,
				Workflow:      tc.workflow,
			}

			prepare := func(at time.Time, wantRound int32) *domain.DispatchRun {
				t.Helper()
				request.At = at
				run, err := repo.Prepare(ctx, request)

				if err != nil || (wantRound == 0 && run != nil) ||
					(wantRound > 0 && (run == nil || run.Round != wantRound)) {
					t.Fatalf("prepare at %s = %+v, %v; want round %d (0 means not due)", at, run, err, wantRound)
				}

				return run
			}

			finish := func(run *domain.DispatchRun, at time.Time) {
				t.Helper()

				if _, err := pool.Exec(ctx, `UPDATE CheckerJobs SET sent_at=$1,finished_at=$1 WHERE run_id=$2`, at, run.ID); err != nil {
					t.Fatal(err)
				}

				if ok, err := repo.Finish(ctx, run.ID, at); err != nil || !ok {
					t.Fatalf("finish dispatch = %t, %v", ok, err)
				}
			}

			finish(prepare(start, 1), start)

			pauseAt := start.Add(10 * time.Second)

			if tc.pause > 0 {
				if err := game.ChangeState(ctx, "pause", nil, pauseAt); err != nil {
					t.Fatal(err)
				}

				// Older backups do not include the pinned duration.
				if _, err := pool.Exec(ctx, `UPDATE GameSession SET current_round_time = NULL WHERE id = 1`); err != nil {
					t.Fatal(err)
				}
			}

			life, err := game.Lifecycle(ctx)

			if err != nil {
				t.Fatal(err)
			}

			staleInput := gameSettingsInput(life)
			staleInput.Rounds = new(int32(300))
			staleInput.RoundTime = 90

			limitInput := gameSettingsInput(life)
			limitInput.Rounds = new(int32(360))
			updatedLimit, err := game.UpdateGameSettings(ctx, limitInput)

			if err != nil || updatedLimit.Config.Rounds == nil || *updatedLimit.Config.Rounds != 360 ||
				updatedLimit.Config.RoundTime != 60 {
				t.Fatalf("update round limit = %+v, %v; want 360 rounds at 60 seconds", updatedLimit.Config, err)
			}

			var stateErr *domain.StateError

			if _, err := game.UpdateGameSettings(ctx, staleInput); !errors.As(err, &stateErr) {
				t.Fatalf("stale 300/90 settings update error = %v, want StateError", err)
			}

			life, err = game.Lifecycle(ctx)

			if err != nil {
				t.Fatal(err)
			}

			input := gameSettingsInput(life)
			input.RoundTime = tc.next
			saved, err := game.UpdateGameSettings(ctx, input)

			if err != nil {
				t.Fatal(err)
			}

			if runtime := saved.Runtime(pauseAt); saved.Config.RoundTime != tc.next ||
				runtime.RoundTime != 60 || runtime.RoundStart == nil || *runtime.RoundStart != start.Unix() {
				t.Fatalf("saved config = %d, current runtime = %+v", saved.Config.RoundTime, runtime)
			}

			if tc.pause > 0 {
				if err := game.ChangeState(ctx, "resume", nil, pauseAt.Add(tc.pause)); err != nil {
					t.Fatal(err)
				}
			}

			// A new repository instance must honor persisted timing, not the interval supplied by a poll.
			repo = postgres.New(pool)
			request.Interval = time.Duration(tc.next) * time.Second
			boundary := start.Add(time.Minute + tc.pause)
			prepare(boundary.Add(-time.Second), 0)
			finish(prepare(boundary, 2), boundary)

			board, err := postgres.NewGameStore(pool).Board(ctx)

			if err != nil {
				t.Fatal(err)
			}

			if status := board.Lifecycle.Runtime(boundary); status.Round != 2 || status.RoundTime != tc.next {
				t.Fatalf("next scoreboard clock = %+v, want round 2 at %ds", status, tc.next)
			}

			request.Interval = time.Minute
			boundary = boundary.Add(time.Duration(tc.next) * time.Second)
			prepare(boundary.Add(-time.Second), 0)
			prepare(boundary, 3)
		})
	}
}

func TestUpdateGameSettingsRejectsDurationTooShortForExtraChecks(t *testing.T) {
	fixture := newExtraCheckFixture(t)
	game := postgres.NewGameStore(fixture.pool)
	life, err := game.Lifecycle(t.Context())

	if err != nil {
		t.Fatal(err)
	}

	input := gameSettingsInput(life)
	input.RoundTime = 1

	var validationErr *domain.ValidationError

	if _, err := game.UpdateGameSettings(t.Context(), input); !errors.As(err, &validationErr) {
		t.Fatalf("update with too-short duration = %v, want ValidationError", err)
	}
}
