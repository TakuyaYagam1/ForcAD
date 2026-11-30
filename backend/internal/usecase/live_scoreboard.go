package usecase

import (
	"context"
	"fmt"
	"time"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

const (
	liveScoreboardSampleInterval = time.Second
	liveScoreboardSampleTimeout  = 900 * time.Millisecond
	maxSafeJSONInteger           = int64(1<<53 - 1)
)

func (g *Game) RunLiveScoreboard(ctx context.Context, trySample func(context.Context) (bool, error), publish func(context.Context, domain.LiveScoreboardFrame) error) {
	ticker := time.NewTicker(liveScoreboardSampleInterval)

	defer ticker.Stop()

	g.runLiveScoreboard(ctx, ticker.C, trySample, publish)
}

func (g *Game) runLiveScoreboard(
	ctx context.Context,
	ticks <-chan time.Time,
	trySample func(context.Context) (bool, error),
	publish func(context.Context, domain.LiveScoreboardFrame) error,
) {
	for {
		if ctx.Err() != nil {
			return
		}

		if err := g.sampleLiveScoreboard(ctx, trySample, publish); err != nil && ctx.Err() == nil {
			if g.logger != nil {
				g.logger.Warn("live scoreboard sample unavailable", "error", err)
			}
		}

		select {
		case <-ctx.Done():
			return
		case _, ok := <-ticks:
			if !ok {
				return
			}
		}
	}
}

func (g *Game) sampleLiveScoreboard(ctx context.Context, trySample func(context.Context) (bool, error), publish func(context.Context, domain.LiveScoreboardFrame) error) error {
	const location = "usecase.Game.sampleLiveScoreboard"

	sampleCtx, cancel := context.WithTimeout(ctx, liveScoreboardSampleTimeout)

	defer cancel()

	allowed, err := trySample(sampleCtx)

	if err != nil {
		return fmt.Errorf("%s - acquire sample permit: %w", location, err)
	}

	if !allowed {
		return nil
	}

	if err := sampleCtx.Err(); err != nil {
		return err
	}

	board, err := g.repo.Board(sampleCtx)

	if err != nil {
		return fmt.Errorf("%s - read committed board: %w", location, err)
	}

	if err := sampleCtx.Err(); err != nil {
		return err
	}

	frame, active := liveScoreboardFrame(board, time.Now())

	if !active {
		return nil
	}

	if err := publish(sampleCtx, frame); err != nil {
		return fmt.Errorf("%s - publish live frame: %w", location, err)
	}

	return nil
}

func liveScoreboardFrame(board domain.BoardData, now time.Time) (domain.LiveScoreboardFrame, bool) {
	runtime := board.Lifecycle.Runtime(now)

	if !board.Lifecycle.Config.GameRunning || runtime.ResetPending ||
		runtime.Round <= 0 || runtime.Generation < 0 || runtime.Generation > maxSafeJSONInteger {
		return domain.LiveScoreboardFrame{}, false
	}

	players := make(map[uuid.UUID]struct{}, len(board.Teams))

	for _, team := range board.Teams {
		if team.Active && team.Public().Kind == domain.TeamKindPlayer {
			players[team.ID] = struct{}{}
		}
	}

	tasks := make(map[uuid.UUID]struct{}, len(board.Tasks))

	for _, task := range board.Tasks {
		if task.Active {
			tasks[task.ID] = struct{}{}
		}
	}

	cellCapacity := min(len(board.Cells), len(players)*len(tasks))

	frame := domain.LiveScoreboardFrame{
		Generation: runtime.Generation,
		Round:      runtime.Round,
		TeamTasks:  make([]domain.LiveScoreboardCell, 0, cellCapacity),
	}

	for _, cell := range board.Cells {
		if _, ok := players[cell.TeamID]; !ok {
			continue
		}

		if _, ok := tasks[cell.TaskID]; !ok {
			continue
		}

		frame.TeamTasks = append(frame.TeamTasks, domain.LiveScoreboardCell{
			TeamID:       cell.TeamID,
			TaskID:       cell.TaskID,
			Score:        cell.Score,
			Checks:       cell.Checks,
			ChecksPassed: cell.ChecksPassed,
			Stolen:       cell.Stolen,
			Lost:         cell.Lost,
			Status:       cell.Status,
		})
	}

	return frame, true
}
