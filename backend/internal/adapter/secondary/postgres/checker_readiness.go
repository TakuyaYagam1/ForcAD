package postgres

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres/sqlc"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

// CheckerActionEvidence reports the attempted and successful actions in
// completed current-practice dispatches.
type CheckerActionEvidence struct {
	Successful int64
	Attempts   int64
}

type CheckerReadinessEvidence struct {
	Mode         string
	Team         domain.Team
	Task         domain.Task
	Rounds       []int32
	ActionCounts map[string]CheckerActionEvidence
}

// ReadCheckerReadiness returns completed action evidence from the current
// practice generation for one active NPC and task.
func (g *GameStore) ReadCheckerReadiness(ctx context.Context, npcName string, taskName string) (CheckerReadinessEvidence, error) {
	const location = "postgres.GameStore.ReadCheckerReadiness"

	if ctx == nil {
		return CheckerReadinessEvidence{}, fmt.Errorf("%s - context must not be nil", location)
	}

	tx, err := g.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})

	if err != nil {
		return CheckerReadinessEvidence{}, fmt.Errorf("%s - begin read-only snapshot: %w", location, err)
	}

	defer rollbackTransaction(ctx, tx)

	queries := sqlc.New(tx)
	mode, team, task, err := checkerReadinessSelection(ctx, queries, npcName, taskName)

	if err != nil {
		return CheckerReadinessEvidence{}, err
	}

	actions, err := queries.ReadCheckerReadinessActions(ctx, sqlc.ReadCheckerReadinessActionsParams{
		TeamID:   team.ID,
		TaskID:   task.ID,
		GameMode: mode,
		Status:   domain.TaskStatusUp,
	})

	if err != nil {
		return CheckerReadinessEvidence{}, fmt.Errorf("%s - query successful practice actions: %w", location, err)
	}

	evidence := CheckerReadinessEvidence{
		Mode:         mode,
		Team:         team,
		Task:         task,
		ActionCounts: make(map[string]CheckerActionEvidence, 3),
	}

	for _, action := range actions {
		counts := evidence.ActionCounts[action.Action]
		counts.Successful += action.Successful
		counts.Attempts += action.Attempts
		evidence.ActionCounts[action.Action] = counts

		// The SQL orders rows by round then action, so each round is appended once.
		if len(evidence.Rounds) == 0 || evidence.Rounds[len(evidence.Rounds)-1] != action.Round {
			evidence.Rounds = append(evidence.Rounds, action.Round)
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return CheckerReadinessEvidence{}, fmt.Errorf("%s - close read-only snapshot: %w", location, err)
	}

	return evidence, nil
}

func checkerReadinessSelection(
	ctx context.Context,
	queries *sqlc.Queries,
	npcName string,
	taskName string,
) (string, domain.Team, domain.Task, error) {
	const location = "postgres.GameStore.ReadCheckerReadiness"

	life, err := readLifecycle(ctx, queries, false)

	if err != nil {
		return "", domain.Team{}, domain.Task{}, fmt.Errorf("%s - read game lifecycle: %w", location, err)
	}

	if life.Session.PracticeStart == nil || life.Session.FinalStart != nil || life.Session.ResetPending {
		return "", domain.Team{}, domain.Task{}, fmt.Errorf("%s - readiness is available only before the final in a current practice session", location)
	}

	if life.Config.Mode != "classic" && life.Config.Mode != "blitz" {
		return "", domain.Team{}, domain.Task{}, fmt.Errorf("%s - unsupported game mode %q", location, life.Config.Mode)
	}

	teams, err := readTeams(ctx, queries, true)

	if err != nil {
		return "", domain.Team{}, domain.Task{}, fmt.Errorf("%s - read active teams: %w", location, err)
	}

	team, err := readinessNPC(teams, npcName)

	if err != nil {
		return "", domain.Team{}, domain.Task{}, fmt.Errorf("%s - %w", location, err)
	}

	tasks, err := readTasks(ctx, queries, true)

	if err != nil {
		return "", domain.Team{}, domain.Task{}, fmt.Errorf("%s - read active tasks: %w", location, err)
	}

	task, err := readinessTask(tasks, taskName)

	if err != nil {
		return "", domain.Team{}, domain.Task{}, fmt.Errorf("%s - %w", location, err)
	}

	if _, err := domain.FlagPrefix(task.Name); err != nil {
		return "", domain.Team{}, domain.Task{}, fmt.Errorf("%s - task %q cannot generate a valid flag: %w", location, task.Name, err)
	}

	return life.Config.Mode, team, task, nil
}

func readinessNPC(teams []domain.Team, name string) (domain.Team, error) {
	const location = "postgres.readinessNPC"

	var selected domain.Team

	found := false

	for _, team := range teams {
		if team.Name != name {
			continue
		}

		if found {
			return domain.Team{}, fmt.Errorf("%s - active team name %q is ambiguous", location, name)
		}

		selected = team
		found = true
	}

	if !found {
		return domain.Team{}, fmt.Errorf("%s - active NPC team %q was not found", location, name)
	}

	if selected.Kind != domain.TeamKindNPC {
		return domain.Team{}, fmt.Errorf("%s - team %q is not an NPC", location, name)
	}

	return selected, nil
}

func readinessTask(tasks []domain.Task, name string) (domain.Task, error) {
	const location = "postgres.readinessTask"

	var selected domain.Task

	found := false

	for _, task := range tasks {
		if task.Name != name {
			continue
		}

		if found {
			return domain.Task{}, fmt.Errorf("%s - active task name %q is ambiguous", location, name)
		}

		selected = task
		found = true
	}

	if !found {
		return domain.Task{}, fmt.Errorf("%s - active task %q was not found", location, name)
	}

	return selected, nil
}
