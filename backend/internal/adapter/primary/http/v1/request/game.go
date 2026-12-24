package request

import (
	"fmt"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func GameAction(req api.OptGameActionRequest, action string) (*int64, error) {
	const location = "httpv1.request.GameAction"

	data, _ := req.Get()

	if (action == "finish" || action == "start_final" || action == "hard_reset") && !data.Confirm.Or(false) {
		return nil, fmt.Errorf("%s - game action confirmation is required: %w", location, &domain.ValidationError{
			Message: "Game action confirmation is required",
		})
	}

	if action == "hard_reset" {
		value, ok := data.Generation.Get()

		if !ok {
			return nil, fmt.Errorf("%s - hard reset requires session generation: %w", location, &domain.ValidationError{
				Message: "Game session generation is required",
			})
		}

		return &value, nil
	}

	if value, ok := data.Generation.Get(); ok {
		return &value, nil
	}

	return nil, nil
}

func RoundRollback(req *api.AdminRoundRollbackRequest) (domain.RoundRollbackRequest, error) {
	const location = "httpv1.request.RoundRollback"

	if !req.Confirm {
		return domain.RoundRollbackRequest{}, fmt.Errorf("%s - require confirmation: %w", location, &domain.ValidationError{
			Message: "Round rollback confirmation is required",
		})
	}

	if req.Round >= req.CurrentRound {
		return domain.RoundRollbackRequest{}, fmt.Errorf("%s - require an earlier round: %w", location, &domain.ValidationError{
			Message: "Rollback round must be earlier than the current round",
		})
	}

	return domain.RoundRollbackRequest{
		Generation:   req.Generation,
		CurrentRound: req.CurrentRound,
		Round:        req.Round,
	}, nil
}
