package postgres

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/jackc/pgx/v5"
)

type playerTokenSet map[[sha256.Size]byte]struct{}

func (r *Repository) loadPlayerTokens(ctx context.Context) (playerTokenSet, error) {
	const location = "postgres.Repository.loadPlayerTokens"

	tokens, err := r.queries.ActivePlayerTokens(ctx)

	if err != nil {
		return nil, fmt.Errorf("%s - load active player tokens: %w", location, err)
	}

	set := make(playerTokenSet, len(tokens))

	for _, token := range tokens {
		set[sha256.Sum256([]byte(token))] = struct{}{}
	}

	return set, nil
}

func (r *Repository) ActiveIDByToken(ctx context.Context, token string) (uuid.UUID, error) {
	const location = "postgres.Repository.ActiveIDByToken"

	// Only the database can grant access. A cached miss avoids a lookup per
	// unknown token; a hit still checks rotation and deactivation before Redis.
	tokens, err := r.playerTokens.Get(ctx, r.loadPlayerTokens)

	if err != nil {
		return uuid.Nil(), fmt.Errorf("%s - load player token filter: %w", location, err)
	}

	if _, ok := tokens[sha256.Sum256([]byte(token))]; !ok {
		return uuid.Nil(), fmt.Errorf("%s - unknown player token: %w", location, domain.ErrTeamTokenInvalid)
	}

	id, err := r.queries.ActiveTeamIDByToken(ctx, token)

	if errors.Is(err, pgx.ErrNoRows) {
		return uuid.Nil(), fmt.Errorf("%s - find active team by token: %w", location, domain.ErrTeamTokenInvalid)
	}

	if err != nil {
		return uuid.Nil(), fmt.Errorf("%s - find active team by token: %w", location, err)
	}

	return id, nil
}

func (r *Repository) IsActiveTeam(ctx context.Context, teamID uuid.UUID) (bool, error) {
	const location = "postgres.Repository.IsActiveTeam"

	active, err := r.queries.IsActiveTeamByID(ctx, teamID)

	if errors.Is(err, pgx.ErrNoRows) {
		return false, fmt.Errorf("%s - check active team: %w", location, domain.ErrTeamTokenInvalid)
	}

	if err != nil {
		return false, fmt.Errorf("%s - check active team: %w", location, err)
	}

	return active, nil
}
