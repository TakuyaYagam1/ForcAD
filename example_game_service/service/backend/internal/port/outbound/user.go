package outbound

import (
	"context"

	"github.com/TakuyaYagam1/skills/internal/domain"
)

type UserRepository interface {
	Create(context.Context, domain.Username, domain.PasswordHash) (domain.User, error)
	ByUsername(context.Context, domain.Username) (domain.User, error)
	ByID(context.Context, domain.UserID) (domain.User, error)
}

type PasswordHasher interface {
	Hash(string) (domain.PasswordHash, error)
	Verify(domain.PasswordHash, string) error
}
