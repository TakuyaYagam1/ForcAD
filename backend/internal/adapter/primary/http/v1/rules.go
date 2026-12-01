package v1

import (
	"context"
	"fmt"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/TakuyaYagam1/ForcAD/config"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/v1/response"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/TakuyaYagam1/ForcAD/internal/usecase"
	"github.com/go-faster/jx"
)

type gameRulesHandler struct {
	game GameService
	cfg  config.Config
}

func (h *gameRulesHandler) GetGameRules(ctx context.Context, w http.ResponseWriter) error {
	const location = "httpv1.gameRulesHandler.GetGameRules"

	lifecycle, err := h.game.Lifecycle(ctx)

	if err != nil {
		return fmt.Errorf("%s - read game lifecycle: %w", location, err)
	}

	tasks, err := h.game.Tasks(ctx, true)

	if err != nil {
		return fmt.Errorf("%s - list active services: %w", location, err)
	}

	examples, err := gameRulesScoringExamples(lifecycle.Config)

	if err != nil {
		return fmt.Errorf("%s - calculate scoring examples: %w", location, err)
	}

	services := make([]api.GameRulesService, len(tasks))

	for i, task := range tasks {
		services[i] = api.GameRulesService{
			Name:      task.Name,
			InitialFp: task.DefaultScore,
		}
	}

	rules := api.GameRules{
		Config:      response.GameConfig(lifecycle.Config),
		Runtime:     *response.RuntimeStatus(lifecycle.Runtime(time.Now())),
		ExtraChecks: lifecycle.Config.ExtraChecks,
		Services:    services,
		Limits: api.GameRulesLimits{
			MaxBatchSize:      usecase.MaxFlagBatchSize,
			TeamFlagRate:      int64(h.cfg.FlagRate),
			TeamFlagBurst:     int64(h.cfg.FlagBurst),
			IPRequestRate:     rulesProxyRate(h.cfg.ProxyFlagIPRequestRate),
			GlobalRequestRate: rulesProxyRate(h.cfg.ProxyFlagGlobalRequestRate),
		},
		ScoringExamples: examples,
	}

	e := jx.GetEncoder()

	defer func() {
		if cap(e.Bytes()) > 1<<20 {
			e.SetBytes(nil)
		}

		jx.PutEncoder(e)
	}()

	rules.Encode(e)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)

	if _, err := e.WriteTo(w); err != nil {
		return fmt.Errorf("%s - write rules response: %w", location, err)
	}

	return nil
}

func rulesProxyRate(value *int) api.NilInt64 {
	rate := api.NilInt64{
		Null: true,
	}

	if value != nil {
		rate.SetTo(int64(*value))
	}

	return rate
}

func gameRulesScoringExamples(cfg domain.GameConfig) ([]api.GameRulesScoringExample, error) {
	const location = "httpv1.gameRulesScoringExamples"

	inputs := [...][2]int32{{2500, 2500}, {10, 10}}
	examples := make([]api.GameRulesScoringExample, len(inputs))

	for i, input := range inputs {
		change, err := domain.CalculateRatingChange(
			float64(input[0]),
			float64(input[1]),
			cfg.GameHardness,
			cfg.Inflation,
		)

		if err != nil {
			return nil, fmt.Errorf("%s - calculate rating change for %d/%d: %w", location, input[0], input[1], err)
		}

		examples[i] = api.GameRulesScoringExample{
			AttackerFp: input[0],
			VictimFp:   input[1],
			GainFp:     change.Attacker,
			LossFp:     -change.Victim,
		}
	}

	return examples, nil
}

type mediaQuality struct {
	quality float64
	order   int
	found   bool
}

func (m *mediaQuality) record(quality float64, order int) {
	if !m.found || quality > m.quality {
		*m = mediaQuality{
			quality: quality,
			order:   order,
			found:   true,
		}
	}
}

func ruleMediaRange(entry string) (string, float64) {
	kind, params, err := mime.ParseMediaType(strings.TrimSpace(entry))

	if err != nil {
		return "", 0
	}

	raw, ok := params["q"]

	if !ok {
		return kind, 1
	}

	quality, err := strconv.ParseFloat(raw, 64)

	if err == nil && quality >= 0 && quality <= 1 {
		return kind, quality
	}

	return "", 0
}

func rulesAcceptHTML(accept string) bool {
	var html, json, application, anyType mediaQuality

	order := 0

	for entry := range strings.SplitSeq(accept, ",") {
		kind, quality := ruleMediaRange(entry)

		switch kind {
		case "text/html":
			html.record(quality, order)
		case "application/json":
			json.record(quality, order)
		case "application/*":
			application.record(quality, order)
		case "*/*":
			anyType.record(quality, order)
		}

		order++
	}

	if !html.found || html.quality == 0 {
		return false
	}

	// A more specific JSON range overrides a wildcard, even with q=0.
	for _, other := range [...]mediaQuality{json, application, anyType} {
		if other.found {
			return html.quality > other.quality ||
				(html.quality == other.quality && (!json.found || html.order < other.order))
		}
	}

	return true
}

func setRulesCacheHeaders(w http.ResponseWriter) {
	header := w.Header()
	header.Set("Cache-Control", "no-store")
	header.Add("Vary", "Accept")
}
