package v1

import (
	"context"
	"encoding/json"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/TakuyaYagam1/ForcAD/config"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/prometheus/client_golang/prometheus"
)

type rulesTestGame struct {
	*testGame

	lifecycle       domain.Lifecycle
	tasks           []domain.Task
	requestedActive bool
}

func (g *rulesTestGame) Lifecycle(context.Context) (domain.Lifecycle, error) {
	return g.lifecycle, nil
}

func (g *rulesTestGame) Tasks(_ context.Context, active bool) ([]domain.Task, error) {
	g.requestedActive = active

	result := make([]domain.Task, 0, len(g.tasks))

	for _, task := range g.tasks {
		if !active || task.Active {
			result = append(result, task)
		}
	}

	return result, nil
}

func rulesTestLifecycle(phase string, inflation bool) domain.Lifecycle {
	started := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	paused := started.Add(time.Minute)
	currentRoundTime := int32(90)
	config := domain.GameConfig{
		ID:               1,
		FlagLifetime:     5,
		GameHardness:     10,
		Inflation:        inflation,
		VolgaAttacksMode: false,
		RoundTime:        120,
		ExtraChecks:      3,
		Mode:             "classic",
		Timezone:         "UTC",
		StartTime:        started,
		RealRound:        4,
	}
	lifecycle := domain.Lifecycle{
		Config: config,
		Session: domain.Session{
			Generation:       7,
			FinalStart:       &started,
			RoundStartedAt:   &started,
			CurrentRoundTime: &currentRoundTime,
		},
	}

	switch phase {
	case "waiting":
		lifecycle.Config.GameRunning = false
		lifecycle.Config.RealRound = 0
		lifecycle.Session.FinalStart = nil
	case "running":
		lifecycle.Config.GameRunning = true
	case "paused":
		lifecycle.Config.GameRunning = true
		lifecycle.Session.PausedAt = &paused
	case "finished":
		lifecycle.Config.GameRunning = false
	}

	return lifecycle
}

func rulesTestRouter(t *testing.T, cfg config.Config, game GameService) http.Handler {
	t.Helper()

	cfg.HTTPMaxInflight = 8
	cfg.RequestTimeout = time.Second
	noop := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})

	router, err := NewRouter(
		cfg,
		NewHandler(game, nil, nil, nil),
		noop,
		noop,
		prometheus.NewRegistry(),
		testLimiter{},
		slog.New(slog.DiscardHandler),
	)

	if err != nil {
		t.Fatal(err)
	}

	return router
}

func rulesTestConfig(role string) config.Config {
	return config.Config{
		Role:      role,
		FlagRate:  17,
		FlagBurst: 29,
	}
}

func requestGameRules(router http.Handler, accept string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodGet, "/api/v1/rules", nil)

	if accept != "" {
		request.Header.Set("Accept", accept)
	}

	response := httptest.NewRecorder()
	router.ServeHTTP(response, request)

	return response
}

type rulesResponse struct {
	Config struct {
		RoundTime int32 `json:"round_time"`
	} `json:"config"`
	Runtime struct {
		Phase     string `json:"phase"`
		RoundTime int32  `json:"round_time"`
	} `json:"runtime"`
	ExtraChecks int32 `json:"extra_checks"`
	Services    []struct {
		Name      string `json:"name"`
		InitialFP int32  `json:"initial_fp"`
	} `json:"services"`
	Limits struct {
		MaxBatchSize      int32  `json:"max_batch_size"`
		TeamFlagRate      int32  `json:"team_flag_rate"`
		TeamFlagBurst     int32  `json:"team_flag_burst"`
		IPRequestRate     *int32 `json:"ip_request_rate"`
		GlobalRequestRate *int32 `json:"global_request_rate"`
	} `json:"limits"`
	ScoringExamples []struct {
		AttackerFP int32   `json:"attacker_fp"`
		VictimFP   int32   `json:"victim_fp"`
		GainFP     float64 `json:"gain_fp"`
		LossFP     float64 `json:"loss_fp"`
	} `json:"scoring_examples"`
}

func decodeRulesResponse(t *testing.T, response *httptest.ResponseRecorder) rulesResponse {
	t.Helper()

	var result rulesResponse

	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode rules response: %v; body: %s", err, response.Body.String())
	}

	return result
}

func TestGetGameRulesUsesPersistedLifecycleAndActiveTaskScores(t *testing.T) {
	game := &rulesTestGame{
		testGame:  &testGame{},
		lifecycle: rulesTestLifecycle("running", false),
		tasks: []domain.Task{
			{
				Name:         "service-one",
				DefaultScore: 1777,
				Active:       true,
				Checker:      "private-checker",
				EnvPath:      "/private/env",
			},
			{
				Name:         "service-two",
				DefaultScore: 10,
				Active:       true,
			},
			{
				Name:         "retired-service",
				DefaultScore: 999,
				Active:       false,
			},
		},
	}
	cfg := rulesTestConfig("api")
	ipRate, globalRate := 123, 456
	cfg.ProxyFlagIPRequestRate = &ipRate
	cfg.ProxyFlagGlobalRequestRate = &globalRate

	response := requestGameRules(rulesTestRouter(t, cfg, game), "application/json")

	if response.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/rules status = %d, want 200: %s", response.Code, response.Body.String())
	}

	result := decodeRulesResponse(t, response)

	if result.Config.RoundTime != 120 || result.Runtime.RoundTime != 90 {
		t.Fatalf("configured/current round durations = %d/%d, want 120/90", result.Config.RoundTime, result.Runtime.RoundTime)
	}

	if result.Runtime.Phase != "running" || result.ExtraChecks != 3 {
		t.Fatalf("runtime/extra checks = %q/%d, want running/3", result.Runtime.Phase, result.ExtraChecks)
	}

	if !game.requestedActive {
		t.Fatal("rules endpoint did not request active tasks")
	}

	if len(result.Services) != 2 || result.Services[0].Name != "service-one" || result.Services[0].InitialFP != 1777 ||
		result.Services[1].Name != "service-two" || result.Services[1].InitialFP != 10 {
		t.Fatalf("active service scores = %+v", result.Services)
	}

	if strings.Contains(response.Body.String(), "private-checker") || strings.Contains(response.Body.String(), "/private/env") ||
		strings.Contains(response.Body.String(), "retired-service") {
		t.Fatalf("rules response exposed private or inactive task data: %s", response.Body.String())
	}

	if result.Limits.MaxBatchSize != 100 || result.Limits.TeamFlagRate != 17 || result.Limits.TeamFlagBurst != 29 ||
		result.Limits.IPRequestRate == nil || *result.Limits.IPRequestRate != 123 ||
		result.Limits.GlobalRequestRate == nil || *result.Limits.GlobalRequestRate != 456 {
		t.Fatalf("configured submission limits = %+v", result.Limits)
	}

	if len(result.ScoringExamples) != 2 ||
		result.ScoringExamples[0].AttackerFP != 2500 || result.ScoringExamples[0].VictimFP != 2500 ||
		math.Abs(result.ScoringExamples[0].GainFP-79.0569415) > 1e-6 ||
		math.Abs(result.ScoringExamples[0].LossFP-79.0569415) > 1e-6 ||
		result.ScoringExamples[1].AttackerFP != 10 || result.ScoringExamples[1].VictimFP != 10 ||
		result.ScoringExamples[1].GainFP != 10 || result.ScoringExamples[1].LossFP != 10 {
		t.Fatalf("scoring examples = %+v", result.ScoringExamples)
	}

	if got := response.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}

	if got := response.Header().Get("Vary"); !strings.Contains(strings.ToLower(got), "accept") {
		t.Errorf("Vary = %q, want Accept", got)
	}

	game.lifecycle.Config.RoundTime = 240
	updated := decodeRulesResponse(t, requestGameRules(rulesTestRouter(t, cfg, game), "application/json"))

	if updated.Config.RoundTime != 240 {
		t.Errorf("updated persisted round time = %d, want 240", updated.Config.RoundTime)
	}
}

func TestGameRulesScoringExamplesUsePersistedInflation(t *testing.T) {
	game := &rulesTestGame{
		testGame:  &testGame{},
		lifecycle: rulesTestLifecycle("running", true),
	}
	response := requestGameRules(rulesTestRouter(t, rulesTestConfig("api"), game), "application/json")

	if response.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/rules status = %d, want 200: %s", response.Code, response.Body.String())
	}

	result := decodeRulesResponse(t, response)

	if len(result.ScoringExamples) != 2 ||
		math.Abs(result.ScoringExamples[1].GainFP-79.0569415) > 1e-6 ||
		result.ScoringExamples[1].LossFP != 10 {
		t.Fatalf("inflated low-balance example = %+v, want gain ≈ 79.05694 and loss 10", result.ScoringExamples)
	}
}

func TestGameRulesNegotiationRedirectsOnlyHTMLNavigation(t *testing.T) {
	game := &rulesTestGame{
		testGame:  &testGame{},
		lifecycle: rulesTestLifecycle("running", false),
	}
	router := rulesTestRouter(t, rulesTestConfig("api"), game)

	for _, test := range []struct {
		name         string
		accept       string
		wantStatus   int
		wantLocation string
	}{
		{
			name:         "browser html",
			accept:       "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
			wantStatus:   http.StatusFound,
			wantLocation: "/rules",
		},
		{
			name:         "html only",
			accept:       "text/html",
			wantStatus:   http.StatusFound,
			wantLocation: "/rules",
		},
		{
			name:       "generic wildcard",
			accept:     "*/*",
			wantStatus: http.StatusOK,
		},
		{
			name:       "json",
			accept:     "application/json",
			wantStatus: http.StatusOK,
		},
		{
			name:       "default accept",
			wantStatus: http.StatusOK,
		},
		{
			name:       "json preferred",
			accept:     "application/json,text/html;q=0.5",
			wantStatus: http.StatusOK,
		},
		{
			name:       "html disabled",
			accept:     "text/html;q=0,*/*",
			wantStatus: http.StatusOK,
		},
		{
			name:       "invalid quality",
			accept:     "text/html;q=NaN",
			wantStatus: http.StatusOK,
		},
		{
			name:       "wildcard preferred",
			accept:     "text/html;q=0.4,*/*;q=0.9",
			wantStatus: http.StatusOK,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			response := requestGameRules(router, test.accept)

			if response.Code != test.wantStatus {
				t.Fatalf("status = %d, want %d: %s", response.Code, test.wantStatus, response.Body.String())
			}

			if got := response.Header().Get("Location"); got != test.wantLocation {
				t.Errorf("Location = %q, want %q", got, test.wantLocation)
			}

			if got := response.Header().Get("Cache-Control"); got != "no-store" {
				t.Errorf("Cache-Control = %q, want no-store", got)
			}

			if got := response.Header().Get("Vary"); !strings.Contains(strings.ToLower(got), "accept") {
				t.Errorf("Vary = %q, want Accept", got)
			}
		})
	}
}

func TestGameRulesProxyRatesRemainUnknownWhenNotProjected(t *testing.T) {
	game := &rulesTestGame{
		testGame:  &testGame{},
		lifecycle: rulesTestLifecycle("running", false),
	}
	response := requestGameRules(rulesTestRouter(t, rulesTestConfig("api"), game), "application/json")

	if response.Code != http.StatusOK {
		t.Fatalf("GET /api/v1/rules status = %d, want 200: %s", response.Code, response.Body.String())
	}

	result := decodeRulesResponse(t, response)

	if result.Limits.IPRequestRate != nil || result.Limits.GlobalRequestRate != nil {
		t.Fatalf("unconfigured proxy limits were reported: %+v", result.Limits)
	}

	var body map[string]json.RawMessage

	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}

	var limits map[string]json.RawMessage

	if err := json.Unmarshal(body["limits"], &limits); err != nil {
		t.Fatal(err)
	}

	if string(limits["ip_request_rate"]) != "null" || string(limits["global_request_rate"]) != "null" {
		t.Fatalf("unknown proxy rates must be explicit nulls: %s", body["limits"])
	}
}

func TestGameRulesAreAvailableInEveryPhaseOnlyOnPublicAPIHosts(t *testing.T) {
	for _, role := range []string{"api", "all"} {
		for _, phase := range []string{"waiting", "running", "paused", "finished"} {
			t.Run(role+"/"+phase, func(t *testing.T) {
				game := &rulesTestGame{
					testGame:  &testGame{},
					lifecycle: rulesTestLifecycle(phase, false),
				}
				response := requestGameRules(rulesTestRouter(t, rulesTestConfig(role), game), "application/json")

				if response.Code != http.StatusOK {
					t.Fatalf("GET /api/v1/rules status = %d, want 200: %s", response.Code, response.Body.String())
				}

				if got := decodeRulesResponse(t, response).Runtime.Phase; got != phase {
					t.Errorf("runtime phase = %q, want %q", got, phase)
				}
			})
		}
	}

	game := &rulesTestGame{
		testGame:  &testGame{},
		lifecycle: rulesTestLifecycle("running", false),
	}
	response := requestGameRules(rulesTestRouter(t, rulesTestConfig("receiver"), game), "application/json")

	if response.Code != http.StatusNotFound {
		t.Errorf("receiver GET /api/v1/rules status = %d, want 404", response.Code)
	}
}
