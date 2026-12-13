package domain

import (
	"encoding/base64"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

var (
	ErrInvalidOrganizationName = errors.New("domain: invalid organization name")
	ErrInvalidOrgRole          = errors.New("domain: invalid organization role")
	ErrInvalidCursor           = errors.New("domain: invalid pagination cursor")
	ErrInvalidPageLimit        = errors.New("domain: invalid page limit")
	ErrOrganizationNotFound    = errors.New("domain: organization not found")
	ErrMembershipNotFound      = errors.New("domain: organization membership not found")
	ErrPermissionDenied        = errors.New("domain: permission denied")
	ErrInvalidInvitationToken  = errors.New("domain: invalid invitation token")
	ErrInvitationNotFound      = errors.New("domain: invitation not found")
	ErrInvitationExpired       = errors.New("domain: invitation expired")
	ErrInvitationUsed          = errors.New("domain: invitation already used")
	ErrInvitationConflict      = errors.New("domain: invitation conflict")
	ErrMembershipConflict      = errors.New("domain: membership conflict")
	ErrOwnerRoleProtected      = errors.New("domain: owner role is protected")
)

const (
	organizationNameMaxRunes = 128
	organizationCursorPrefix = "org1."
	memberCursorPrefix       = "mem1."
	cursorMaxLength          = 256
)

type OrgID uuid.UUID

func (id OrgID) String() string {
	return uuid.UUID(id).String()
}

func ParseOrgID(value string) (OrgID, error) {
	id, err := uuid.Parse(value)

	if err != nil {
		return OrgID{}, err
	}

	return OrgID(id), nil
}

type InvitationID uuid.UUID

func (id InvitationID) String() string {
	return uuid.UUID(id).String()
}

type OrganizationName string

func NormalizeOrganizationName(value string) (OrganizationName, error) {
	value = strings.TrimSpace(value)

	if !utf8.ValidString(value) || utf8.RuneCountInString(value) == 0 || utf8.RuneCountInString(value) > organizationNameMaxRunes {
		return "", ErrInvalidOrganizationName
	}

	for _, character := range value {
		if unicode.IsControl(character) {
			return "", ErrInvalidOrganizationName
		}
	}

	return OrganizationName(value), nil
}

type OrgRole string

const (
	OrgRoleOwner  OrgRole = "owner"
	OrgRoleIssuer OrgRole = "issuer"
	OrgRoleMember OrgRole = "member"
)

func ParseOrgRole(value string) (OrgRole, error) {
	role := OrgRole(value)

	switch role {
	case OrgRoleOwner, OrgRoleIssuer, OrgRoleMember:
		return role, nil
	default:
		return "", ErrInvalidOrgRole
	}
}

func ParseAssignableOrgRole(value string) (OrgRole, error) {
	role, err := ParseOrgRole(value)

	if err != nil || role == OrgRoleOwner {
		return "", ErrInvalidOrgRole
	}

	return role, nil
}

type Organization struct {
	ID        OrgID
	Name      OrganizationName
	Role      OrgRole
	CreatedAt time.Time
}

type Member struct {
	UserID   UserID
	Username Username
	Role     OrgRole
	JoinedAt time.Time
}

type OrganizationMembership struct {
	OrganizationID   OrgID
	OrganizationName OrganizationName
	Role             OrgRole
}

type Invitation struct {
	ID             InvitationID
	OrganizationID OrgID
	Token          string
	Role           OrgRole
	ExpiresAt      time.Time
}

func EncodeOrgCursor(id OrgID) string {
	value := uuid.UUID(id)
	return organizationCursorPrefix + base64.RawURLEncoding.EncodeToString(value[:])
}

func ParseOrgCursor(value string) (OrgID, error) {
	id, err := parseCursor(value, organizationCursorPrefix)

	if err != nil {
		return OrgID{}, err
	}

	return OrgID(id), nil
}

func EncodeMemberCursor(id UserID) string {
	value := uuid.UUID(id)
	return memberCursorPrefix + base64.RawURLEncoding.EncodeToString(value[:])
}

func ParseMemberCursor(value string) (UserID, error) {
	id, err := parseCursor(value, memberCursorPrefix)

	if err != nil {
		return UserID{}, err
	}

	return UserID(id), nil
}

func parseCursor(value, prefix string) (uuid.UUID, error) {
	if len(value) > cursorMaxLength || !strings.HasPrefix(value, prefix) {
		return uuid.Nil, ErrInvalidCursor
	}

	encoded := strings.TrimPrefix(value, prefix)

	if len(encoded) != base64.RawURLEncoding.EncodedLen(16) {
		return uuid.Nil, ErrInvalidCursor
	}

	raw, err := base64.RawURLEncoding.DecodeString(encoded)

	if err != nil || len(raw) != 16 || base64.RawURLEncoding.EncodeToString(raw) != encoded {
		return uuid.Nil, ErrInvalidCursor
	}

	id, err := uuid.FromBytes(raw)

	if err != nil || id == uuid.Nil {
		return uuid.Nil, ErrInvalidCursor
	}

	return id, nil
}
