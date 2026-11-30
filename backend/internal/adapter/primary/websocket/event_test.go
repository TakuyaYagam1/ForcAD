package websocket

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/coder/websocket"
)

func waitSubscriber(t *testing.T, e *Events) {
	t.Helper()
	deadline := time.NewTimer(2 * time.Second)

	defer deadline.Stop()

	tick := time.NewTicker(time.Millisecond)

	defer tick.Stop()

	for e.hub.SubscriberCount() == 0 {
		select {
		case <-deadline.C:
			t.Fatal("WebSocket subscriber did not register")
		case <-tick.C:
		}
	}
}

func TestPublicEventsAndShutdown(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())

	defer cancel()

	events := New(nil, slog.New(slog.DiscardHandler))
	done := make(chan struct{})

	go func() {
		defer close(done)

		events.Run(ctx)
	}()

	server := httptest.NewServer(events)

	defer server.Close()

	bounded, stop := context.WithTimeout(context.Background(), 3*time.Second)

	defer stop()

	//nolint:bodyclose // websocket.Dial owns the handshake response body.
	client, _, err := websocket.Dial(bounded, "ws"+strings.TrimPrefix(server.URL, "http"), nil)

	if err != nil {
		t.Fatal(err)
	}

	defer client.CloseNow()

	waitSubscriber(t, events)

	if err := events.Publish(bounded, "flag_stolen", map[string]any{
		"data": map[string]int{
			"attacker_id": 1,
		},
	}); err != nil {
		t.Fatal(err)
	}

	_, data, err := client.Read(bounded)

	if err != nil {
		t.Fatal(err)
	}

	var envelope struct {
		Type      string          `json:"type"`
		Payload   json.RawMessage `json:"payload"`
		Timestamp time.Time       `json:"timestamp"`
	}

	if err := json.Unmarshal(data, &envelope); err != nil || envelope.Type != "flag_stolen" || envelope.Timestamp.IsZero() {
		t.Fatalf("invalid event: %s %v", data, err)
	}

	cancel()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("hub did not stop")
	}
}

func TestPublishPreservesMarshalErrorWithContext(t *testing.T) {
	events := New(nil, slog.New(slog.DiscardHandler))
	err := events.Publish(context.Background(), "invalid", make(chan int))

	var unsupported *json.UnsupportedTypeError

	if !errors.As(err, &unsupported) || !strings.HasPrefix(err.Error(), "websocket.Events.Publish - ") {
		t.Fatalf("Publish() error = %v, want contextual marshal error", err)
	}
}

func TestCrossOriginWebSocketRejected(t *testing.T) {
	events := New(nil, slog.New(slog.DiscardHandler))
	server := httptest.NewServer(events)

	defer server.Close()

	ctx, cancel := context.WithTimeout(context.Background(), time.Second)

	defer cancel()

	//nolint:bodyclose // websocket.Dial owns the handshake response body.
	client, response, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), &websocket.DialOptions{
		HTTPHeader: http.Header{
			"Origin": []string{"https://other.example"},
		},
	})

	if client != nil {
		_ = client.CloseNow()
	}

	if err == nil || response == nil || response.StatusCode != http.StatusForbidden {
		t.Fatalf("cross origin accepted: %v %v", response, err)
	}
}

func TestPublicEventBatch(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)

	defer cancel()

	events := New(nil, slog.New(slog.DiscardHandler))
	done := make(chan struct{})

	go func() {
		defer close(done)

		events.Run(ctx)
	}()

	defer func() {
		cancel()
		<-done
	}()

	server := httptest.NewServer(events)

	defer server.Close()

	//nolint:bodyclose // websocket.Dial owns the handshake response body.
	client, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), nil)

	if err != nil {
		t.Fatal(err)
	}

	defer client.CloseNow()

	waitSubscriber(t, events)

	const batchSize = 100

	for batch := range 10 {
		for index := range batchSize {
			if err := events.Publish(ctx, "flag_stolen", map[string]int{
				"sequence": batch*batchSize + index,
			}); err != nil {
				t.Fatal(err)
			}
		}

		for index := range batchSize {
			_, data, err := client.Read(ctx)

			if err != nil {
				t.Fatalf("ordinary flag batch disconnected reader: %v; drops=%d", err, events.SlowClientDrops())
			}

			var event struct {
				Payload struct {
					Sequence int `json:"sequence"`
				} `json:"payload"`
			}

			if err := json.Unmarshal(data, &event); err != nil {
				t.Fatal(err)
			}

			if event.Payload.Sequence != batch*batchSize+index {
				t.Fatal("event lost or reordered")
			}
		}
	}

	if events.SlowClientDrops() != 0 {
		t.Fatal("ordinary flag batch treated as a slow consumer")
	}
}

func TestLiveScoreboardReconnectingClientGetsNewestCachedFrame(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)

	defer cancel()

	events := New(nil, slog.New(slog.DiscardHandler))
	runDone := make(chan struct{})

	go func() {
		defer close(runDone)

		events.Run(ctx)
	}()

	defer func() {
		cancel()
		<-runDone
	}()

	server := httptest.NewServer(events)

	defer server.Close()

	dial := func() *websocket.Conn {
		t.Helper()
		//nolint:bodyclose // websocket.Dial owns the handshake response body.
		client, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), nil)

		if err != nil {
			t.Fatal(err)
		}

		waitSubscriber(t, events)
		return client
	}

	readRevision := func(client *websocket.Conn) uint64 {
		t.Helper()
		_, data, err := client.Read(ctx)

		if err != nil {
			t.Fatal(err)
		}

		var event struct {
			Type    string `json:"type"`
			Payload struct {
				Data struct {
					Revision uint64 `json:"revision"`
				} `json:"data"`
			} `json:"payload"`
		}

		if err := json.Unmarshal(data, &event); err != nil {
			t.Fatal(err)
		}

		if event.Type != "live_scoreboard" {
			t.Fatalf("reconnected event type=%q, want live_scoreboard", event.Type)
		}

		return event.Payload.Data.Revision
	}

	if !events.acceptLiveScoreboard(outboxLiveScoreboard(1)) {
		t.Fatal("initial live frame was not cached")
	}

	first := dial()

	defer first.CloseNow()

	if got := readRevision(first); got != 1 {
		t.Fatalf("initial frame revision=%d, want 1", got)
	}

	_ = first.CloseNow()

	if !events.acceptLiveScoreboard(outboxLiveScoreboard(2)) {
		t.Fatal("newer live frame was not cached")
	}

	if events.acceptLiveScoreboard(outboxLiveScoreboard(1)) {
		t.Fatal("regressive live frame replaced the cached frame")
	}

	reconnected := dial()

	defer reconnected.CloseNow()

	if got := readRevision(reconnected); got != 2 {
		t.Fatalf("reconnected frame revision=%d, want 2", got)
	}
}

func TestTryLiveScoreboardSampleWithoutRedis(t *testing.T) {
	events := New(nil, slog.New(slog.DiscardHandler))
	allowed, err := events.TryLiveScoreboardSample(t.Context())

	if err != nil || !allowed {
		t.Fatalf("TryLiveScoreboardSample() = %t, %v; want true, nil", allowed, err)
	}
}

func TestPublishLiveScoreboardStampsRevisionAndUsesDataEnvelope(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)

	defer cancel()

	events := New(nil, slog.New(slog.DiscardHandler))
	runDone := make(chan struct{})

	go func() {
		defer close(runDone)

		events.Run(ctx)
	}()

	defer func() {
		cancel()
		<-runDone
	}()

	server := httptest.NewServer(events)

	defer server.Close()

	//nolint:bodyclose // websocket.Dial owns the handshake response body.
	client, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), nil)

	if err != nil {
		t.Fatal(err)
	}

	defer client.CloseNow()

	waitSubscriber(t, events)

	frame := domain.LiveScoreboardFrame{
		Generation: 17,
		Round:      1,
		TeamTasks:  []domain.LiveScoreboardCell{},
	}

	if err := events.PublishLiveScoreboard(ctx, frame); err != nil {
		t.Fatal(err)
	}

	_, data, err := client.Read(ctx)

	if err != nil {
		t.Fatal(err)
	}

	var event struct {
		Type    string `json:"type"`
		Payload struct {
			Data domain.LiveScoreboardFrame `json:"data"`
		} `json:"payload"`
	}

	if err := json.Unmarshal(data, &event); err != nil {
		t.Fatal(err)
	}

	got := event.Payload.Data

	if event.Type != "live_scoreboard" || got.Generation != frame.Generation ||
		got.Round != frame.Round || got.Revision <= 0 || got.TeamTasks == nil {
		t.Fatalf("live event type=%q frame=%+v; want stamped frame in payload.data", event.Type, got)
	}

	if err := events.PublishLiveScoreboard(ctx, frame); err != nil {
		t.Fatal(err)
	}

	for sequence := 1; sequence <= 2; sequence++ {
		if err := events.Publish(ctx, "flag_stolen", map[string]int{
			"sequence": sequence,
		}); err != nil {
			t.Fatal(err)
		}
	}

	for expected := 1; expected <= 2; expected++ {
		_, data, err := client.Read(ctx)

		if err != nil {
			t.Fatal(err)
		}

		var event struct {
			Type    string `json:"type"`
			Payload struct {
				Sequence int `json:"sequence"`
			} `json:"payload"`
		}

		if err := json.Unmarshal(data, &event); err != nil {
			t.Fatal(err)
		}

		if event.Type != "flag_stolen" || event.Payload.Sequence != expected {
			t.Fatalf("duplicate live frame displaced flag %d: type=%q sequence=%d", expected, event.Type, event.Payload.Sequence)
		}
	}
}
