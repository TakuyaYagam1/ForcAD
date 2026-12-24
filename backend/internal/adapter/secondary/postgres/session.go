package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres/sqlc"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/jackc/pgx/v5"
)

func (r *Repository) Get(ctx context.Context) (domain.Session, error) {
	const location = "postgres.Repository.Get"

	row, err := r.queries.GetSession(ctx)

	if err != nil {
		return domain.Session{}, fmt.Errorf("%s - load game session: %w", location, err)
	}

	return domainSession(row), nil
}

func (r *Repository) SetPaused(ctx context.Context, paused bool, at time.Time) (domain.Session, error) {
	const location = "postgres.Repository.SetPaused"

	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})

	if err != nil {
		return domain.Session{}, fmt.Errorf("%s - begin session update transaction: %w", location, err)
	}

	defer rollbackTransaction(ctx, tx)

	queries := r.queries.WithTx(tx)

	if _, err := queries.LockGameForSession(ctx); err != nil {
		return domain.Session{}, fmt.Errorf("%s - lock game for session update: %w", location, err)
	}

	if _, err := queries.LockSessionForUpdate(ctx); err != nil {
		return domain.Session{}, fmt.Errorf("%s - lock session for update: %w", location, err)
	}

	if paused {
		if _, err := queries.PauseSession(ctx, timestamp(at)); err != nil {
			return domain.Session{}, fmt.Errorf("%s - pause session: %w", location, err)
		}
	} else {
		if err := queries.ResumeExtraChecks(ctx, timestamp(at)); err != nil {
			return domain.Session{}, fmt.Errorf("%s - resume delayed checks: %w", location, err)
		}

		if _, err := queries.ResumeSession(ctx, timestamp(at)); err != nil {
			return domain.Session{}, fmt.Errorf("%s - resume session: %w", location, err)
		}
	}

	row, err := queries.GetSession(ctx)

	if err != nil {
		return domain.Session{}, fmt.Errorf("%s - reload updated session: %w", location, err)
	}

	if err := tx.Commit(ctx); err != nil {
		return domain.Session{}, fmt.Errorf("%s - commit session update transaction: %w", location, err)
	}

	return domainSession(row), nil
}

func (r *Repository) SaveSnapshot(ctx context.Context, snapshot domain.RoundSnapshot) error {
	const location = "postgres.Repository.SaveSnapshot"

	if snapshot.Round < 1 || snapshot.RoundStart < 0 {
		return fmt.Errorf("%s - validate completed round snapshot", location)
	}

	body, err := json.Marshal(snapshot)

	if err != nil {
		return fmt.Errorf("%s - encode completed round snapshot: %w", location, err)
	}

	tx, err := r.pool.BeginTx(ctx, pgx.TxOptions{})

	if err != nil {
		return fmt.Errorf("%s - begin snapshot transaction: %w", location, err)
	}

	defer rollbackTransaction(ctx, tx)

	queries := r.queries.WithTx(tx)

	if _, err := queries.LockGameForSession(ctx); err != nil {
		return fmt.Errorf("%s - lock game for snapshot update: %w", location, err)
	}

	if _, err := queries.LockSessionForUpdate(ctx); err != nil {
		return fmt.Errorf("%s - lock session for snapshot update: %w", location, err)
	}

	if _, err := queries.InsertCompletedRoundSnapshot(ctx, sqlc.InsertCompletedRoundSnapshotParams{
		Round:      snapshot.Round,
		RoundStart: float64(snapshot.RoundStart),
		Snapshot:   body,
	}); err != nil {
		return fmt.Errorf("%s - insert completed round snapshot: %w", location, err)
	}

	rows, err := queries.SaveGameSnapshot(ctx, sqlc.SaveGameSnapshotParams{
		SnapshotRound: &snapshot.Round,
		Snapshot:      body,
	})

	if err != nil {
		return fmt.Errorf("%s - update current game snapshot: %w", location, err)
	}

	if rows != 1 {
		return fmt.Errorf("%s - update current game snapshot: %w", location, domain.ErrGameUnavailable)
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("%s - commit snapshot transaction: %w", location, err)
	}

	return nil
}

func domainSession(row sqlc.Gamesession) domain.Session {
	return domain.Session{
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
		Snapshot:                  rawJSON(row.Snapshot),
		PublicBoardFrozen:         row.PublicBoardFrozen,
		PublicBoardManualUnfreeze: row.PublicBoardManualUnfreeze,
		PublicBoardFrozenAt:       nullableTime(row.PublicBoardFrozenAt),
		PublicBoardSnapshot:       rawJSON(row.PublicBoardSnapshot),
	}
}

func (g *GameStore) RoundRollbackPreview(ctx context.Context) (domain.RoundRollbackPreview, error) {
	const location = "postgres.GameStore.RoundRollbackPreview"

	row, err := g.queries.ReadRoundRollbackPreview(ctx)

	if errors.Is(err, pgx.ErrNoRows) {
		return domain.RoundRollbackPreview{}, roundRollbackConflict(location, "rollback preview requires a paused running game")
	}

	if err != nil {
		return domain.RoundRollbackPreview{}, fmt.Errorf("%s - read available recovery rounds: %w", location, err)
	}

	availableRounds := row.AvailableRounds

	if availableRounds == nil {
		availableRounds = []int32{}
	}

	return domain.RoundRollbackPreview{
		Generation:      row.Generation,
		CurrentRound:    row.CurrentRound,
		AvailableRounds: availableRounds,
	}, nil
}

func (g *GameStore) RollbackRound(ctx context.Context, request domain.RoundRollbackRequest) (domain.RuntimeStatus, error) {
	const location = "postgres.GameStore.RollbackRound"

	tx, err := g.pool.Begin(ctx)

	if err != nil {
		return domain.RuntimeStatus{}, fmt.Errorf("%s - begin rollback transaction: %w", location, err)
	}

	defer rollbackTransaction(ctx, tx)

	queries := g.queries.WithTx(tx)
	game, session, err := lockScheduleState(ctx, queries)

	if err != nil {
		return domain.RuntimeStatus{}, fmt.Errorf("%s - lock game and session: %w", location, gameDBError(err))
	}

	if err := validateRoundRollback(ctx, queries, request, game, session); err != nil {
		return domain.RuntimeStatus{}, fmt.Errorf("%s - validate rollback eligibility: %w", location, err)
	}

	checkpoint, err := readRoundRollbackCheckpoint(ctx, queries, request.Round, game.RoundTime)

	if err != nil {
		return domain.RuntimeStatus{}, fmt.Errorf("%s - read checkpoint: %w", location, err)
	}

	if _, err := queries.RestoreRoundTeamTasks(ctx, checkpoint.privateSnapshot); err != nil {
		return domain.RuntimeStatus{}, fmt.Errorf("%s - restore checkpoint team tasks: %w", location, err)
	}

	if err := discardRoundsAfter(ctx, queries, request.Round); err != nil {
		return domain.RuntimeStatus{}, fmt.Errorf("%s - discard canceled rounds: %w", location, err)
	}

	if err := restoreRoundSchedule(ctx, queries, checkpoint); err != nil {
		return domain.RuntimeStatus{}, fmt.Errorf("%s - restore round schedules: %w", location, err)
	}

	if err := restorePausedRound(ctx, queries, request, checkpoint); err != nil {
		return domain.RuntimeStatus{}, fmt.Errorf("%s - restore paused round: %w", location, err)
	}

	life, err := readLifecycle(ctx, queries, false)

	if err != nil {
		return domain.RuntimeStatus{}, fmt.Errorf("%s - read restored runtime status: %w", location, err)
	}

	if err := tx.Commit(ctx); err != nil {
		return domain.RuntimeStatus{}, fmt.Errorf("%s - commit rollback transaction: %w", location, gameDBError(err))
	}

	return life.Runtime(time.Now()), nil
}

func validateRoundRollback(
	ctx context.Context,
	queries *sqlc.Queries,
	request domain.RoundRollbackRequest,
	game sqlc.LockSchedulerGameRow,
	session sqlc.LockSchedulerSessionRow,
) error {
	const location = "postgres.validateRoundRollback"

	if request.Generation != session.Generation || request.CurrentRound != game.RealRound {
		return roundRollbackConflict(location, "game state changed since the rollback preview")
	}

	if !game.GameRunning || !session.PausedAt.Valid || session.ResetPending {
		return roundRollbackConflict(location, "rollback requires a paused running game")
	}

	if request.Round <= 0 || request.Round >= game.RealRound ||
		(game.Rounds != nil && request.Round >= *game.Rounds) {
		return roundRollbackConflict(location, "target round is not an earlier in-limit recovery point")
	}

	blocked, err := queries.HasBlockingRoundRollbackJobs(ctx, request.Round)

	if err != nil {
		return fmt.Errorf("%s - check unfinished checker jobs: %w", location, err)
	}

	if blocked {
		return roundRollbackConflict(location, "unfinished checker jobs must complete before rollback")
	}

	return nil
}

type roundRollbackCheckpoint struct {
	publicSnapshot  []byte
	privateSnapshot []byte
	roundTime       int32
	scheduleCount   int64
}

func readRoundRollbackCheckpoint(
	ctx context.Context,
	queries *sqlc.Queries,
	round int32,
	configuredRoundTime int32,
) (roundRollbackCheckpoint, error) {
	const location = "postgres.readRoundRollbackCheckpoint"

	checkpoint, err := queries.GetRoundRollbackSnapshot(ctx, round)

	if errors.Is(err, pgx.ErrNoRows) {
		return roundRollbackCheckpoint{}, roundRollbackConflict(location, "target round has no scheduler recovery checkpoint")
	}

	if err != nil {
		return roundRollbackCheckpoint{}, fmt.Errorf("%s - load target recovery checkpoint: %w", location, err)
	}

	var recovery struct {
		ScheduleHistory  []json.RawMessage `json:"schedule_history"`
		CurrentRoundTime *int32            `json:"current_round_time"`
	}

	if err := json.Unmarshal(checkpoint.RecoverySnapshot, &recovery); err != nil {
		return roundRollbackCheckpoint{}, fmt.Errorf("%s - decode target recovery checkpoint: %w", location, err)
	}

	var publicSnapshot struct {
		Round int32 `json:"round"`
	}

	if err := json.Unmarshal(checkpoint.Snapshot, &publicSnapshot); err != nil {
		return roundRollbackCheckpoint{}, fmt.Errorf("%s - decode target public snapshot: %w", location, err)
	}

	if publicSnapshot.Round != round {
		return roundRollbackCheckpoint{}, roundRollbackConflict(location, "target recovery checkpoint does not match the requested round")
	}

	roundTime := configuredRoundTime

	if recovery.CurrentRoundTime != nil {
		roundTime = *recovery.CurrentRoundTime
	}

	if roundTime <= 0 {
		return roundRollbackCheckpoint{}, roundRollbackConflict(location, "target recovery checkpoint has an invalid round duration")
	}

	return roundRollbackCheckpoint{
		publicSnapshot:  checkpoint.Snapshot,
		privateSnapshot: checkpoint.RecoverySnapshot,
		roundTime:       roundTime,
		scheduleCount:   int64(len(recovery.ScheduleHistory)),
	}, nil
}

func discardRoundsAfter(ctx context.Context, queries *sqlc.Queries, round int32) error {
	const location = "postgres.discardRoundsAfter"

	if err := queries.DeleteRoundRollbackCaptures(ctx, &round); err != nil {
		return fmt.Errorf("%s - delete captures: %w", location, err)
	}

	if err := queries.DeleteRoundRollbackFlags(ctx, round); err != nil {
		return fmt.Errorf("%s - delete flags: %w", location, err)
	}

	if err := queries.DeleteRoundRollbackJobs(ctx, round); err != nil {
		return fmt.Errorf("%s - delete checker jobs: %w", location, err)
	}

	if err := queries.DeleteRoundRollbackRuns(ctx, round); err != nil {
		return fmt.Errorf("%s - delete dispatch runs: %w", location, err)
	}

	if _, err := queries.CompleteRoundRollbackRuns(ctx, round); err != nil {
		return fmt.Errorf("%s - complete retained dispatch runs: %w", location, err)
	}

	if err := queries.DeleteRoundRollbackTaskLogs(ctx, &round); err != nil {
		return fmt.Errorf("%s - delete task logs: %w", location, err)
	}

	if err := queries.DeleteRoundRollbackCheckerLogs(ctx, round); err != nil {
		return fmt.Errorf("%s - delete checker logs: %w", location, err)
	}

	if err := queries.DeleteRoundRollbackSnapshots(ctx, round); err != nil {
		return fmt.Errorf("%s - delete snapshots: %w", location, err)
	}

	return nil
}

func restoreRoundSchedule(ctx context.Context, queries *sqlc.Queries, checkpoint roundRollbackCheckpoint) error {
	const location = "postgres.restoreRoundSchedule"

	if err := queries.DeleteRoundRollbackScheduleHistory(ctx); err != nil {
		return fmt.Errorf("%s - clear schedule history before restore: %w", location, err)
	}

	restored, err := queries.RestoreRoundRollbackScheduleHistory(ctx, checkpoint.privateSnapshot)

	if err != nil {
		return fmt.Errorf("%s - restore checkpoint schedule history: %w", location, err)
	}

	if restored != checkpoint.scheduleCount {
		return roundRollbackConflict(location, "checkpoint schedule history is incomplete")
	}

	if err := queries.ClearRoundRollbackScheduleCursors(ctx); err != nil {
		return fmt.Errorf("%s - clear round schedule cursors before rebase: %w", location, err)
	}

	if err := queries.RebaseRoundRollbackScheduleCursor(ctx, float64(checkpoint.roundTime)); err != nil {
		return fmt.Errorf("%s - rebase main round schedule: %w", location, err)
	}

	if err := queries.RebaseRoundRollbackBlitzSchedules(ctx); err != nil {
		return fmt.Errorf("%s - rebase blitz side schedules: %w", location, err)
	}

	return nil
}

func restorePausedRound(
	ctx context.Context,
	queries *sqlc.Queries,
	request domain.RoundRollbackRequest,
	checkpoint roundRollbackCheckpoint,
) error {
	const location = "postgres.restorePausedRound"

	if rows, err := queries.SetSchedulerRound(ctx, &request.Round); err != nil {
		return fmt.Errorf("%s - restore game round: %w", location, err)
	} else if rows != 1 {
		return roundRollbackConflict(location, "game round changed during rollback")
	}

	if rows, err := queries.RestoreRoundRollbackSession(ctx, sqlc.RestoreRoundRollbackSessionParams{
		Generation: request.Generation,
		Round:      &request.Round,
		RoundTime:  checkpoint.roundTime,
		Snapshot:   checkpoint.publicSnapshot,
	}); err != nil {
		return fmt.Errorf("%s - restore paused session runtime: %w", location, err)
	} else if rows != 1 {
		return roundRollbackConflict(location, "session changed during rollback")
	}

	return nil
}

func roundRollbackConflict(location, reason string) error {
	return fmt.Errorf("%s - rollback rejected: %w", location, errors.Join(
		domain.ErrRoundRollbackConflict,
		&domain.StateError{
			Message: reason,
		},
	))
}
