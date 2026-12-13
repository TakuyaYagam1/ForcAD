package outbound

import (
	"context"
	"time"

	"github.com/TakuyaYagam1/skills/internal/domain"
)

type SessionStore interface {
	Create(
		context.Context,
		domain.UserID,
		domain.TokenHash,
		time.Time,
	) error
	Rotate(
		context.Context,
		domain.TokenHash,
		domain.TokenHash,
		time.Time,
	) (domain.UserID, error)
	Revoke(context.Context, domain.TokenHash) error
}

type AccessKeyStore interface {
	Current(context.Context) (domain.AccessKey, error)
}
