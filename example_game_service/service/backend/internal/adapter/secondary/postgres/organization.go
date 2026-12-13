package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/TakuyaYagam1/skills/internal/adapter/secondary/postgres/sqlc"
	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/TakuyaYagam1/skills/internal/port/outbound"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

type OrganizationStore struct {
	pool    *pgxpool.Pool
	queries *sqlc.Queries
}

func NewOrganizationStore(pool *pgxpool.Pool) *OrganizationStore {
	return &OrganizationStore{
		pool:    pool,
		queries: sqlc.New(pool),
	}
}

func (s *OrganizationStore) CreateWithOwner(ctx context.Context, ownerID domain.UserID, name domain.OrganizationName) (domain.Organization, error) {
	transaction, err := s.pool.BeginTx(ctx, pgx.TxOptions{})

	if err != nil {
		return domain.Organization{}, fmt.Errorf("begin organization creation: %w", err)
	}

	defer func() {
		_ = transaction.Rollback(context.WithoutCancel(ctx))
	}()

	queries := s.queries.WithTx(transaction)
	row, err := queries.CreateOrganization(ctx, string(name))

	if err != nil {
		return domain.Organization{}, fmt.Errorf("insert organization: %w", err)
	}

	if err := queries.CreateOwnerMembership(ctx, sqlc.CreateOwnerMembershipParams{
		OrganizationID: row.ID,
		UserID:         uuid.UUID(ownerID),
	}); err != nil {
		return domain.Organization{}, fmt.Errorf("insert organization owner membership: %w", err)
	}

	if err := transaction.Commit(ctx); err != nil {
		return domain.Organization{}, fmt.Errorf("commit organization creation: %w", err)
	}

	return domain.Organization{
		ID:        domain.OrgID(row.ID),
		Name:      domain.OrganizationName(row.Name),
		Role:      domain.OrgRoleOwner,
		CreatedAt: row.CreatedAt.Time,
	}, nil
}

func (s *OrganizationStore) GetForUser(ctx context.Context, organizationID domain.OrgID, userID domain.UserID) (domain.Organization, error) {
	row, err := s.queries.GetOrganizationForUser(ctx, sqlc.GetOrganizationForUserParams{
		ID:     uuid.UUID(organizationID),
		UserID: uuid.UUID(userID),
	})

	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Organization{}, domain.ErrMembershipNotFound
	}

	if err != nil {
		return domain.Organization{}, fmt.Errorf("select organization for member: %w", err)
	}

	role, err := domain.ParseOrgRole(row.Role)

	if err != nil {
		return domain.Organization{}, err
	}

	return domain.Organization{
		ID:        domain.OrgID(row.ID),
		Name:      domain.OrganizationName(row.Name),
		Role:      role,
		CreatedAt: row.CreatedAt.Time,
	}, nil
}

func (s *OrganizationStore) ListForUser(
	ctx context.Context,
	userID domain.UserID,
	after *domain.OrgID,
	limit int,
) ([]domain.Organization, bool, error) {
	if err := validateRepositoryPageLimit(limit); err != nil {
		return nil, false, err
	}

	if after == nil {
		rows, err := s.queries.ListOrganizationsForUser(ctx, sqlc.ListOrganizationsForUserParams{
			UserID: uuid.UUID(userID),
			Limit:  int32(limit + 1),
		})

		if err != nil {
			return nil, false, fmt.Errorf("list organizations for member: %w", err)
		}

		return organizationPage(rows, limit)
	}

	rows, err := s.queries.ListOrganizationsForUserAfter(ctx, sqlc.ListOrganizationsForUserAfterParams{
		UserID: uuid.UUID(userID),
		ID:     uuid.UUID(*after),
		Limit:  int32(limit + 1),
	})

	if err != nil {
		return nil, false, fmt.Errorf("list organizations after cursor: %w", err)
	}

	count := min(len(rows), limit)
	organizations := make([]domain.Organization, 0, count)

	for _, row := range rows[:count] {
		organization, err := organizationFromFields(row.ID, row.Name, row.Role, row.CreatedAt)

		if err != nil {
			return nil, false, err
		}

		organizations = append(organizations, organization)
	}

	return organizations, len(rows) > limit, nil
}

func (s *OrganizationStore) RoleFor(ctx context.Context, organizationID domain.OrgID, userID domain.UserID) (domain.OrgRole, error) {
	role, err := s.queries.GetOrganizationMembershipRole(ctx, sqlc.GetOrganizationMembershipRoleParams{
		OrganizationID: uuid.UUID(organizationID),
		UserID:         uuid.UUID(userID),
	})

	if errors.Is(err, pgx.ErrNoRows) {
		return "", domain.ErrMembershipNotFound
	}

	if err != nil {
		return "", fmt.Errorf("select organization membership role: %w", err)
	}

	return domain.ParseOrgRole(role)
}

func (s *OrganizationStore) ListMembers(
	ctx context.Context,
	organizationID domain.OrgID,
	after *domain.UserID,
	limit int,
) ([]domain.Member, bool, error) {
	if err := validateRepositoryPageLimit(limit); err != nil {
		return nil, false, err
	}

	members := make([]domain.Member, 0, limit+1)

	if after == nil {
		rows, err := s.queries.ListOrganizationMembers(ctx, sqlc.ListOrganizationMembersParams{
			OrganizationID: uuid.UUID(organizationID),
			Limit:          int32(limit + 1),
		})

		if err != nil {
			return nil, false, fmt.Errorf("list organization members: %w", err)
		}

		for _, row := range rows {
			member, err := memberFromRow(row.UserID, row.Username, row.Role, row.JoinedAt)

			if err != nil {
				return nil, false, err
			}

			members = append(members, member)
		}
	} else {
		rows, err := s.queries.ListOrganizationMembersAfter(ctx, sqlc.ListOrganizationMembersAfterParams{
			OrganizationID: uuid.UUID(organizationID),
			UserID:         uuid.UUID(*after),
			Limit:          int32(limit + 1),
		})

		if err != nil {
			return nil, false, fmt.Errorf("list organization members after cursor: %w", err)
		}

		for _, row := range rows {
			member, err := memberFromRow(row.UserID, row.Username, row.Role, row.JoinedAt)

			if err != nil {
				return nil, false, err
			}

			members = append(members, member)
		}
	}

	if len(members) <= limit {
		return members, false, nil
	}

	return members[:limit], true, nil
}

func (s *OrganizationStore) GetMember(ctx context.Context, organizationID domain.OrgID, userID domain.UserID) (domain.Member, error) {
	row, err := s.queries.GetOrganizationMember(ctx, sqlc.GetOrganizationMemberParams{
		OrganizationID: uuid.UUID(organizationID),
		UserID:         uuid.UUID(userID),
	})

	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Member{}, domain.ErrMembershipNotFound
	}

	if err != nil {
		return domain.Member{}, fmt.Errorf("select organization member: %w", err)
	}

	return memberFromRow(row.UserID, row.Username, row.Role, row.JoinedAt)
}

func (s *OrganizationStore) SetRole(
	ctx context.Context,
	organizationID domain.OrgID,
	userID domain.UserID,
	role domain.OrgRole,
) error {
	updated, err := s.queries.SetOrganizationMemberRole(ctx, sqlc.SetOrganizationMemberRoleParams{
		OrganizationID: uuid.UUID(organizationID),
		UserID:         uuid.UUID(userID),
		Role:           string(role),
	})

	if err != nil {
		return fmt.Errorf("update organization member role: %w", err)
	}

	if updated == 1 {
		return nil
	}

	currentRole, err := s.RoleFor(ctx, organizationID, userID)

	if err != nil {
		return err
	}

	if currentRole == domain.OrgRoleOwner {
		return domain.ErrOwnerRoleProtected
	}

	return domain.ErrMembershipNotFound
}

func (s *OrganizationStore) Create(
	ctx context.Context,
	organizationID domain.OrgID,
	createdBy domain.UserID,
	role domain.OrgRole,
	tokenHash domain.TokenHash,
	createdAt, expiresAt time.Time,
) (domain.InvitationID, error) {
	id, err := s.queries.CreateOrganizationInvitation(ctx, sqlc.CreateOrganizationInvitationParams{
		OrganizationID:  uuid.UUID(organizationID),
		TokenHash:       tokenHash[:],
		Role:            string(role),
		CreatedByUserID: uuid.UUID(createdBy),
		CreatedAt: pgtype.Timestamptz{
			Time:  createdAt,
			Valid: true,
		},
		ExpiresAt: pgtype.Timestamptz{
			Time:  expiresAt,
			Valid: true,
		},
	})

	if err != nil {
		var postgresError *pgconn.PgError

		if errors.As(err, &postgresError) && postgresError.Code == "23505" && postgresError.ConstraintName == "organization_invitations_token_hash_key" {
			return domain.InvitationID{}, domain.ErrInvitationConflict
		}

		return domain.InvitationID{}, fmt.Errorf("insert organization invitation: %w", err)
	}

	return domain.InvitationID(id), nil
}

func (s *OrganizationStore) Consume(
	ctx context.Context,
	userID domain.UserID,
	tokenHash domain.TokenHash,
	now time.Time,
) (domain.OrgID, domain.OrgRole, error) {
	transaction, err := s.pool.BeginTx(ctx, pgx.TxOptions{})

	if err != nil {
		return domain.OrgID{}, "", fmt.Errorf("begin invitation consumption: %w", err)
	}

	defer func() {
		_ = transaction.Rollback(context.WithoutCancel(ctx))
	}()

	queries := s.queries.WithTx(transaction)
	invitation, err := queries.GetOrganizationInvitationForUpdate(ctx, tokenHash[:])

	if errors.Is(err, pgx.ErrNoRows) {
		return domain.OrgID{}, "", domain.ErrInvitationNotFound
	}

	if err != nil {
		return domain.OrgID{}, "", fmt.Errorf("lock organization invitation: %w", err)
	}

	if invitation.ConsumedAt.Valid {
		return domain.OrgID{}, "", domain.ErrInvitationUsed
	}

	if !invitation.ExpiresAt.Valid {
		return domain.OrgID{}, "", errors.New("organization invitation has no expiry")
	}

	if !invitation.ExpiresAt.Time.After(now) {
		return domain.OrgID{}, "", domain.ErrInvitationExpired
	}

	consumedAt := pgtype.Timestamptz{
		Time:  now,
		Valid: true,
	}
	updated, err := queries.MarkOrganizationInvitationConsumed(ctx, sqlc.MarkOrganizationInvitationConsumedParams{
		ID:         invitation.ID,
		ConsumedAt: consumedAt,
		ConsumedByUserID: pgtype.UUID{
			Bytes: uuid.UUID(userID),
			Valid: true,
		},
	})

	if err != nil {
		return domain.OrgID{}, "", fmt.Errorf("mark organization invitation consumed: %w", err)
	}

	if updated != 1 {
		return domain.OrgID{}, "", domain.ErrInvitationUsed
	}

	role, err := domain.ParseAssignableOrgRole(invitation.Role)

	if err != nil {
		return domain.OrgID{}, "", err
	}

	if err := queries.InsertInvitationMembership(ctx, sqlc.InsertInvitationMembershipParams{
		OrganizationID: invitation.OrganizationID,
		UserID:         uuid.UUID(userID),
		Role:           string(role),
	}); err != nil {
		var postgresError *pgconn.PgError

		if errors.As(err, &postgresError) && postgresError.Code == "23505" && postgresError.ConstraintName == "organization_memberships_pkey" {
			return domain.OrgID{}, "", domain.ErrMembershipConflict
		}

		return domain.OrgID{}, "", fmt.Errorf("insert invited organization membership: %w", err)
	}

	if err := transaction.Commit(ctx); err != nil {
		return domain.OrgID{}, "", fmt.Errorf("commit invitation consumption: %w", err)
	}

	return domain.OrgID(invitation.OrganizationID), role, nil
}

func organizationPage(rows []sqlc.ListOrganizationsForUserRow, limit int) ([]domain.Organization, bool, error) {
	count := min(len(rows), limit)
	organizations := make([]domain.Organization, 0, count)

	for _, row := range rows[:count] {
		organization, err := organizationFromFields(row.ID, row.Name, row.Role, row.CreatedAt)

		if err != nil {
			return nil, false, err
		}

		organizations = append(organizations, organization)
	}

	return organizations, len(rows) > limit, nil
}

func organizationFromFields(
	id uuid.UUID,
	name, role string,
	createdAt pgtype.Timestamptz,
) (domain.Organization, error) {
	parsedRole, err := domain.ParseOrgRole(role)

	if err != nil {
		return domain.Organization{}, err
	}

	return domain.Organization{
		ID:        domain.OrgID(id),
		Name:      domain.OrganizationName(name),
		Role:      parsedRole,
		CreatedAt: createdAt.Time,
	}, nil
}

func memberFromRow(
	userID uuid.UUID,
	username, role string,
	joinedAt pgtype.Timestamptz,
) (domain.Member, error) {
	parsedRole, err := domain.ParseOrgRole(role)

	if err != nil {
		return domain.Member{}, err
	}

	return domain.Member{
		UserID:   domain.UserID(userID),
		Username: domain.Username(username),
		Role:     parsedRole,
		JoinedAt: joinedAt.Time,
	}, nil
}

func validateRepositoryPageLimit(limit int) error {
	if limit < 1 || limit > 100 {
		return domain.ErrInvalidPageLimit
	}

	return nil
}

var _ outbound.OrganizationRepository = (*OrganizationStore)(nil)

var _ outbound.InvitationStore = (*OrganizationStore)(nil)
