package v1

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"testing"
	"time"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/config"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/prometheus/client_golang/prometheus"
)

type eventServiceFixture struct {
	events               []domain.Event
	after                string
	firstBloodGeneration int64
	title                string
	markdown             string
	author               string
	announceErr          error
}

func (s *eventServiceFixture) List(_ context.Context, after string) ([]domain.Event, error) {
	s.after = after
	return s.events, nil
}

func (s *eventServiceFixture) FirstBlood(_ context.Context, generation int64) ([]domain.Event, error) {
	s.firstBloodGeneration = generation
	return s.events, nil
}

func (s *eventServiceFixture) Announce(
	_ context.Context,
	title, markdown, author string,
) (domain.Event, error) {
	s.title, s.markdown, s.author = title, markdown, author

	if s.announceErr != nil {
		return domain.Event{}, s.announceErr
	}

	return domain.Event{
		ID:        domain.AnnouncementEventID(uuid.MustParse("01912345-6789-7000-8000-000000000009")),
		Kind:      domain.EventAdminMessage,
		CreatedAt: time.Date(2026, 10, 28, 12, 0, 0, 0, time.UTC),
		Title:     &s.title,
		Markdown:  &s.markdown,
		Author:    &s.author,
	}, nil
}

func TestPublicEventsAndAdminAnnouncementRoute(t *testing.T) {
	attacker, victim, task := httpTeamID, uuid.MustParse("01912345-6789-7000-8000-000000000003"), httpTaskID
	attackerName, victimName, taskName := "Red", "Blue", "Web"
	delta, flagRound, captureRound := 12.5, int32(7), int32(9)
	events := &eventServiceFixture{
		events: []domain.Event{{
			ID:            domain.FlagEventID(uuid.MustParse("01912345-6789-7000-8000-000000000004"), attacker),
			Kind:          domain.EventFlagStolen,
			CreatedAt:     time.Date(2026, 10, 28, 11, 59, 0, 0, time.UTC),
			AttackerID:    &attacker,
			AttackerName:  &attackerName,
			AttackerDelta: &delta,
			VictimID:      &victim,
			VictimName:    &victimName,
			TaskID:        &task,
			TaskName:      &taskName,
			FlagRound:     &flagRound,
			CaptureRound:  &captureRound,
		}, {
			ID:        domain.FlagEventID(uuid.MustParse("01912345-6789-7000-8000-000000000005"), attacker),
			Kind:      domain.EventFlagStolen,
			CreatedAt: time.Date(2026, 10, 28, 11, 58, 0, 0, time.UTC),
			FlagRound: &flagRound,
		}},
	}
	cfg := config.Config{
		Role:            "api",
		HTTPMaxInflight: 1,
		RequestTimeout:  time.Second,
	}
	noop := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	router, err := NewRouter(cfg, NewHandler(&testGame{}, testAuth{}, &testFlags{}, events), noop, noop, prometheus.NewRegistry(), testLimiter{}, slog.New(slog.DiscardHandler))

	if err != nil {
		t.Fatal(err)
	}

	feed := performRequest(router, http.MethodGet, "/api/v1/client/events/", "", nil)

	if feed.Code != http.StatusOK || events.after != "" {
		t.Fatalf("public event feed: status=%d after=%q body=%s", feed.Code, events.after, feed.Body.String())
	}

	for _, publicField := range []string{`"kind":"flag_stolen"`, attacker.String(), victim.String(), task.String(), `"attacker_delta":12.5`, `"flag_round":7`, `"capture_round":9`} {
		if !strings.Contains(feed.Body.String(), publicField) {
			t.Errorf("public event response lacks %s: %s", publicField, feed.Body.String())
		}
	}

	if strings.Contains(feed.Body.String(), `"round":`) {
		t.Errorf("public event response contains retired round field: %s", feed.Body.String())
	}

	if strings.Count(feed.Body.String(), `"flag_round":`) != 2 ||
		strings.Count(feed.Body.String(), `"capture_round":`) != 1 {
		t.Errorf("public event response did not omit missing capture round: %s", feed.Body.String())
	}

	for _, privateField := range []string{"flag_value", "private_data", "private_message", "SECRET-FLAG"} {
		if strings.Contains(feed.Body.String(), privateField) {
			t.Errorf("public event response contains private field %q: %s", privateField, feed.Body.String())
		}
	}

	firstBlood := performRequest(router, http.MethodGet, "/api/v1/client/first-blood/", "", nil)

	if firstBlood.Code != http.StatusOK || events.firstBloodGeneration != 1 {
		t.Fatalf("first-blood response: status=%d generation=%d body=%s", firstBlood.Code, events.firstBloodGeneration, firstBlood.Body.String())
	}

	for _, publicField := range []string{`"kind":"flag_stolen"`, attacker.String(), victim.String(), task.String(), `"attacker_delta":12.5`, `"flag_round":7`, `"capture_round":9`} {
		if !strings.Contains(firstBlood.Body.String(), publicField) {
			t.Errorf("first-blood response lacks %s: %s", publicField, firstBlood.Body.String())
		}
	}

	if strings.Contains(firstBlood.Body.String(), `"round":`) {
		t.Errorf("first-blood response contains retired round field: %s", firstBlood.Body.String())
	}

	for _, privateField := range []string{`"flag_value"`, `"private_flag_data"`, `"private_message"`, `"token"`, "secret-team-token", "private-data"} {
		if strings.Contains(firstBlood.Body.String(), privateField) {
			t.Errorf("first-blood response contains private field %q: %s", privateField, firstBlood.Body.String())
		}
	}

	page := performRequest(router, http.MethodGet, "/api/v1/client/events/?after=cursor-id", "", nil)

	if page.Code != http.StatusOK || events.after != "cursor-id" {
		t.Fatalf("event cursor: status=%d after=%q body=%s", page.Code, events.after, page.Body.String())
	}

	body := `{"title":"Round update","markdown":"Starts soon."}`

	if response := performRequest(router, http.MethodPost, "/api/v1/admin/events/", body, nil); response.Code != http.StatusForbidden {
		t.Fatalf("anonymous announcement: %d %s", response.Code, response.Body.String())
	}

	created := performRequest(router, http.MethodPost, "/api/v1/admin/events/", body, map[string]string{
		"Cookie":       "session=valid",
		"X-CSRF-Token": strings.Repeat("c", 64),
	})

	if created.Code != http.StatusCreated {
		t.Fatalf("admin announcement: %d %s", created.Code, created.Body.String())
	}

	if events.title != "Round update" || events.markdown != "Starts soon." || events.author != "admin" {
		t.Fatalf("announcement inputs title=%q markdown=%q author=%q", events.title, events.markdown, events.author)
	}

	if !strings.Contains(created.Body.String(), `"kind":"admin_message"`) || !strings.Contains(created.Body.String(), `"author":"admin"`) {
		t.Fatalf("announcement response is incomplete: %s", created.Body.String())
	}

	if strings.Contains(created.Body.String(), `"flag_round":`) ||
		strings.Contains(created.Body.String(), `"capture_round":`) ||
		strings.Contains(created.Body.String(), `"round":`) {
		t.Errorf("admin announcement contains flag round fields: %s", created.Body.String())
	}
}
