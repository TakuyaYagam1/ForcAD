package v1

import (
	"context"

	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/middleware"
	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/google/uuid"
)

func (h *Handler) CreateOrganization(ctx context.Context, request *api.CreateOrganizationRequest) (*api.Organization, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	organization, err := h.organizations.CreateOrganization(ctx, userID, request.Name)

	if err != nil {
		return nil, err
	}

	response := organizationToAPI(organization)
	return &response, nil
}

func (h *Handler) GetOrganization(ctx context.Context, params api.GetOrganizationParams) (*api.Organization, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	organization, err := h.organizations.GetOrganization(ctx, userID, domain.OrgID(params.OrganizationID))

	if err != nil {
		return nil, err
	}

	response := organizationToAPI(organization)
	return &response, nil
}

func (h *Handler) ListOrganizations(ctx context.Context, params api.ListOrganizationsParams) (*api.OrganizationList, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	organizations, nextCursor, err := h.organizations.ListOrganizations(ctx, userID, params.Limit.Or(50), params.Cursor.Value)

	if err != nil {
		return nil, err
	}

	items := make([]api.Organization, len(organizations))

	for index, organization := range organizations {
		items[index] = organizationToAPI(organization)
	}

	return &api.OrganizationList{
		Items:      items,
		NextCursor: optionalCursor(nextCursor),
	}, nil
}

func (h *Handler) CreateInvitation(ctx context.Context, request *api.CreateInvitationRequest, params api.CreateInvitationParams) (*api.Invitation, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	invitation, err := h.organizations.CreateInvitation(ctx, userID, domain.OrgID(params.OrganizationID), domain.OrgRole(request.Role))

	if err != nil {
		return nil, err
	}

	response := api.Invitation{
		ID:             uuid.UUID(invitation.ID),
		OrganizationID: uuid.UUID(invitation.OrganizationID),
		Token:          invitation.Token,
		Role:           api.InvitationRole(invitation.Role),
		ExpiresAt:      invitation.ExpiresAt,
	}
	return &response, nil
}

func (h *Handler) AcceptInvitation(ctx context.Context, request *api.AcceptInvitationRequest) (*api.OrganizationMembership, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	membership, err := h.organizations.AcceptInvitation(ctx, userID, request.Token)

	if err != nil {
		return nil, err
	}

	response := api.OrganizationMembership{
		OrganizationID:   uuid.UUID(membership.OrganizationID),
		OrganizationName: string(membership.OrganizationName),
		Role:             api.OrganizationMembershipRole(membership.Role),
	}
	return &response, nil
}

func (h *Handler) ListMembers(ctx context.Context, params api.ListMembersParams) (*api.MemberList, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	members, nextCursor, err := h.organizations.ListMembers(ctx, userID, domain.OrgID(params.OrganizationID), params.Limit.Or(50), params.Cursor.Value)

	if err != nil {
		return nil, err
	}

	items := make([]api.Member, len(members))

	for index, member := range members {
		items[index] = memberToAPI(member)
	}

	return &api.MemberList{
		Items:      items,
		NextCursor: optionalCursor(nextCursor),
	}, nil
}

func (h *Handler) UpdateMemberRole(ctx context.Context, request *api.UpdateMemberRoleRequest, params api.UpdateMemberRoleParams) (*api.Member, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	member, err := h.organizations.UpdateMemberRole(ctx, userID, domain.OrgID(params.OrganizationID), domain.UserID(params.UserID), domain.OrgRole(request.Role))

	if err != nil {
		return nil, err
	}

	response := memberToAPI(member)
	return &response, nil
}

func currentUserID(ctx context.Context) (domain.UserID, error) {
	principal, err := middleware.CurrentPrincipal(ctx)

	if err != nil {
		return domain.UserID{}, err
	}

	return principal.UserID, nil
}

func organizationToAPI(organization domain.Organization) api.Organization {
	return api.Organization{
		ID:        uuid.UUID(organization.ID),
		Name:      string(organization.Name),
		Role:      api.OrganizationRole(organization.Role),
		CreatedAt: organization.CreatedAt,
	}
}

func memberToAPI(member domain.Member) api.Member {
	return api.Member{
		UserID:   uuid.UUID(member.UserID),
		Username: string(member.Username),
		Role:     api.MemberRole(member.Role),
		JoinedAt: member.JoinedAt,
	}
}

func optionalCursor(value string) api.OptString {
	if value == "" {
		return api.OptString{}
	}

	return api.NewOptString(value)
}
