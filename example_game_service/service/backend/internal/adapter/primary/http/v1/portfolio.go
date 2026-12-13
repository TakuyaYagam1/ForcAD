package v1

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/google/uuid"
)

const portfolioRequestTimeout = 5 * time.Second

func (h *Handler) CreatePortfolio(ctx context.Context, request *api.CreatePortfolioRequest) (*api.Portfolio, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	requestCtx, cancel := context.WithTimeout(ctx, portfolioRequestTimeout)

	defer cancel()

	portfolio, err := h.features.Portfolio.CreatePortfolio(requestCtx, userID, request.Name, request.HolderMessage)

	if err != nil {
		return nil, err
	}

	response := portfolioToAPI(portfolio)
	return &response, nil
}

func (h *Handler) ListPortfolios(ctx context.Context, params api.ListPortfoliosParams) (*api.PortfolioList, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	portfolios, nextCursor, err := h.features.Portfolio.ListPortfolios(ctx, userID, params.Limit.Or(50), params.Cursor.Value)

	if err != nil {
		return nil, err
	}

	items := make([]api.Portfolio, len(portfolios))

	for index, portfolio := range portfolios {
		items[index] = portfolioToAPI(portfolio)
	}

	return &api.PortfolioList{
		Items:      items,
		NextCursor: optionalCursor(nextCursor),
	}, nil
}

func (h *Handler) GetPortfolio(ctx context.Context, params api.GetPortfolioParams) (*api.Portfolio, error) {
	if _, err := currentUserID(ctx); err != nil {
		return nil, err
	}

	requestCtx, cancel := context.WithTimeout(ctx, portfolioRequestTimeout)

	defer cancel()

	portfolio, err := h.features.Portfolio.GetPortfolio(requestCtx, domain.PortfolioID(params.PortfolioID))

	if err != nil {
		return nil, err
	}

	response := portfolioToAPI(portfolio)
	return &response, nil
}

func (h *Handler) ReadPortfolioPrivate(ctx context.Context, params api.ReadPortfolioPrivateParams) (*api.PortfolioPrivate, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	requestCtx, cancel := context.WithTimeout(ctx, portfolioRequestTimeout)

	defer cancel()

	message, err := h.features.Portfolio.ReadPortfolioPrivate(requestCtx, userID, domain.PortfolioID(params.PortfolioID))

	if err != nil {
		return nil, err
	}

	return &api.PortfolioPrivate{
		HolderMessage: string(message),
	}, nil
}

func (h *Handler) ImportPortfolioPackage(ctx context.Context, request *api.PortfolioPackageUploadMultipart, params api.ImportPortfolioPackageParams) (*api.PortfolioPackage, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	requestCtx, cancel := context.WithTimeout(ctx, portfolioRequestTimeout)

	defer cancel()

	if err := h.features.Portfolio.ImportPortfolioPackage(requestCtx, userID, domain.PortfolioID(params.PortfolioID), request.Archive.File); err != nil {
		return nil, err
	}

	return &api.PortfolioPackage{
		PortfolioID: params.PortfolioID,
		ImportedAt:  time.Now().UTC(),
	}, nil
}

func (h *Handler) PreviewPortfolioPackage(ctx context.Context, params api.PreviewPortfolioPackageParams) (*api.PortfolioPreview, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	requestCtx, cancel := context.WithTimeout(ctx, portfolioRequestTimeout)

	defer cancel()

	preview, err := h.features.Portfolio.PreviewPortfolioPackage(requestCtx, userID, domain.PortfolioID(params.PortfolioID))

	if err != nil {
		return nil, err
	}

	var sample api.PortfolioPreviewSample

	if err := json.Unmarshal(preview, &sample); err != nil {
		return nil, fmt.Errorf("decode portfolio preview: %w", err)
	}

	return &api.PortfolioPreview{
		Sample: sample,
	}, nil
}

func portfolioToAPI(portfolio domain.Portfolio) api.Portfolio {
	return api.Portfolio{
		ID:          uuid.UUID(portfolio.ID),
		OwnerUserID: uuid.UUID(portfolio.OwnerUserID),
		Name:        string(portfolio.Name),
		CreatedAt:   portfolio.CreatedAt,
	}
}
