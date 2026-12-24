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

func TestResetLiveScoreboardClearsLocalState(t *testing.T) {
	events := New(nil, slog.New(slog.DiscardHandler))
	events.live.mu.Lock()
	events.live.latest = []byte("old")
	events.live.revision = 42
	events.live.hasFingerprint = true
	events.live.pending = true
	events.live.lastAttemptAt = time.Now()
	events.live.mu.Unlock()

	if err := events.ResetLiveScoreboard(t.Context()); err != nil {
		t.Fatal(err)
	}

	events.live.mu.Lock()

	defer events.live.mu.Unlock()

	latestLength := len(events.live.latest)
	revision := events.live.revision
	hasFingerprint := events.live.hasFingerprint
	pending := events.live.pending
	lastAttemptAt := events.live.lastAttemptAt

	if latestLength != 0 || revision != 0 || hasFingerprint ||
		pending || !lastAttemptAt.IsZero() {
		t.Fatalf(
			"live state was not cleared: latest=%d revision=%d fingerprint=%t pending=%t last_attempt=%s",
			latestLength, revision, hasFingerprint, pending, lastAttemptAt,
		)
	}
}
