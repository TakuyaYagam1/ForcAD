package outbound

import (
	"context"
	"time"

	"github.com/TakuyaYagam1/skills/internal/domain"
)

type OrganizationRepository interface {
	CreateWithOwner(context.Context, domain.UserID, domain.OrganizationName) (domain.Organization, error)
	GetForUser(context.Context, domain.OrgID, domain.UserID) (domain.Organization, error)
	ListForUser(
		context.Context,
		domain.UserID,
		*domain.OrgID,
		int,
	) ([]domain.Organization, bool, error)
	RoleFor(context.Context, domain.OrgID, domain.UserID) (domain.OrgRole, error)
	ListMembers(
		context.Context,
		domain.OrgID,
		*domain.UserID,
		int,
	) ([]domain.Member, bool, error)
	GetMember(context.Context, domain.OrgID, domain.UserID) (domain.Member, error)
	SetRole(
		context.Context,
		domain.OrgID,
		domain.UserID,
		domain.OrgRole,
	) error
}

type InvitationStore interface {
	Create(
		context.Context,
		domain.OrgID,
		domain.UserID,
		domain.OrgRole,
		domain.TokenHash,
		time.Time,
		time.Time,
	) (domain.InvitationID, error)
	Consume(
		context.Context,
		domain.UserID,
		domain.TokenHash,
		time.Time,
	) (domain.OrgID, domain.OrgRole, error)
}
