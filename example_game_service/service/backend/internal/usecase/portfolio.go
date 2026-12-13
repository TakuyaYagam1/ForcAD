package usecase

import (
	"context"
	"encoding/json"
	"fmt"
	"io"

	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/TakuyaYagam1/skills/internal/port/outbound"
)

type Portfolio struct {
	repository outbound.PortfolioRepository
	files      outbound.PortfolioFiles
}

func NewPortfolio(repository outbound.PortfolioRepository, files outbound.PortfolioFiles) *Portfolio {
	return &Portfolio{
		repository: repository,
		files:      files,
	}
}

func (u *Portfolio) CreatePortfolio(
	ctx context.Context,
	ownerID domain.UserID,
	name, message string,
) (domain.Portfolio, error) {
	portfolioName, err := domain.NormalizePortfolioName(name)

	if err != nil {
		return domain.Portfolio{}, err
	}

	holderMessage, err := domain.ParseHolderMessage(message)

	if err != nil {
		return domain.Portfolio{}, err
	}

	return u.repository.Create(ctx, ownerID, portfolioName, func(id domain.PortfolioID) error {
		if err := u.files.CreatePrivateRecommendation(ctx, id, holderMessage); err != nil {
			return fmt.Errorf("write portfolio private recommendation: %w", err)
		}

		return nil
	})
}

func (u *Portfolio) GetPortfolio(ctx context.Context, portfolioID domain.PortfolioID) (domain.Portfolio, error) {
	portfolio, err := u.repository.ByID(ctx, portfolioID)

	if err != nil {
		return domain.Portfolio{}, fmt.Errorf("get portfolio metadata: %w", err)
	}

	return portfolio, nil
}

func (u *Portfolio) ListPortfolios(
	ctx context.Context,
	ownerID domain.UserID,
	limit int,
	cursor string,
) ([]domain.Portfolio, string, error) {
	if err := validatePageLimit(limit); err != nil {
		return nil, "", err
	}

	var after *domain.PortfolioID

	if cursor != "" {
		id, err := domain.ParsePortfolioCursor(cursor)

		if err != nil {
			return nil, "", err
		}

		after = &id
	}

	items, hasMore, err := u.repository.ListOwned(ctx, ownerID, after, limit)

	if err != nil {
		return nil, "", fmt.Errorf("list owned portfolios: %w", err)
	}

	if !hasMore {
		return items, "", nil
	}

	if len(items) == 0 {
		return nil, "", fmt.Errorf("portfolio repository returned an empty continuation page")
	}

	return items, domain.EncodePortfolioCursor(items[len(items)-1].ID), nil
}

func (u *Portfolio) ReadPortfolioPrivate(ctx context.Context, userID domain.UserID, portfolioID domain.PortfolioID) (domain.HolderMessage, error) {
	if err := u.requireOwner(ctx, userID, portfolioID); err != nil {
		return "", err
	}

	message, err := u.files.ReadPrivateRecommendation(ctx, portfolioID)

	if err != nil {
		return "", fmt.Errorf("read portfolio private recommendation: %w", err)
	}

	return message, nil
}

func (u *Portfolio) ImportPortfolioPackage(
	ctx context.Context,
	userID domain.UserID,
	portfolioID domain.PortfolioID,
	archive io.Reader,
) error {
	if err := u.requireOwner(ctx, userID, portfolioID); err != nil {
		return err
	}

	if err := u.files.ImportPackage(ctx, portfolioID, archive); err != nil {
		return fmt.Errorf("import portfolio package: %w", err)
	}

	return nil
}

func (u *Portfolio) PreviewPortfolioPackage(ctx context.Context, userID domain.UserID, portfolioID domain.PortfolioID) (json.RawMessage, error) {
	if err := u.requireOwner(ctx, userID, portfolioID); err != nil {
		return nil, err
	}

	preview, err := u.files.Preview(ctx, portfolioID)

	if err != nil {
		return nil, fmt.Errorf("preview portfolio package: %w", err)
	}

	return preview, nil
}

func (u *Portfolio) requireOwner(ctx context.Context, userID domain.UserID, portfolioID domain.PortfolioID) error {
	portfolio, err := u.repository.ByID(ctx, portfolioID)

	if err != nil {
		return fmt.Errorf("authorize portfolio owner: %w", err)
	}

	if portfolio.OwnerUserID != userID {
		return domain.ErrPortfolioPermissionDenied
	}

	return nil
}
