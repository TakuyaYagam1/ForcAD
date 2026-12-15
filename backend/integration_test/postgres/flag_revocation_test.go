package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestFlagRevocation(t *testing.T) {
	for _, tc := range []struct {
		name            string
		task, bulk, npc bool
	}{
		{
			name: "team",
		},
		{
			name: "task",
			task: true,
		},
		{
			name: "bulk team",
			bulk: true,
		},
		{
			name: "bulk task",
			task: true,
			bulk: true,
		},
		{
			name: "npc",
			npc:  true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			f := newSubmissionFixture(t)
			game := postgres.NewGameStore(f.pool)
			victim := 1

			if tc.npc {
				victim = f.addTeam(t, "practice", domain.TeamKindNPC)
			}

			team := f.teams[victim]
			values := f.flags(t, victim, 10, 2)
			accepted, err := f.repo.SubmitBatch(ctx, f.request(0, values[:1]))

			if err != nil || len(accepted) != 1 || accepted[0].Err != nil {
				t.Fatalf("before deactivation: %+v, %v", accepted, err)
			}

			before := teamTaskSnapshot(ctx, t, f)
			flag, err := f.repo.FindLiveByValue(ctx, values[1], 1)

			if err != nil {
				t.Fatal(err)
			}

			switch {
			case tc.task && tc.bulk:
				_, err = game.DeactivateTasks(ctx, []uuid.UUID{f.task})
			case tc.task:
				err = game.DeactivateTask(ctx, f.task)
			case tc.bulk:
				_, err = game.DeactivateTeams(ctx, []uuid.UUID{team})
			default:
				err = game.DeactivateTeam(ctx, team)
			}

			if err != nil {
				t.Fatal(err)
			}

			assertRevoked := func() {
				t.Helper()
				results, err := f.repo.SubmitBatch(ctx, f.request(0, values))

				if err != nil || len(results) != 2 || !errors.Is(results[0].Err, domain.ErrFlagNotFound) || !errors.Is(results[1].Err, domain.ErrFlagNotFound) {
					t.Fatalf("revoked verdicts: %+v, %v", results, err)
				}

				if teamTaskSnapshot(ctx, t, f) != before {
					t.Fatal("revoked submission changed scores or counters")
				}

				var captures int

				if err := f.pool.QueryRow(ctx, `SELECT count(*) FROM StolenFlags`).Scan(&captures); err != nil || captures != 1 {
					t.Fatalf("historical captures = %d, want 1; %v", captures, err)
				}

				if _, err := f.repo.FindLiveByID(ctx, flag.ID, 1); !errors.Is(err, domain.ErrFlagNotFound) {
					t.Fatalf("live ID: %v", err)
				}

				if _, err := f.repo.FindLiveByValue(ctx, flag.Value, 1); !errors.Is(err, domain.ErrFlagNotFound) {
					t.Fatalf("live value: %v", err)
				}

				if live, err := f.repo.FindLiveByValues(ctx, values, 1); err != nil || len(live) != 0 {
					t.Fatalf("live batch size = %d, %v", len(live), err)
				}

				if _, err := f.repo.FindRandomRound(ctx, team, f.task, 1); !errors.Is(err, domain.ErrFlagNotFound) {
					t.Fatalf("GET selected a revoked flag: %v", err)
				}

				if hints, err := f.repo.AttackData(ctx, 1, []uuid.UUID{f.task}); err != nil || len(hints) != 0 {
					t.Fatalf("public hints = %d, %v", len(hints), err)
				}
			}

			assertRevoked()

			if tc.task {
				_, err = game.ActivateTasks(ctx, []uuid.UUID{f.task})
			} else {
				_, err = game.ActivateTeams(ctx, []uuid.UUID{team})
			}

			if err != nil {
				t.Fatal(err)
			}

			assertRevoked()
			fresh := f.flags(t, victim, 12, 1)[0]
			mixed, err := f.repo.SubmitBatch(ctx, f.request(0, []string{values[1], fresh, fresh}))

			if err != nil || len(mixed) != 3 || !errors.Is(mixed[0].Err, domain.ErrFlagNotFound) || mixed[1].Err != nil || mixed[1].NPC != tc.npc || !errors.Is(mixed[2].Err, domain.ErrFlagAlreadyStolen) {
				t.Fatalf("mixed verdicts in the same round: %+v, %v", mixed, err)
			}
		})
	}
}

func TestFlagRevocationKeepsOtherTeamsAndHistory(t *testing.T) {
	f := newSubmissionFixture(t)
	ctx := t.Context()
	game := postgres.NewGameStore(f.pool)
	other := f.addTeam(t, "other", domain.TeamKindPlayer)
	revoked := f.flags(t, 1, 1, 1)[0]
	valid := f.flags(t, other, 2, 1)[0]
	teams, err := game.Teams(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	team := teamByID(t, teams, f.teams[1])
	version := team.EditVersion()
	team.Active = false
	team, err = game.UpdateTeam(ctx, team, version)

	if err != nil {
		t.Fatal(err)
	}

	version = team.EditVersion()
	team.Active = true

	if _, err := game.UpdateTeam(ctx, team, version); err != nil {
		t.Fatal(err)
	}

	fresh := f.flags(t, 1, 3, 1)[0]
	results, err := f.repo.SubmitBatch(ctx, f.request(0, []string{revoked, valid}))

	if err != nil || len(results) != 2 || !errors.Is(results[0].Err, domain.ErrFlagNotFound) || results[1].Err != nil {
		t.Fatalf("unrelated team: %+v, %v", results, err)
	}

	assertSubmissionCell(t, f, 1, 2500, 0, 0)
	target, _ := restoreBackup(t, f.pool)
	active, err := postgres.New(target).FindLiveByValues(ctx, []string{revoked, valid, fresh}, 1)

	if err != nil || len(active) != 2 || active[valid].Value != valid || active[fresh].Value != fresh {
		t.Fatalf("restore lost revocation boundary: %d live, %v", len(active), err)
	}
}

func TestFlagRevocationAcrossPendingPUT(t *testing.T) {
	ctx := t.Context()
	f := newSubmissionFixture(t)
	game := postgres.NewGameStore(f.pool)
	tasks, err := game.Tasks(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	task := tasks[0]

	toggle := func(active bool) {
		t.Helper()
		version := task.EditVersion()
		task.Active = active
		task, err = game.UpdateTask(ctx, task, version)

		if err != nil {
			t.Fatal(err)
		}
	}

	// Start at a nonzero epoch: neither a constant default nor the current
	// epoch at completion is a valid substitute for the dispatch epoch.
	toggle(false)
	toggle(true)
	start := time.Date(2050, 1, 1, 0, 0, 0, 0, time.UTC)
	run, err := f.repo.Prepare(ctx, domain.ScheduleRequest{
		ScheduleID:    "classic_rounds",
		At:            start,
		StartAt:       start,
		Interval:      time.Minute,
		AdvancesRound: true,
		Workflow:      domain.JobActionClassic,
	})

	if err != nil || run == nil {
		t.Fatalf("prepare: %v, %v", run, err)
	}

	owner := domain.CheckerJobOwner{
		ClaimToken: "worker",
	}

	if err := f.pool.QueryRow(ctx, `
		UPDATE CheckerJobs SET claim_token=$1, claim_deadline_at=now()+interval '1 minute',
		    deadline_at=now()+interval '1 minute'
		WHERE run_id=$2 AND team_id=$3 AND task_id=$4 RETURNING id`,
		owner.ClaimToken, run.ID, f.teams[1], task.ID).Scan(&owner.JobID); err != nil {
		t.Fatal(err)
	}

	put := func(value string) {
		t.Helper()
		_, err := f.repo.Create(ctx, domain.Flag{
			Value:  value,
			TeamID: f.teams[1],
			TaskID: task.ID,
			Round:  run.Round,
		}, &owner)

		if err != nil {
			t.Fatal(err)
		}
	}

	put("before")

	if _, err := f.repo.FindLiveByValue(ctx, "before", run.Round); err != nil {
		t.Fatalf("current PUT not live: %v", err)
	}

	toggle(false)
	put("during")
	toggle(true)
	put("late")
	values := []string{"before", "during", "late"}
	request := f.request(0, values)
	request.ReceivedAt = start.Add(time.Second)
	results, err := f.repo.SubmitBatch(ctx, request)

	if err != nil || len(results) != len(values) {
		t.Fatalf("submit: %v, %v", results, err)
	}

	for i, result := range results {
		if !errors.Is(result.Err, domain.ErrFlagNotFound) {
			t.Fatalf("%s PUT revived: %+v", values[i], result)
		}
	}
}

func TestFlagRevocationSerializesAgainstSubmission(t *testing.T) {
	f := newSubmissionFixture(t)
	values := f.flags(t, 1, 1, 2)
	game := postgres.NewGameStore(f.pool)
	results, _, err := submitWithStaleFlagRead(t, f, values[:1], func() {
		ctx, cancel := context.WithTimeout(t.Context(), 200*time.Millisecond)

		defer cancel()

		if err := game.DeactivateTask(ctx, f.task); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("deactivation crossed the in-flight submission: %v", err)
		}
	})

	if err != nil || len(results) != 1 || results[0].Err != nil {
		t.Fatalf("earlier submission: %+v, %v", results, err)
	}

	if err := game.DeactivateTask(t.Context(), f.task); err != nil {
		t.Fatal(err)
	}

	later, err := f.repo.SubmitBatch(t.Context(), f.request(0, values[1:]))

	if err != nil || len(later) != 1 || !errors.Is(later[0].Err, domain.ErrFlagNotFound) {
		t.Fatalf("later submission: %+v, %v", later, err)
	}
}

func publishAndCompleteClaimedFlag(
	t *testing.T,
	repo *postgres.Repository,
	run *domain.DispatchRun,
	flag domain.Flag,
) time.Time {
	t.Helper()
	ctx := t.Context()

	publishAt := run.ScheduledAt

	if now := time.Now(); publishAt.Before(now) {
		publishAt = now
	}

	pendingJobs, err := repo.ClaimPending(ctx, "publisher", publishAt, publishAt.Add(30*time.Second), 10)

	if err != nil {
		t.Fatal(err)
	}

	var pending *domain.CheckerJob

	for i := range pendingJobs {
		job := &pendingJobs[i]

		if job.RunID == run.ID && job.TeamID == flag.TeamID && job.TaskID == flag.TaskID {
			pending = job
			break
		}
	}

	if pending == nil {
		t.Fatalf("scheduler emitted no job for team %s and task %s in run %s", flag.TeamID, flag.TaskID, run.ID)
	}

	if pending.PublishToken == nil {
		t.Fatal("scheduled job has no publish claim")
	}

	publishedAt := publishAt.Add(time.Second)
	jobDeadline := publishedAt.Add(time.Hour)
	published, err := repo.MarkPublished(ctx, pending.ID, *pending.PublishToken, publishedAt, jobDeadline)

	if err != nil || !published {
		t.Fatalf("publish scheduled job = %t, %v", published, err)
	}

	claimAt := publishedAt.Add(time.Second)
	claimed, err := repo.Claim(ctx, pending.ID, "checker", claimAt, claimAt.Add(30*time.Second))

	if err != nil {
		t.Fatalf("claim scheduled job: %v", err)
	}

	if claimed.RunID != run.ID || claimed.TeamID != flag.TeamID || claimed.TaskID != flag.TaskID ||
		claimed.Round != run.Round || claimed.ClaimToken == nil {
		t.Fatalf("invalid scheduled job claim: %+v", claimed)
	}

	flag.Round = claimed.Round
	_, err = repo.Create(ctx, flag, &domain.CheckerJobOwner{
		JobID:      claimed.ID,
		ClaimToken: *claimed.ClaimToken,
	})

	if err != nil {
		t.Fatalf("create flag for claimed job: %v", err)
	}

	completed, err := repo.Complete(ctx, claimed.ID, *claimed.ClaimToken, claimAt.Add(2*time.Second), domain.CheckerResult{
		Round:  claimed.Round,
		Status: domain.TaskStatusUp,
	})

	if err != nil || !completed {
		t.Fatalf("complete scheduled job = %t, %v", completed, err)
	}

	return claimAt.Add(3 * time.Second)
}

func TestFlagRevocationScheduledPUTAfterReactivationUsesClaim(t *testing.T) {
	f := newSubmissionFixture(t)
	ctx := t.Context()
	game := postgres.NewGameStore(f.pool)
	revoked := f.flags(t, 1, 1, 1)[0]

	if _, err := game.DeactivateTeams(ctx, f.teams[1:2]); err != nil {
		t.Fatal(err)
	}

	if _, err := game.ActivateTeams(ctx, f.teams[1:2]); err != nil {
		t.Fatal(err)
	}

	if _, err := f.repo.FindLiveByValue(ctx, revoked, 1); !errors.Is(err, domain.ErrFlagNotFound) {
		t.Fatalf("deactivated team's old flag remained live: %v", err)
	}

	start := time.Date(2050, 1, 1, 0, 0, 0, 0, time.UTC)
	run, err := f.repo.Prepare(ctx, domain.ScheduleRequest{
		ScheduleID:    "classic_rounds",
		At:            start,
		StartAt:       start,
		Interval:      time.Minute,
		AdvancesRound: true,
		Workflow:      domain.JobActionClassic,
	})

	if err != nil || run == nil {
		t.Fatalf("prepare scheduled run: %v, %v", run, err)
	}

	const value = "post-reactivation-put"

	receivedAt := publishAndCompleteClaimedFlag(t, f.repo, run, domain.Flag{
		Value:  value,
		TeamID: f.teams[1],
		TaskID: f.task,
	})
	request := f.request(0, []string{value})
	request.ReceivedAt = receivedAt
	results, err := f.repo.SubmitBatch(ctx, request)

	if err != nil || len(results) != 1 || results[0].Err != nil {
		t.Fatalf("submit job-owned flag: %+v, %v", results, err)
	}

	if results[0].Attack.AttackerDelta <= 0 || results[0].Attack.VictimDelta >= 0 {
		t.Fatalf("accepted flag did not change scores: %+v", results[0].Attack)
	}

	assertSubmissionCell(t, f, 0, 2500+results[0].Attack.AttackerDelta, 1, 0)
	assertSubmissionCell(t, f, 1, 2500+results[0].Attack.VictimDelta, 0, 1)
}
