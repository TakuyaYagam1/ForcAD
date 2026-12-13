package outbound

import (
	"context"
	"encoding/json"
	"io"

	"github.com/TakuyaYagam1/skills/internal/domain"
)

type PortfolioRepository interface {
	Create(
		ctx context.Context,
		ownerID domain.UserID,
		name domain.PortfolioName,
		initialize func(domain.PortfolioID) error,
	) (domain.Portfolio, error)
	ByID(context.Context, domain.PortfolioID) (domain.Portfolio, error)
	ListOwned(
		context.Context,
		domain.UserID,
		*domain.PortfolioID,
		int,
	) ([]domain.Portfolio, bool, error)
}

type PortfolioFiles interface {
	CreatePrivateRecommendation(context.Context, domain.PortfolioID, domain.HolderMessage) error
	ReadPrivateRecommendation(context.Context, domain.PortfolioID) (domain.HolderMessage, error)
	ImportPackage(context.Context, domain.PortfolioID, io.Reader) error
	Preview(context.Context, domain.PortfolioID) (json.RawMessage, error)
}
