package v1

import (
	"context"
	"fmt"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/v1/response"
)

func (h *teamTasksHandler) GetAdminCheckerOverview(ctx context.Context, params api.GetAdminCheckerOverviewParams) (api.GetAdminCheckerOverviewRes, error) {
	const location = "httpv1.teamTasksHandler.GetAdminCheckerOverview"

	overview, err := h.game.CheckerOverview(ctx, uuid.UUID(params.ServiceID), params.Rounds)

	if err != nil {
		return nil, fmt.Errorf("%s - load service checker overview: %w", location, err)
	}

	return response.CheckerOverview(overview), nil
}
