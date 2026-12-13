package usecase

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/TakuyaYagam1/skills/internal/port/outbound"
)

const (
	organizationPageMax     = 100
	invitationTokenSize     = 32
	invitationTokenLifetime = 24 * time.Hour
)

type Organization struct {
	organizations outbound.OrganizationRepository
	invitations   outbound.InvitationStore
	clock         Clock
	tokens        io.Reader
}

func NewOrganization(
	organizations outbound.OrganizationRepository,
	invitations outbound.InvitationStore,
	clock Clock,
	tokens io.Reader,
) (*Organization, error) {
	if organizations == nil || invitations == nil || clock == nil || tokens == nil {
		return nil, errors.New("organization dependencies are required")
	}

	return &Organization{
		organizations: organizations,
		invitations:   invitations,
		clock:         clock,
		tokens:        tokens,
	}, nil
}

func (u *Organization) CreateOrganization(ctx context.Context, userID domain.UserID, value string) (domain.Organization, error) {
	name, err := domain.NormalizeOrganizationName(value)

	if err != nil {
		return domain.Organization{}, err
	}

	organization, err := u.organizations.CreateWithOwner(ctx, userID, name)

	if err != nil {
		return domain.Organization{}, fmt.Errorf("create organization with owner: %w", err)
	}

	return organization, nil
}

func (u *Organization) GetOrganization(ctx context.Context, userID domain.UserID, organizationID domain.OrgID) (domain.Organization, error) {
	organization, err := u.organizations.GetForUser(ctx, organizationID, userID)

	if err != nil {
		return domain.Organization{}, fmt.Errorf("get organization for member: %w", err)
	}

	return organization, nil
}

func (u *Organization) ListOrganizations(
	ctx context.Context,
	userID domain.UserID,
	limit int,
	cursor string,
) ([]domain.Organization, string, error) {
	if err := validatePageLimit(limit); err != nil {
		return nil, "", err
	}

	var after *domain.OrgID

	if cursor != "" {
		id, err := domain.ParseOrgCursor(cursor)

		if err != nil {
			return nil, "", err
		}

		after = &id
	}

	items, hasMore, err := u.organizations.ListForUser(ctx, userID, after, limit)

	if err != nil {
		return nil, "", fmt.Errorf("list organizations for member: %w", err)
	}

	if !hasMore {
		return items, "", nil
	}

	if len(items) == 0 {
		return nil, "", errors.New("organization repository returned an empty continuation page")
	}

	return items, domain.EncodeOrgCursor(items[len(items)-1].ID), nil
}

func (u *Organization) CreateInvitation(
	ctx context.Context,
	actorID domain.UserID,
	organizationID domain.OrgID,
	role domain.OrgRole,
) (domain.Invitation, error) {
	assignableRole, err := domain.ParseAssignableOrgRole(string(role))

	if err != nil {
		return domain.Invitation{}, err
	}

	if err := u.requireOwner(ctx, organizationID, actorID); err != nil {
		return domain.Invitation{}, err
	}

	rawToken := make([]byte, invitationTokenSize)

	if _, err := io.ReadFull(u.tokens, rawToken); err != nil {
		return domain.Invitation{}, fmt.Errorf("generate invitation token: %w", err)
	}

	token := base64.RawURLEncoding.EncodeToString(rawToken)
	tokenHash := domain.TokenHash(sha256.Sum256(rawToken))
	createdAt := u.clock.Now().UTC()
	expiresAt := createdAt.Add(invitationTokenLifetime)
	id, err := u.invitations.Create(ctx, organizationID, actorID, assignableRole, tokenHash, createdAt, expiresAt)

	if err != nil {
		return domain.Invitation{}, fmt.Errorf("create invitation: %w", err)
	}

	return domain.Invitation{
		ID:             id,
		OrganizationID: organizationID,
		Token:          token,
		Role:           assignableRole,
		ExpiresAt:      expiresAt,
	}, nil
}

func (u *Organization) AcceptInvitation(ctx context.Context, userID domain.UserID, token string) (domain.OrganizationMembership, error) {
	tokenHash, err := invitationTokenHash(token)

	if err != nil {
		return domain.OrganizationMembership{}, err
	}

	organizationID, role, err := u.invitations.Consume(ctx, userID, tokenHash, u.clock.Now().UTC())

	if err != nil {
		return domain.OrganizationMembership{}, fmt.Errorf("consume invitation: %w", err)
	}

	organization, err := u.organizations.GetForUser(ctx, organizationID, userID)

	if err != nil {
		return domain.OrganizationMembership{}, fmt.Errorf("read accepted organization: %w", err)
	}

	return domain.OrganizationMembership{
		OrganizationID:   organization.ID,
		OrganizationName: organization.Name,
		Role:             role,
	}, nil
}

func (u *Organization) ListMembers(
	ctx context.Context,
	actorID domain.UserID,
	organizationID domain.OrgID,
	limit int,
	cursor string,
) ([]domain.Member, string, error) {
	role, err := u.organizations.RoleFor(ctx, organizationID, actorID)

	if err != nil {
		return nil, "", fmt.Errorf("check organization membership: %w", err)
	}

	if role != domain.OrgRoleOwner && role != domain.OrgRoleIssuer {
		return nil, "", domain.ErrPermissionDenied
	}

	if err := validatePageLimit(limit); err != nil {
		return nil, "", err
	}

	var after *domain.UserID

	if cursor != "" {
		id, err := domain.ParseMemberCursor(cursor)

		if err != nil {
			return nil, "", err
		}

		after = &id
	}

	items, hasMore, err := u.organizations.ListMembers(ctx, organizationID, after, limit)

	if err != nil {
		return nil, "", fmt.Errorf("list organization members: %w", err)
	}

	if !hasMore {
		return items, "", nil
	}

	if len(items) == 0 {
		return nil, "", errors.New("organization repository returned an empty member continuation page")
	}

	return items, domain.EncodeMemberCursor(items[len(items)-1].UserID), nil
}

func (u *Organization) UpdateMemberRole(
	ctx context.Context,
	actorID domain.UserID,
	organizationID domain.OrgID,
	targetID domain.UserID,
	role domain.OrgRole,
) (domain.Member, error) {
	assignableRole, err := domain.ParseAssignableOrgRole(string(role))

	if err != nil {
		return domain.Member{}, err
	}

	if err := u.requireOwner(ctx, organizationID, actorID); err != nil {
		return domain.Member{}, err
	}

	currentRole, err := u.organizations.RoleFor(ctx, organizationID, targetID)

	if err != nil {
		return domain.Member{}, fmt.Errorf("load target membership: %w", err)
	}

	if currentRole == domain.OrgRoleOwner {
		return domain.Member{}, domain.ErrOwnerRoleProtected
	}

	if err := u.organizations.SetRole(ctx, organizationID, targetID, assignableRole); err != nil {
		return domain.Member{}, fmt.Errorf("update membership role: %w", err)
	}

	member, err := u.organizations.GetMember(ctx, organizationID, targetID)

	if err != nil {
		return domain.Member{}, fmt.Errorf("read updated membership: %w", err)
	}

	return member, nil
}

func (u *Organization) requireOwner(ctx context.Context, organizationID domain.OrgID, userID domain.UserID) error {
	role, err := u.organizations.RoleFor(ctx, organizationID, userID)

	if err != nil {
		return fmt.Errorf("check organization membership: %w", err)
	}

	if role != domain.OrgRoleOwner {
		return domain.ErrPermissionDenied
	}

	return nil
}

func validatePageLimit(limit int) error {
	if limit < 1 || limit > organizationPageMax {
		return domain.ErrInvalidPageLimit
	}

	return nil
}

func invitationTokenHash(token string) (domain.TokenHash, error) {
	if len(token) != base64.RawURLEncoding.EncodedLen(invitationTokenSize) {
		return domain.TokenHash{}, domain.ErrInvalidInvitationToken
	}

	raw, err := base64.RawURLEncoding.DecodeString(token)

	if err != nil || len(raw) != invitationTokenSize || base64.RawURLEncoding.EncodeToString(raw) != token {
		return domain.TokenHash{}, domain.ErrInvalidInvitationToken
	}

	return domain.TokenHash(sha256.Sum256(raw)), nil
}
