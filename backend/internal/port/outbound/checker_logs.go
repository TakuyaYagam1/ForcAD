package outbound

import (
	"context"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

type CheckerLogRepository interface {
	CheckerLogs(
		ctx context.Context,
		teamID, taskID uuid.UUID,
		beforeID *uuid.UUID,
		limit int32,
	) ([]domain.CheckerLog, error)
	CheckerStats(ctx context.Context, teamID uuid.UUID, round int32) ([]domain.TaskCheckerStats, error)
	CheckerOverview(ctx context.Context, serviceID uuid.UUID, roundLimit int32) (domain.CheckerOverview, error)
}
