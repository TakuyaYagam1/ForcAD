package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"
	"uuid"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres/sqlc"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/TakuyaYagam1/ForcAD/internal/port/outbound"
)

type GameStore struct {
	pool    *pgxpool.Pool
	queries *sqlc.Queries
}

const transactionCleanupTimeout = time.Second

var _ outbound.GameRepository = (*GameStore)(nil)

func NewGameStore(pool *pgxpool.Pool) *GameStore {
	return &GameStore{
		pool:    pool,
		queries: sqlc.New(pool),
	}
}

func readLifecycle(ctx context.Context, q *sqlc.Queries, withSnapshot bool) (domain.Lifecycle, error) {
	const location = "postgres.readLifecycle"

	row, err := q.ReadGameLifecycle(ctx, withSnapshot)

	if err != nil {
		return domain.Lifecycle{}, fmt.Errorf("%s - read game lifecycle: %w", location, err)
	}

	return domain.Lifecycle{
		Config: domain.GameConfig{
			ID:                           row.ID,
			GameRunning:                  row.GameRunning,
			RealRound:                    row.RealRound,
			FlagLifetime:                 row.FlagLifetime,
			GameHardness:                 row.GameHardness,
			Inflation:                    row.Inflation,
			VolgaAttacksMode:             row.VolgaAttacksMode,
			RoundTime:                    row.RoundTime,
			ExtraChecks:                  row.ExtraChecks,
			Rounds:                       row.Rounds,
			PublicScoreboardFreezeRounds: row.PublicScoreboardFreezeRounds,
			Mode:                         row.Mode,
			Timezone:                     row.Timezone,
			StartTime:                    row.StartTime.Time,
		},
		Session: domain.Session{
			PracticeStart:             nullableTime(row.PracticeStart),
			FinalStart:                nullableTime(row.FinalStart),
			ResetPending:              row.ResetPending,
			Generation:                row.Generation,
			PausedAt:                  nullableTime(row.PausedAt),
			PausedSeconds:             row.PausedSeconds,
			SchedulePausedSeconds:     row.SchedulePausedSeconds,
			RoundStartedAt:            nullableTime(row.RoundStartedAt),
			CurrentRoundTime:          row.CurrentRoundTime,
			SnapshotRound:             row.SnapshotRound,
			Snapshot:                  row.Snapshot,
			PublicBoardFrozen:         row.PublicBoardFrozen,
			PublicBoardManualUnfreeze: row.PublicBoardManualUnfreeze,
			PublicBoardFrozenAt:       nullableTime(row.PublicBoardFrozenAt),
			PublicBoardSnapshot:       row.PublicBoardSnapshot,
		},
		Pending: row.Pending,
	}, nil
}

func (g *GameStore) Lifecycle(ctx context.Context) (domain.Lifecycle, error) {
	const location = "postgres.GameStore.Lifecycle"

	// A single SELECT gives one MVCC snapshot without holding a pooled
	// connection across BEGIN, three reads and COMMIT. The board alone needs
	// the potentially large completed-round JSON snapshot.
	life, err := readLifecycle(ctx, g.queries, false)

	if err != nil {
		return life, fmt.Errorf("%s - read game lifecycle: %w", location, err)
	}

	return life, nil
}

func (g *GameStore) Teams(ctx context.Context, active bool) ([]domain.Team, error) {
	const location = "postgres.GameStore.Teams"

	teams, err := readTeams(ctx, g.queries, active)

	if err != nil {
		return teams, fmt.Errorf("%s - read game teams: %w", location, err)
	}

	return teams, nil
}

func readTeams(ctx context.Context, q *sqlc.Queries, active bool) ([]domain.Team, error) {
	const location = "postgres.readTeams"

	rows, err := q.ListGameTeams(ctx, active)

	if err != nil {
		return nil, fmt.Errorf("%s - list game teams: %w", location, err)
	}

	result := make([]domain.Team, 0, len(rows))

	for _, r := range rows {
		result = append(result, domainTeam(r))
	}

	return result, nil
}

func (g *GameStore) Tasks(ctx context.Context, active bool) ([]domain.Task, error) {
	const location = "postgres.GameStore.Tasks"

	tasks, err := readTasks(ctx, g.queries, active)

	if err != nil {
		return tasks, fmt.Errorf("%s - read game tasks: %w", location, err)
	}

	return tasks, nil
}

func readTasks(ctx context.Context, q *sqlc.Queries, active bool) ([]domain.Task, error) {
	const location = "postgres.readTasks"

	rows, err := q.ListGameTasks(ctx, active)

	if err != nil {
		return nil, fmt.Errorf("%s - list game tasks: %w", location, err)
	}

	result := make([]domain.Task, 0, len(rows))

	for _, r := range rows {
		result = append(result, domainTask(r))
	}

	return result, nil
}

func (g *GameStore) Cells(ctx context.Context) ([]domain.Cell, error) {
	const location = "postgres.GameStore.Cells"

	cells, err := readCells(ctx, g.queries)

	if err != nil {
		return cells, fmt.Errorf("%s - read game cells: %w", location, err)
	}

	return cells, nil
}

func readCells(ctx context.Context, q *sqlc.Queries) ([]domain.Cell, error) {
	const location = "postgres.readCells"

	rows, err := q.ListGameCells(ctx)

	if err != nil {
		return nil, fmt.Errorf("%s - list game cells: %w", location, err)
	}

	result := make([]domain.Cell, 0, len(rows))

	for _, r := range rows {
		result = append(result, domain.Cell{
			TeamID:         r.TeamID,
			TaskID:         r.TaskID,
			Status:         r.Status,
			Stolen:         r.Stolen,
			Lost:           r.Lost,
			Score:          r.Score,
			Checks:         r.Checks,
			ChecksPassed:   r.ChecksPassed,
			PublicMessage:  r.PublicMessage,
			PrivateMessage: r.PrivateMessage,
			Command:        r.Command,
		})
	}

	return result, nil
}

// LiveScoreboard reads the lifecycle gate and participating cell metrics in one
// statement so the projection is from a single MVCC snapshot.
func (g *GameStore) LiveScoreboard(ctx context.Context) (domain.LiveScoreboardData, error) {
	const location = "postgres.GameStore.LiveScoreboard"

	rows, err := g.queries.ReadLiveScoreboard(ctx)

	if err != nil {
		return domain.LiveScoreboardData{}, fmt.Errorf("%s - read live scoreboard projection: %w", location, err)
	}

	if len(rows) == 0 {
		return domain.LiveScoreboardData{}, fmt.Errorf("%s - read lifecycle: %w", location, pgx.ErrNoRows)
	}

	first := rows[0]
	cellCapacity := len(rows)

	if !first.HasCell {
		cellCapacity = 0
	}

	data := domain.LiveScoreboardData{
		GameRunning:  first.GameRunning,
		ResetPending: first.ResetPending,
		Round:        first.Round,
		Generation:   first.Generation,
		TeamTasks:    make([]domain.LiveScoreboardCell, 0, cellCapacity),
	}

	for _, row := range rows {
		if !row.HasCell {
			continue
		}

		data.TeamTasks = append(data.TeamTasks, domain.LiveScoreboardCell{
			TeamID:       row.TeamID,
			TaskID:       row.TaskID,
			Score:        row.Score,
			Checks:       row.Checks,
			ChecksPassed: row.ChecksPassed,
			Stolen:       row.Stolen,
			Lost:         row.Lost,
			Status:       row.Status,
		})
	}

	return data, nil
}

func (g *GameStore) Board(ctx context.Context) (domain.BoardData, error) {
	const location = "postgres.GameStore.Board"

	data := domain.BoardData{}
	tx, err := g.pool.BeginTx(ctx, pgx.TxOptions{
		IsoLevel:   pgx.RepeatableRead,
		AccessMode: pgx.ReadOnly,
	})

	if err != nil {
		return data, fmt.Errorf("%s - begin board read transaction: %w", location, err)
	}

	defer rollbackTransaction(ctx, tx)

	q := sqlc.New(tx)

	if data.Lifecycle, err = readLifecycle(ctx, q, true); err != nil {
		return data, fmt.Errorf("%s - read lifecycle: %w", location, err)
	}

	if data.Teams, err = readTeams(ctx, q, true); err != nil {
		return data, fmt.Errorf("%s - read active teams: %w", location, err)
	}

	if data.Tasks, err = readTasks(ctx, q, true); err != nil {
		return data, fmt.Errorf("%s - read active tasks: %w", location, err)
	}

	if data.Cells, err = readCells(ctx, q); err != nil {
		return data, fmt.Errorf("%s - read team task cells: %w", location, err)
	}

	if err := tx.Commit(ctx); err != nil {
		return data, fmt.Errorf("%s - commit board read transaction: %w", location, err)
	}

	return data, nil
}

func (g *GameStore) History(ctx context.Context, teamID uuid.UUID, taskID *uuid.UUID) ([]domain.HistoryCell, error) {
	const location = "postgres.GameStore.History"

	rows, err := g.queries.ReadGameHistory(ctx, sqlc.ReadGameHistoryParams{
		TeamID: teamID,
		TaskID: taskID,
	})

	if err != nil {
		return nil, fmt.Errorf("%s - read game history: %w", location, err)
	}

	result := make([]domain.HistoryCell, 0, len(rows))

	for _, r := range rows {
		if r.TeamID == nil || r.TaskID == nil {
			continue
		}

		result = append(result, domain.HistoryCell{
			Cell: domain.Cell{
				ID:             r.ID,
				CreatedAt:      r.Ts.Time,
				TeamID:         *r.TeamID,
				TaskID:         *r.TaskID,
				Status:         r.Status,
				Stolen:         r.Stolen,
				Lost:           r.Lost,
				Score:          r.Score,
				Checks:         r.Checks,
				ChecksPassed:   r.ChecksPassed,
				PublicMessage:  r.PublicMessage,
				PrivateMessage: r.PrivateMessage,
				Command:        r.Command,
				Round:          r.Round,
				Timestamp:      strconv.FormatInt(r.Ts.Time.UnixMilli(), 10) + "-" + r.ID.String(),
			},
			RoundDelta: domain.RoundCellDelta{
				FP:          r.RoundFpDelta,
				Captured:    r.RoundCaptured,
				Lost:        r.RoundLost,
				Checks:      r.RoundChecks,
				Passed:      r.RoundChecksPassed,
				FPKnown:     r.RoundFpKnown,
				CountsKnown: r.RoundCountsKnown,
			},
		})
	}

	return result, nil
}

// Public history contains completed round snapshots, never partial checker
// results or private diagnostic commands from the organizer's event log.
func (g *GameStore) PublicHistory(
	ctx context.Context,
	teamID uuid.UUID,
	taskID *uuid.UUID,
	throughRound *int32,
) ([]domain.PublicCell, error) {
	const location = "postgres.GameStore.PublicHistory"

	rows, err := g.queries.ReadPublicGameHistory(ctx, sqlc.ReadPublicGameHistoryParams{
		TeamID:       teamID,
		TaskID:       taskID,
		ThroughRound: throughRound,
	})

	if err != nil {
		return nil, fmt.Errorf("%s - read public game history: %w", location, err)
	}

	result := make([]domain.PublicCell, 0, len(rows))

	for _, row := range rows {
		var cell domain.PublicCell

		if err := json.Unmarshal(row.Cell, &cell); err != nil {
			return nil, fmt.Errorf("%s - decode public round history: %w", location, err)
		}

		cell.Round = row.Round
		cell.Timestamp = strconv.FormatInt(int64(row.RoundStart*1000), 10) + "-" + strconv.Itoa(int(row.Round))
		result = append(result, cell)
	}

	return result, nil
}

func rollbackTransaction(ctx context.Context, tx pgx.Tx) {
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), transactionCleanupTimeout)

	defer cancel()

	_ = tx.Rollback(cleanupCtx)
}

func gameDBError(err error) error {
	const location = "postgres.gameDBError"

	if errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("%s - map missing database row: %w", location, domain.ErrNotFound)
	}

	if pgerr, ok := errors.AsType[*pgconn.PgError](err); ok {
		switch pgerr.Code {
		case "23505", "23503", "23514", "23502":
			return fmt.Errorf("%s - map database constraint violation: %w", location, domain.ErrConflict)
		}
	}

	if err != nil {
		return fmt.Errorf("%s - preserve database operation error: %w", location, err)
	}

	return nil
}

func (g *GameStore) transaction(ctx context.Context, apply func(*sqlc.Queries) error) error {
	const location = "postgres.GameStore.transaction"

	tx, err := g.pool.Begin(ctx)

	if err != nil {
		return fmt.Errorf("%s - begin game mutation transaction: %w", location, err)
	}

	defer rollbackTransaction(ctx, tx)

	q := sqlc.New(tx)

	if _, err = q.LockGameForSession(ctx); err != nil {
		return fmt.Errorf("%s - lock game before mutation: %w", location, gameDBError(err))
	}

	if err = apply(q); err != nil {
		return fmt.Errorf("%s - apply game mutation: %w", location, gameDBError(err))
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("%s - commit game mutation transaction: %w", location, gameDBError(err))
	}

	return nil
}

func (g *GameStore) CreateTeam(ctx context.Context, team domain.Team) (domain.Team, error) {
	const location = "postgres.GameStore.CreateTeam"

	err := g.transaction(ctx, func(q *sqlc.Queries) error {
		id, err := q.InsertGameTeam(ctx, sqlc.InsertGameTeamParams{
			Name:        team.Name,
			Ip:          team.IP,
			Token:       team.Token,
			Highlighted: new(team.Highlighted),
			Active:      new(team.Active),
			LogoPath:    new(team.LogoPath),
			Kind:        teamKindOrPlayer(team.Kind),
		})

		if err != nil {
			return fmt.Errorf("%s - insert game team: %w", location, err)
		}

		team.ID = id

		if err := q.InsertTeamCells(ctx, id); err != nil {
			return fmt.Errorf("%s - initialize team task cells: %w", location, err)
		}

		return nil
	})

	if err != nil {
		return team, fmt.Errorf("%s - commit team creation: %w", location, err)
	}

	return team, nil
}

func (g *GameStore) UpdateTeam(ctx context.Context, team domain.Team, expectedVersion string) (domain.Team, error) {
	const location = "postgres.GameStore.UpdateTeam"

	err := g.transaction(ctx, func(q *sqlc.Queries) error {
		current, err := q.LockGameTeamForEdit(ctx, team.ID)

		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("%s - lock game team for edit: %w", location, domain.ErrNotFound)
		}

		if err != nil {
			return fmt.Errorf("%s - lock game team for edit: %w", location, err)
		}

		currentTeam := domainTeam(sqlc.ListGameTeamsRow(current))

		if currentTeam.EditVersion() != expectedVersion {
			return fmt.Errorf("%s - stale team edit version: %w", location, domain.ErrStaleVersion)
		}

		kind, err := q.ReplaceGameTeam(ctx, sqlc.ReplaceGameTeamParams{
			ID:          team.ID,
			Name:        team.Name,
			Ip:          team.IP,
			Token:       team.Token,
			Highlighted: new(team.Highlighted),
			Active:      new(team.Active),
			LogoPath:    new(team.LogoPath),
			Kind:        team.Kind,
		})

		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("%s - replace game team: %w", location, domain.ErrNotFound)
		}

		if err != nil {
			return fmt.Errorf("%s - replace game team: %w", location, err)
		}

		team.Kind = kind
		return nil
	})

	if err != nil {
		return team, fmt.Errorf("%s - commit team update: %w", location, err)
	}

	return team, nil
}

func teamKindOrPlayer(kind string) string {
	if kind == "" {
		return domain.TeamKindPlayer
	}

	return kind
}

func (g *GameStore) DeactivateTeam(ctx context.Context, id uuid.UUID) error {
	const location = "postgres.GameStore.DeactivateTeam"

	err := g.transaction(ctx, func(q *sqlc.Queries) error {
		n, err := q.DisableGameTeam(ctx, id)

		if err != nil {
			return fmt.Errorf("%s - deactivate game team: %w", location, err)
		}

		if n == 0 {
			return fmt.Errorf("%s - deactivate game team: %w", location, domain.ErrNotFound)
		}

		return nil
	})

	if err != nil {
		return fmt.Errorf("%s - commit team deactivation: %w", location, err)
	}

	return nil
}

func (g *GameStore) CreateTask(ctx context.Context, task domain.Task) (domain.Task, error) {
	const location = "postgres.GameStore.CreateTask"

	err := g.transaction(ctx, func(q *sqlc.Queries) error {
		if err := validateExtraCheckTimeout(ctx, q, task); err != nil {
			return fmt.Errorf("%s - validate extra-check timeout: %w", location, err)
		}

		id, err := q.InsertGameTask(ctx, sqlc.InsertGameTaskParams{
			Name:           new(task.Name),
			Checker:        new(task.Checker),
			EnvPath:        new(task.EnvPath),
			Gets:           new(task.Gets),
			Puts:           new(task.Puts),
			Places:         new(task.Places),
			CheckerTimeout: new(task.CheckerTimeout),
			CheckerType:    new(task.CheckerType),
			GetPeriod:      new(task.GetPeriod),
			DefaultScore:   new(task.DefaultScore),
			Active:         new(task.Active),
		})

		if err != nil {
			return fmt.Errorf("%s - insert game task: %w", location, err)
		}

		task.ID = id

		if err := q.InsertTaskCells(ctx, id); err != nil {
			return fmt.Errorf("%s - initialize task cells: %w", location, err)
		}

		return nil
	})

	if err != nil {
		return task, fmt.Errorf("%s - commit task creation: %w", location, err)
	}

	return task, nil
}

func (g *GameStore) UpdateTask(ctx context.Context, task domain.Task, expectedVersion string) (domain.Task, error) {
	const location = "postgres.GameStore.UpdateTask"

	err := g.transaction(ctx, func(q *sqlc.Queries) error {
		current, err := q.LockGameTaskForEdit(ctx, task.ID)

		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("%s - lock game task for edit: %w", location, domain.ErrNotFound)
		}

		if err != nil {
			return fmt.Errorf("%s - lock game task for edit: %w", location, err)
		}

		currentTask := domainTask(sqlc.ListGameTasksRow(current))

		if currentTask.EditVersion() != expectedVersion {
			return fmt.Errorf("%s - stale task edit version: %w", location, domain.ErrStaleVersion)
		}

		if err := validateExtraCheckTimeout(ctx, q, task); err != nil {
			return fmt.Errorf("%s - validate extra-check timeout: %w", location, err)
		}

		n, err := q.ReplaceGameTask(ctx, sqlc.ReplaceGameTaskParams{
			ID:             task.ID,
			Name:           new(task.Name),
			Checker:        new(task.Checker),
			EnvPath:        new(task.EnvPath),
			Gets:           new(task.Gets),
			Puts:           new(task.Puts),
			Places:         new(task.Places),
			CheckerTimeout: new(task.CheckerTimeout),
			CheckerType:    new(task.CheckerType),
			GetPeriod:      new(task.GetPeriod),
			DefaultScore:   new(task.DefaultScore),
			Active:         new(task.Active),
		})

		if err != nil {
			return fmt.Errorf("%s - replace game task: %w", location, err)
		}

		if n == 0 {
			return fmt.Errorf("%s - replace game task: %w", location, domain.ErrNotFound)
		}

		return nil
	})

	if err != nil {
		return task, fmt.Errorf("%s - commit task update: %w", location, err)
	}

	return task, nil
}

func (g *GameStore) DeactivateTask(ctx context.Context, id uuid.UUID) error {
	const location = "postgres.GameStore.DeactivateTask"

	err := g.transaction(ctx, func(q *sqlc.Queries) error {
		n, err := q.DisableGameTask(ctx, id)

		if err != nil {
			return fmt.Errorf("%s - deactivate game task: %w", location, err)
		}

		if n == 0 {
			return fmt.Errorf("%s - deactivate game task: %w", location, domain.ErrNotFound)
		}

		return nil
	})

	if err != nil {
		return fmt.Errorf("%s - commit task deactivation: %w", location, err)
	}

	return nil
}

func (g *GameStore) SetPublicBoardFreeze(
	ctx context.Context,
	snapshot []byte,
	frozen, manualUnfreeze bool,
	generation *int64,
	at time.Time,
) error {
	const location = "postgres.GameStore.SetPublicBoardFreeze"

	err := g.transaction(ctx, func(q *sqlc.Queries) error {
		if _, err := q.LockSessionForUpdate(ctx); err != nil {
			return fmt.Errorf("%s - lock session: %w", location, err)
		}

		life, err := readLifecycle(ctx, q, false)

		if err != nil {
			return fmt.Errorf("%s - read lifecycle: %w", location, err)
		}

		if generation != nil && *generation != life.Session.Generation {
			return fmt.Errorf("%s - validate session generation: %w", location, &domain.StateError{
				Message: "Game session has changed",
			})
		}

		if frozen && manualUnfreeze && life.Session.PublicBoardManualUnfreeze {
			return nil
		}

		if !frozen {
			if _, err := q.SetPublicBoardFreeze(ctx, sqlc.SetPublicBoardFreezeParams{
				Frozen:         false,
				ManualUnfreeze: true,
				FrozenAt:       pgtype.Timestamptz{},
				Snapshot:       nil,
			}); err != nil {
				return fmt.Errorf("%s - persist public scoreboard unfreeze: %w", location, err)
			}

			return nil
		}

		if _, err := q.SetPublicBoardFreeze(ctx, sqlc.SetPublicBoardFreezeParams{
			Frozen:         frozen,
			ManualUnfreeze: manualUnfreeze,
			FrozenAt:       timestamp(at),
			Snapshot:       snapshot,
		}); err != nil {
			return fmt.Errorf("%s - persist public scoreboard state: %w", location, err)
		}

		return nil
	})

	if err != nil {
		return fmt.Errorf("%s - commit public scoreboard state: %w", location, err)
	}

	return nil
}

func (g *GameStore) ChangeState(
	ctx context.Context,
	action string,
	generation *int64,
	now time.Time,
) error {
	const location = "postgres.GameStore.ChangeState"

	err := g.transaction(ctx, func(q *sqlc.Queries) error {
		if _, err := q.LockSessionForUpdate(ctx); err != nil {
			return fmt.Errorf("%s - lock session for state change: %w", location, err)
		}

		life, err := readLifecycle(ctx, q, false)

		if err != nil {
			return fmt.Errorf("%s - load current game state: %w", location, err)
		}

		if generation != nil && *generation != life.Session.Generation {
			return fmt.Errorf("%s - validate session generation: %w", location, &domain.StateError{
				Message: "Game session has changed",
			})
		}

		switch action {
		case "start", "start_practice", "start_final":
			if err := startGameSession(ctx, q, life, action, now); err != nil {
				return fmt.Errorf("%s - start game: %w", location, err)
			}

			return nil
		case "pause", "resume", "finish":
			if err := changeActiveGameSession(ctx, q, life, action, now); err != nil {
				return fmt.Errorf("%s - change active game state: %w", location, err)
			}

			return nil
		default:
			return fmt.Errorf("%s - validate game action: %w", location, domain.ErrNotFound)
		}
	})

	if err != nil {
		return fmt.Errorf("%s - commit game state change: %w", location, err)
	}

	return nil
}

func startGameSession(
	ctx context.Context,
	q *sqlc.Queries,
	life domain.Lifecycle,
	action string,
	now time.Time,
) error {
	const location = "postgres.startGameSession"

	if !life.Runtime(now).CanStart {
		return fmt.Errorf("%s - validate game start state: %w", location, &domain.StateError{
			Message: "Game cannot be started in its current state",
		})
	}

	early := now.Before(life.Config.StartTime)

	if action == "start_practice" && !early {
		return fmt.Errorf("%s - validate rehearsal start time: %w", location, &domain.StateError{
			Message: "The scheduled start has arrived; rehearsal cannot start",
		})
	}

	params := sqlc.StartGameSessionParams{}

	if action == "start_final" {
		params.FinalStart = timestamp(now)
	} else if early {
		params.PracticeStart = timestamp(now)
	}

	if err := q.StartGameSession(ctx, params); err != nil {
		return fmt.Errorf("%s - start game session: %w", location, err)
	}

	if err := q.SetRunning(ctx, new(true)); err != nil {
		return fmt.Errorf("%s - mark game as running: %w", location, err)
	}

	return nil
}

func changeActiveGameSession(
	ctx context.Context,
	q *sqlc.Queries,
	life domain.Lifecycle,
	action string,
	now time.Time,
) error {
	const location = "postgres.changeActiveGameSession"

	if life.Session.ResetPending {
		return fmt.Errorf("%s - validate reset state: %w", location, &domain.StateError{
			Message: "Rehearsal cleanup is still in progress",
		})
	}

	if life.Finished() {
		if action == "finish" {
			return nil
		}

		return fmt.Errorf("%s - validate game state: %w", location, &domain.StateError{
			Message: "Game has already finished",
		})
	}

	if action == "resume" {
		if err := q.ResumeExtraChecks(ctx, timestamp(now)); err != nil {
			return fmt.Errorf("%s - resume delayed checks: %w", location, err)
		}

		if _, err := q.ResumeSession(ctx, timestamp(now)); err != nil {
			return fmt.Errorf("%s - resume game session: %w", location, err)
		}

		return nil
	}

	if action == "finish" {
		if err := finishGameSession(ctx, q, life); err != nil {
			return fmt.Errorf("%s - finish game: %w", location, err)
		}
	}

	if _, err := q.PauseSession(ctx, timestamp(now)); err != nil {
		return fmt.Errorf("%s - pause game session: %w", location, err)
	}

	return nil
}

func finishGameSession(ctx context.Context, q *sqlc.Queries, life domain.Lifecycle) error {
	const location = "postgres.finishGameSession"

	if life.Config.RealRound < 1 && life.Session.PracticeStart == nil && life.Session.FinalStart == nil {
		return fmt.Errorf("%s - validate game finish state: %w", location, &domain.StateError{
			Message: "Game has not started",
		})
	}

	if err := q.SetRunning(ctx, new(false)); err != nil {
		return fmt.Errorf("%s - stop game: %w", location, err)
	}

	if err := q.CancelUnsentJobs(ctx); err != nil {
		return fmt.Errorf("%s - cancel unsent checker jobs: %w", location, err)
	}

	return nil
}

// SetRoundLimit changes only the configured boundary; it never resumes or resets
// a session. The scheduler applies the new boundary on its next iteration.
func (g *GameStore) SetRoundLimit(ctx context.Context, rounds *int32) error {
	const location = "postgres.GameStore.SetRoundLimit"

	if rounds != nil && *rounds < 1 {
		return fmt.Errorf("%s - validate round limit: %w", location, &domain.StateError{
			Message: "Round limit must be positive",
		})
	}

	rows, err := g.queries.SetGameRoundLimit(ctx, rounds)

	if err != nil {
		return fmt.Errorf("%s - update game round limit: %w", location, err)
	}

	if rows != 1 {
		return fmt.Errorf("%s - update game round limit: %w", location, domain.ErrNotFound)
	}

	return nil
}
