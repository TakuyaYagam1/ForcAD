package v1

import (
	"context"
	"fmt"
	"net/http"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/v1/response"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/v1/request"
)

type gameHandler struct {
	game GameService
}

func (h *gameHandler) ChangeAdminGameState(ctx context.Context, req api.OptGameActionRequest, params api.ChangeAdminGameStateParams) (api.ChangeAdminGameStateRes, error) {
	const location = "httpv1.gameHandler.ChangeAdminGameState"

	action := string(params.Action)
	generation, err := request.GameAction(req, action)

	if err != nil {
		return nil, fmt.Errorf("%s - validate game action: %w", location, err)
	}

	switch action {
	case "freeze":
		if err := h.game.FreezePublicBoard(ctx, generation); err != nil {
			return nil, fmt.Errorf("%s - freeze public scoreboard: %w", location, err)
		}
	case "unfreeze":
		if err := h.game.UnfreezePublicBoard(ctx, generation); err != nil {
			return nil, fmt.Errorf("%s - unfreeze public scoreboard: %w", location, err)
		}
	case "hard_reset":
		if err := h.game.HardReset(ctx, generation); err != nil {
			return nil, fmt.Errorf("%s - hard reset game: %w", location, err)
		}
	default:
		if err := h.game.ChangeState(ctx, action, generation); err != nil {
			return nil, fmt.Errorf("%s - change game state: %w", location, err)
		}
	}

	runtime, err := h.game.Runtime(ctx)

	if err != nil {
		return nil, fmt.Errorf("%s - read updated game status: %w", location, err)
	}

	return response.RuntimeStatus(runtime), nil
}

func (h *gameHandler) GetAdminRoundRollback(ctx context.Context) (api.GetAdminRoundRollbackRes, error) {
	const location = "httpv1.gameHandler.GetAdminRoundRollback"

	preview, err := h.game.RoundRollbackPreview(ctx)

	if err != nil {
		return nil, fmt.Errorf("%s - read recovery points: %w", location, err)
	}

	return &api.AdminRoundRollbackPreview{
		Generation:      preview.Generation,
		CurrentRound:    preview.CurrentRound,
		AvailableRounds: preview.AvailableRounds,
	}, nil
}

func (h *gameHandler) PostAdminRoundRollback(ctx context.Context, req *api.AdminRoundRollbackRequest) (api.PostAdminRoundRollbackRes, error) {
	const location = "httpv1.gameHandler.PostAdminRoundRollback"

	input, err := request.RoundRollback(req)

	if err != nil {
		return nil, fmt.Errorf("%s - validate rollback: %w", location, err)
	}

	runtime, err := h.game.RollbackRound(ctx, input)

	if err != nil {
		return nil, fmt.Errorf("%s - roll back game: %w", location, err)
	}

	return response.RuntimeStatus(runtime), nil
}

func (h *gameHandler) GetAdminGameSettings(ctx context.Context) (api.GetAdminGameSettingsRes, error) {
	const location = "httpv1.gameHandler.GetAdminGameSettings"

	life, err := h.game.Lifecycle(ctx)

	if err != nil {
		return nil, fmt.Errorf("%s - read game settings: %w", location, err)
	}

	return response.AdminGameSettings(life), nil
}

func (h *gameHandler) UpdateAdminGameSettings(ctx context.Context, req *api.AdminGameSettingsUpdate) (api.UpdateAdminGameSettingsRes, error) {
	const location = "httpv1.gameHandler.UpdateAdminGameSettings"

	life, err := h.game.UpdateGameSettings(ctx, request.GameSettings(req))

	if err != nil {
		return nil, fmt.Errorf("%s - update game settings: %w", location, err)
	}

	return response.AdminGameSettings(life), nil
}

func (h *gameHandler) GetClientConfig(ctx context.Context) (*api.GameConfig, error) {
	const location = "httpv1.gameHandler.GetClientConfig"

	life, err := h.game.Lifecycle(ctx)

	if err != nil {
		return nil, fmt.Errorf("%s - read game configuration: %w", location, err)
	}

	return new(response.GameConfig(life.Config)), nil
}

func (h *gameHandler) GetClientStatus(ctx context.Context) (*api.GameRuntimeStatus, error) {
	const location = "httpv1.gameHandler.GetClientStatus"

	runtime, err := h.game.Runtime(ctx)

	if err != nil {
		return nil, fmt.Errorf("%s - read game status: %w", location, err)
	}

	return response.RuntimeStatus(runtime), nil
}

func (h *gameHandler) GetClientAttackData(ctx context.Context, params api.GetClientAttackDataParams, w http.ResponseWriter) error {
	const location = "httpv1.gameHandler.GetClientAttackData"

	service, hasService := params.Service.Get()

	var filter *string

	if hasService {
		filter = &service
	}

	ifNoneMatch, _ := params.IfNoneMatch.Get()

	if err := writeAttackData(ctx, h.game, filter, ifNoneMatch, w); err != nil {
		return fmt.Errorf("%s - write attack data: %w", location, err)
	}

	return nil
}
