package response

import (
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func CheckerOverview(overview domain.CheckerOverview) *api.AdminCheckerOverview {
	teams := make([]api.AdminCheckerOverviewTeam, len(overview.Teams))

	for i, team := range overview.Teams {
		teams[i] = api.AdminCheckerOverviewTeam{
			TeamID: api.UUID(team.TeamID),
			Name:   team.Name,
		}
	}

	cells := make([]api.AdminCheckerOverviewCell, len(overview.Cells))

	for i, cell := range overview.Cells {
		cells[i] = api.AdminCheckerOverviewCell{
			TeamID:        api.UUID(cell.TeamID),
			Round:         cell.Round,
			State:         api.AdminCheckerOverviewState(cell.State),
			SuccessfulPut: cell.SuccessfulPut,
		}
	}

	coverage := make([]api.AdminCheckerOverviewRoundPutCoverage, len(overview.RoundPutCoverage))

	for i, round := range overview.RoundPutCoverage {
		coverage[i] = api.AdminCheckerOverviewRoundPutCoverage{
			Round:           round.Round,
			HasTelemetry:    round.HasTelemetry,
			SuccessfulTeams: round.SuccessfulTeams,
			TotalTeams:      round.TotalTeams,
		}
	}

	return &api.AdminCheckerOverview{
		ServiceID:        api.UUID(overview.ServiceID),
		CurrentRound:     overview.CurrentRound,
		Rounds:           overview.Rounds,
		Teams:            teams,
		Cells:            cells,
		RoundPutCoverage: coverage,
	}
}
