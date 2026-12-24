package outbound

import (
	"context"
	"time"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

type GameRepository interface {
	TeamCatalogRepository
	TaskRepository
	ScoreRepository
	CheckerLogRepository

	Lifecycle(ctx context.Context) (domain.Lifecycle, error)
	UpdateGameSettings(ctx context.Context, input domain.GameSettingsUpdate) (domain.Lifecycle, error)
	RoundRollbackPreview(ctx context.Context) (domain.RoundRollbackPreview, error)
	RollbackRound(ctx context.Context, request domain.RoundRollbackRequest) (domain.RuntimeStatus, error)
	ChangeState(
		ctx context.Context,
		action string,
		generation *int64,
		at time.Time,
	) error
	ResetGameState(ctx context.Context) error
	SetPublicBoardFreeze(
		ctx context.Context,
		snapshot []byte,
		frozen, manualUnfreeze bool,
		generation *int64,
		at time.Time,
	) error
}

type GameMaintenanceRepository interface {
	StartScheduled(ctx context.Context, at time.Time) (bool, error)
	Maintain(ctx context.Context, at time.Time) (bool, error)
}
