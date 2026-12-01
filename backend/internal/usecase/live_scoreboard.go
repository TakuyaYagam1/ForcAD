package usecase

import (
	"context"
	"fmt"
	"time"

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

	data, err := g.repo.LiveScoreboard(sampleCtx)

	if err != nil {
		return fmt.Errorf("%s - read live scoreboard projection: %w", location, err)
	}

	if err := sampleCtx.Err(); err != nil {
		return err
	}

	frame, active := liveScoreboardFrame(data)

	if !active {
		return nil
	}

	if err := publish(sampleCtx, frame); err != nil {
		return fmt.Errorf("%s - publish live frame: %w", location, err)
	}

	return nil
}

func liveScoreboardFrame(data domain.LiveScoreboardData) (domain.LiveScoreboardFrame, bool) {
	if !data.GameRunning || data.ResetPending ||
		data.Round <= 0 || data.Generation < 0 || data.Generation > maxSafeJSONInteger {
		return domain.LiveScoreboardFrame{}, false
	}

	teamTasks := data.TeamTasks

	if teamTasks == nil {
		teamTasks = []domain.LiveScoreboardCell{}
	}

	return domain.LiveScoreboardFrame{
		Generation: data.Generation,
		Round:      data.Round,
		TeamTasks:  teamTasks,
	}, true
}
