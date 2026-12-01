package postgres_test

import (
	"errors"
	"testing"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/integration_test/testutil"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func newEditVersionStore(t *testing.T) *postgres.GameStore {
	t.Helper()
	pool, _ := testutil.Database(t)
	store := postgres.NewGameStore(pool)

	if _, err := store.Initialize(t.Context(), gameDocument(t)); err != nil {
		t.Fatal(err)
	}

	return store
}

func assertOneStaleEdit(t *testing.T, saves ...func() error) {
	t.Helper()
	start := make(chan struct{})
	results := make(chan error, len(saves))

	for _, save := range saves {
		go func() {
			<-start
			results <- save()
		}()
	}

	close(start)
	succeeded, stale := 0, 0

	for range saves {
		err := <-results

		switch {
		case err == nil:
			succeeded++
		case errors.Is(err, domain.ErrStaleVersion):
			stale++
		default:
			t.Fatalf("concurrent save error = %v, want success or ErrStaleVersion", err)
		}
	}

	if succeeded != 1 || stale != 1 {
		t.Fatalf("concurrent saves = %d success, %d stale; want one of each", succeeded, stale)
	}
}

func teamByID(t *testing.T, teams []domain.Team, id uuid.UUID) domain.Team {
	t.Helper()

	for _, team := range teams {
		if team.ID == id {
			return team
		}
	}

	t.Fatalf("team %s not found after reload", id)
	return domain.Team{}
}

func TestEditVersionsRejectStaleWritesAndIsolateRecords(t *testing.T) {
	ctx := t.Context()
	store := newEditVersionStore(t)
	teams, err := store.Teams(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	tasks, err := store.Tasks(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	if len(teams) < 2 || len(tasks) != 1 {
		t.Fatalf("fixture entities = %d teams, %d tasks; want at least two teams and one task", len(teams), len(tasks))
	}

	baselineTeam := teams[0]
	otherTeam := teams[1]
	teamVersion := baselineTeam.EditVersion()
	teamNameSave := baselineTeam
	teamNameSave.Name = "team name save"
	teamIPSave := baselineTeam
	teamIPSave.IP = "192.0.2.100"

	assertOneStaleEdit(t,
		func() error {
			_, err := store.UpdateTeam(ctx, teamNameSave, teamVersion)
			return err
		},
		func() error {
			_, err := store.UpdateTeam(ctx, teamIPSave, teamVersion)
			return err
		},
	)

	teams, err = store.Teams(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	savedTeam := teamByID(t, teams, baselineTeam.ID)

	if savedTeam.EditVersion() != teamNameSave.EditVersion() && savedTeam.EditVersion() != teamIPSave.EditVersion() {
		t.Fatalf("team after concurrent saves = %+v, want exactly one saved edit", savedTeam)
	}

	baselineTask := tasks[0]
	taskAfterTeamSave := baselineTask
	taskAfterTeamSave.Name = "task after team save"

	if _, err := store.UpdateTask(ctx, taskAfterTeamSave, baselineTask.EditVersion()); err != nil {
		t.Fatalf("team edit invalidated task version: %v", err)
	}

	otherTeamSave := otherTeam
	otherTeamSave.Name = "other team after task save"

	if _, err := store.UpdateTeam(ctx, otherTeamSave, otherTeam.EditVersion()); err != nil {
		t.Fatalf("task edit invalidated another team's version: %v", err)
	}

	taskVersion := taskAfterTeamSave.EditVersion()
	taskNameSave := taskAfterTeamSave
	taskNameSave.Name = "task name save"
	taskGetsSave := taskAfterTeamSave
	taskGetsSave.Gets++

	assertOneStaleEdit(t,
		func() error {
			_, err := store.UpdateTask(ctx, taskNameSave, taskVersion)
			return err
		},
		func() error {
			_, err := store.UpdateTask(ctx, taskGetsSave, taskVersion)
			return err
		},
	)

	teamBeforeBulk := teamByID(t, teams, baselineTeam.ID)
	staleTeamSave := teamBeforeBulk
	staleTeamSave.Name = "stale team save"
	teamBeforeBulkVersion := teamBeforeBulk.EditVersion()
	count, err := store.DeactivateTeams(ctx, []uuid.UUID{teamBeforeBulk.ID})

	if err != nil || count != 1 {
		t.Fatalf("bulk team change = %d, %v; want one deactivation", count, err)
	}

	if _, err := store.UpdateTeam(ctx, staleTeamSave, teamBeforeBulkVersion); !errors.Is(err, domain.ErrStaleVersion) {
		t.Fatalf("save after bulk team change = %v, want ErrStaleVersion", err)
	}

	teams, err = store.Teams(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	reloadedTeam := teamByID(t, teams, baselineTeam.ID)
	recoveredTeamSave := reloadedTeam
	recoveredTeamSave.Name = "team saved after reload"

	if _, err := store.UpdateTeam(ctx, recoveredTeamSave, reloadedTeam.EditVersion()); err != nil {
		t.Fatalf("team save with reloaded version failed: %v", err)
	}

	tasks, err = store.Tasks(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	currentTask := tasks[0]
	staleTaskSave := currentTask
	staleTaskSave.Name = "stale task save"
	taskBeforeBulkVersion := currentTask.EditVersion()
	count, err = store.DeactivateTasks(ctx, []uuid.UUID{currentTask.ID})

	if err != nil || count != 1 {
		t.Fatalf("bulk task change = %d, %v; want one deactivation", count, err)
	}

	if _, err := store.UpdateTask(ctx, staleTaskSave, taskBeforeBulkVersion); !errors.Is(err, domain.ErrStaleVersion) {
		t.Fatalf("save after bulk task change = %v, want ErrStaleVersion", err)
	}

	tasks, err = store.Tasks(ctx, false)

	if err != nil {
		t.Fatal(err)
	}

	reloadedTask := tasks[0]
	recoveredTaskSave := reloadedTask
	recoveredTaskSave.Name = "task saved after reload"

	if _, err := store.UpdateTask(ctx, recoveredTaskSave, reloadedTask.EditVersion()); err != nil {
		t.Fatalf("task save with reloaded version failed: %v", err)
	}

	missingID := uuid.MustParse("ffffffff-ffff-7fff-bfff-ffffffffffff")
	missingTeam := baselineTeam
	missingTeam.ID = missingID

	if _, err := store.UpdateTeam(ctx, missingTeam, "stale version"); !errors.Is(err, domain.ErrNotFound) || errors.Is(err, domain.ErrStaleVersion) {
		t.Fatalf("missing team update error = %v, want ErrNotFound only", err)
	}

	missingTask := baselineTask
	missingTask.ID = missingID

	if _, err := store.UpdateTask(ctx, missingTask, "stale version"); !errors.Is(err, domain.ErrNotFound) || errors.Is(err, domain.ErrStaleVersion) {
		t.Fatalf("missing task update error = %v, want ErrNotFound only", err)
	}
}
