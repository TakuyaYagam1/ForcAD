-- name: CreateOrganization :one
INSERT INTO organizations (name)
VALUES ($1)
RETURNING id, name, created_at;

-- name: CreateOwnerMembership :exec
INSERT INTO organization_memberships (organization_id, user_id, role)
VALUES ($1, $2, 'owner');

-- name: GetOrganizationForUser :one
SELECT o.id, o.name, m.role, o.created_at
FROM organizations AS o
JOIN organization_memberships AS m ON m.organization_id = o.id
WHERE o.id = $1 AND m.user_id = $2;

-- name: ListOrganizationsForUser :many
SELECT o.id, o.name, m.role, o.created_at
FROM organizations AS o
JOIN organization_memberships AS m ON m.organization_id = o.id
WHERE m.user_id = $1
ORDER BY o.id ASC
LIMIT $2;

-- name: ListOrganizationsForUserAfter :many
SELECT o.id, o.name, m.role, o.created_at
FROM organizations AS o
JOIN organization_memberships AS m ON m.organization_id = o.id
WHERE m.user_id = $1 AND o.id > $2
ORDER BY o.id ASC
LIMIT $3;

-- name: GetOrganizationMembershipRole :one
SELECT role
FROM organization_memberships
WHERE organization_id = $1 AND user_id = $2;

-- name: ListOrganizationMembers :many
SELECT m.user_id, u.username, m.role, m.joined_at
FROM organization_memberships AS m
JOIN users AS u ON u.id = m.user_id
WHERE m.organization_id = $1
ORDER BY m.user_id ASC
LIMIT $2;

-- name: ListOrganizationMembersAfter :many
SELECT m.user_id, u.username, m.role, m.joined_at
FROM organization_memberships AS m
JOIN users AS u ON u.id = m.user_id
WHERE m.organization_id = $1 AND m.user_id > $2
ORDER BY m.user_id ASC
LIMIT $3;

-- name: GetOrganizationMember :one
SELECT m.user_id, u.username, m.role, m.joined_at
FROM organization_memberships AS m
JOIN users AS u ON u.id = m.user_id
WHERE m.organization_id = $1 AND m.user_id = $2;

-- name: SetOrganizationMemberRole :execrows
UPDATE organization_memberships
SET role = $3
WHERE organization_id = $1 AND user_id = $2 AND role <> 'owner';

-- name: CreateOrganizationInvitation :one
INSERT INTO organization_invitations (organization_id, token_hash, role, created_by_user_id, created_at, expires_at)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING id;

-- name: GetOrganizationInvitationForUpdate :one
SELECT id, organization_id, role, expires_at, consumed_at
FROM organization_invitations
WHERE token_hash = $1
FOR UPDATE;

-- name: MarkOrganizationInvitationConsumed :execrows
UPDATE organization_invitations
SET consumed_at = $2, consumed_by_user_id = $3
WHERE id = $1 AND consumed_at IS NULL;

-- name: InsertInvitationMembership :exec
INSERT INTO organization_memberships (organization_id, user_id, role)
VALUES ($1, $2, $3);
