package websocket

import (
	"context"
	"log/slog"
	"testing"
	"time"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestPublishLiveScoreboardRetriesAfterLocalBroadcastFailure(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	events := New(nil, slog.New(slog.DiscardHandler))
	runDone := make(chan struct{})

	go func() {
		defer close(runDone)

		events.Run(ctx)
	}()

	cancel()
	<-runDone

	frame := domain.LiveScoreboardFrame{
		Generation: 1,
		Round:      1,
		TeamTasks:  []domain.LiveScoreboardCell{},
	}

	if err := events.PublishLiveScoreboard(t.Context(), frame); err == nil {
		t.Fatal("publish succeeded after the event hub stopped")
	}

	events.live.mu.Lock()

	if !events.live.pending {
		events.live.mu.Unlock()
		t.Fatal("failed publish was marked as complete")
	}

	events.live.lastAttemptAt = time.Time{}
	events.live.mu.Unlock()

	if err := events.PublishLiveScoreboard(t.Context(), frame); err == nil {
		t.Fatal("unchanged frame was not retried after local broadcast failure")
	}
}
