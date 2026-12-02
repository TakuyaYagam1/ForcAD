package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres/sqlc"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func (g *GameStore) CheckerOverview(ctx context.Context, serviceID uuid.UUID, roundLimit int32) (domain.CheckerOverview, error) {
	const location = "postgres.GameStore.CheckerOverview"

	row, err := g.queries.ReadCheckerOverview(ctx, sqlc.ReadCheckerOverviewParams{
		ServiceID:  serviceID,
		RoundLimit: roundLimit,
	})

	if err != nil {
		return domain.CheckerOverview{}, fmt.Errorf("%s - read checker overview: %w", location, err)
	}

	overview := domain.CheckerOverview{
		ServiceID:    serviceID,
		CurrentRound: row.CurrentRound,
	}

	if err := json.Unmarshal(row.Rounds, &overview.Rounds); err != nil {
		return domain.CheckerOverview{}, fmt.Errorf("%s - decode rounds: %w", location, err)
	}

	if err := json.Unmarshal(row.Teams, &overview.Teams); err != nil {
		return domain.CheckerOverview{}, fmt.Errorf("%s - decode teams: %w", location, err)
	}

	if err := json.Unmarshal(row.Cells, &overview.Cells); err != nil {
		return domain.CheckerOverview{}, fmt.Errorf("%s - decode cells: %w", location, err)
	}

	if err := json.Unmarshal(row.RoundPutCoverage, &overview.RoundPutCoverage); err != nil {
		return domain.CheckerOverview{}, fmt.Errorf("%s - decode PUT coverage: %w", location, err)
	}

	return overview, nil
}
