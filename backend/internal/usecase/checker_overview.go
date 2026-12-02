package usecase

import (
	"context"
	"fmt"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func (g *Game) CheckerOverview(ctx context.Context, serviceID uuid.UUID, roundLimit int32) (domain.CheckerOverview, error) {
	const location = "usecase.Game.CheckerOverview"

	overview, err := g.repo.CheckerOverview(ctx, serviceID, roundLimit)

	if err != nil {
		return domain.CheckerOverview{}, fmt.Errorf("%s - load checker overview: %w", location, err)
	}

	return overview, nil
}
