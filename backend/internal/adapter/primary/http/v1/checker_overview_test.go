package v1

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

type checkerOverviewGame struct {
	GameService

	serviceID uuid.UUID
	limit     int32
	calls     int
}

func (g *checkerOverviewGame) CheckerOverview(_ context.Context, serviceID uuid.UUID, limit int32) (domain.CheckerOverview, error) {
	g.serviceID = serviceID
	g.limit = limit
	g.calls++

	return domain.CheckerOverview{
		ServiceID:    serviceID,
		CurrentRound: 3,
		Rounds:       []int32{2, 1},
		Teams: []domain.CheckerOverviewTeam{{
			TeamID: httpTeamID,
			Name:   "first",
		}},
		Cells: []domain.CheckerOverviewCell{{
			TeamID:        httpTeamID,
			Round:         2,
			State:         domain.CheckerOverviewDown,
			SuccessfulPut: true,
		}},
		RoundPutCoverage: []domain.CheckerOverviewRoundPutCoverage{{
			Round:           2,
			HasTelemetry:    true,
			SuccessfulTeams: 1,
			TotalTeams:      1,
		}, {
			Round:        1,
			HasTelemetry: false,
			TotalTeams:   1,
		}},
	}, nil
}

func TestCheckerOverviewRequiresAdminAndBoundedFilters(t *testing.T) {
	game := &checkerOverviewGame{}
	router := testRouter(t, "api", game, testAuth{}, &testFlags{})
	basePath := "/api/v1/admin/checker-overview/?service_id=" + httpTaskID.String() + "&rounds="
	headers := map[string]string{
		"Cookie": "session=valid",
	}

	if res := performRequest(router, http.MethodGet, basePath+"10", "", nil); res.Code != http.StatusForbidden {
		t.Fatalf("unauthenticated request returned %d", res.Code)
	}

	for _, invalid := range []string{
		"/api/v1/admin/checker-overview/?rounds=10",
		"/api/v1/admin/checker-overview/?service_id=bad&rounds=10",
		basePath + "0",
		basePath + "21",
		basePath + "-1",
	} {
		if res := performRequest(router, http.MethodGet, invalid, "", headers); res.Code != http.StatusBadRequest {
			t.Errorf("invalid filter %q returned %d", invalid, res.Code)
		}
	}

	if game.calls != 0 {
		t.Fatalf("invalid or unauthenticated request reached the game service %d times", game.calls)
	}

	res := performRequest(router, http.MethodGet, basePath+"10", "", headers)

	var overview api.AdminCheckerOverview

	if err := json.Unmarshal(res.Body.Bytes(), &overview); err != nil || res.Code != http.StatusOK {
		t.Fatalf("overview response %d: %s, err = %v", res.Code, res.Body.String(), err)
	}

	if game.calls != 1 || game.serviceID != httpTaskID || game.limit != 10 {
		t.Fatalf("unexpected aggregate request: calls=%d service=%s limit=%d", game.calls, game.serviceID, game.limit)
	}

	if overview.ServiceID != api.UUID(httpTaskID) || overview.CurrentRound != 3 ||
		len(overview.Rounds) != 2 || overview.Rounds[0] != 2 || overview.Rounds[1] != 1 ||
		len(overview.Teams) != 1 || overview.Teams[0].TeamID != api.UUID(httpTeamID) ||
		len(overview.Cells) != 1 || overview.Cells[0].State != api.AdminCheckerOverviewStateDown ||
		!overview.Cells[0].SuccessfulPut || len(overview.RoundPutCoverage) != 2 ||
		!overview.RoundPutCoverage[0].HasTelemetry || overview.RoundPutCoverage[0].SuccessfulTeams != 1 ||
		overview.RoundPutCoverage[1].HasTelemetry {
		t.Fatalf("unexpected overview response: %+v", overview)
	}
}
