-- name: GetCredentialSigningKey :one
SELECT private_key, public_key
FROM credential_signing_keys
WHERE singleton = true;

-- name: CreateCredentialSigningKey :exec
INSERT INTO credential_signing_keys (singleton, private_key, public_key)
VALUES (true, $1, $2)
ON CONFLICT (singleton) DO NOTHING;

-- name: CreateQualificationSchema :one
INSERT INTO qualification_schemas (organization_id, name, claims)
VALUES (sqlc.arg(organization_id), sqlc.arg(name), sqlc.arg(claims)::jsonb)
RETURNING id, organization_id, name, claims, created_at;

-- name: GetQualificationSchema :one
SELECT id, organization_id, name, claims, created_at
FROM qualification_schemas
WHERE id = $1;


-- name: ListQualificationSchemas :many
SELECT id, organization_id, name, claims, created_at
FROM qualification_schemas
WHERE organization_id = $1
ORDER BY id ASC
LIMIT $2;

-- name: ListQualificationSchemasAfter :many
SELECT id, organization_id, name, claims, created_at
FROM qualification_schemas
WHERE organization_id = $1 AND id > $2
ORDER BY id ASC
LIMIT $3;
-- name: CreateCredential :one
INSERT INTO credentials (
    schema_id, issuer_organization_id, holder_user_id, merkle_root, issuer_public_key, signature, issued_at
)
VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING id, schema_id, issuer_organization_id, holder_user_id, merkle_root, issuer_public_key, signature, issued_at;

-- name: CreateCredentialClaim :exec
INSERT INTO credential_claims (credential_id, claim_index, name, value_type, visibility, value)
VALUES ($1, $2, $3, $4, $5, $6);

-- name: GetCredential :one
SELECT id, schema_id, issuer_organization_id, holder_user_id, merkle_root, issuer_public_key, signature, issued_at
FROM credentials
WHERE id = $1;

-- name: GetCredentialClaims :many
SELECT claim_index, name, value_type, visibility, value
FROM credential_claims
WHERE credential_id = $1
ORDER BY claim_index ASC;

-- name: ListIssuedCredentials :many
SELECT c.id,
       c.schema_id,
       qs.name AS schema_name,
       c.issuer_organization_id,
       o.name AS issuer_organization_name,
       c.holder_user_id,
       u.username AS holder_username,
       c.issued_at
FROM credentials AS c
JOIN qualification_schemas AS qs ON qs.id = c.schema_id
JOIN organizations AS o ON o.id = c.issuer_organization_id
JOIN users AS u ON u.id = c.holder_user_id
WHERE c.issuer_organization_id = $1
ORDER BY c.id ASC
LIMIT $2;

-- name: ListIssuedCredentialsAfter :many
SELECT c.id,
       c.schema_id,
       qs.name AS schema_name,
       c.issuer_organization_id,
       o.name AS issuer_organization_name,
       c.holder_user_id,
       u.username AS holder_username,
       c.issued_at
FROM credentials AS c
JOIN qualification_schemas AS qs ON qs.id = c.schema_id
JOIN organizations AS o ON o.id = c.issuer_organization_id
JOIN users AS u ON u.id = c.holder_user_id
WHERE c.issuer_organization_id = $1 AND c.id > $2
ORDER BY c.id ASC
LIMIT $3;

-- name: ListHeldCredentials :many
SELECT c.id,
       c.schema_id,
       qs.name AS schema_name,
       c.issuer_organization_id,
       o.name AS issuer_organization_name,
       c.holder_user_id,
       u.username AS holder_username,
       c.issued_at
FROM credentials AS c
JOIN qualification_schemas AS qs ON qs.id = c.schema_id
JOIN organizations AS o ON o.id = c.issuer_organization_id
JOIN users AS u ON u.id = c.holder_user_id
WHERE c.holder_user_id = $1
ORDER BY c.id ASC
LIMIT $2;

-- name: ListHeldCredentialsAfter :many
SELECT c.id,
       c.schema_id,
       qs.name AS schema_name,
       c.issuer_organization_id,
       o.name AS issuer_organization_name,
       c.holder_user_id,
       u.username AS holder_username,
       c.issued_at
FROM credentials AS c
JOIN qualification_schemas AS qs ON qs.id = c.schema_id
JOIN organizations AS o ON o.id = c.issuer_organization_id
JOIN users AS u ON u.id = c.holder_user_id
WHERE c.holder_user_id = $1 AND c.id > $2
ORDER BY c.id ASC
LIMIT $3;

-- name: GetCredentialIssuerPublicKey :one
SELECT issuer_public_key
FROM credentials
WHERE id = $1;


-- name: GetPublicCredentialProof :many
SELECT c.id, c.schema_id, c.issuer_organization_id, c.holder_user_id,
       c.merkle_root, c.issuer_public_key, c.signature, c.issued_at,
       claims.claim_index, claims.name, claims.value_type, claims.visibility, claims.value
FROM credentials AS c
JOIN credential_claims AS requested
  ON requested.credential_id = c.id AND requested.name = $2 AND requested.visibility = 'public'
JOIN credential_claims AS claims ON claims.credential_id = c.id
WHERE c.id = $1
ORDER BY claims.claim_index ASC;

-- name: GetHolderCredentialProof :many
SELECT c.id, c.schema_id, c.issuer_organization_id, c.holder_user_id,
       c.merkle_root, c.issuer_public_key, c.signature, c.issued_at,
       claims.claim_index, claims.name, claims.value_type, claims.visibility, claims.value
FROM credentials AS c
JOIN credential_claims AS requested
  ON requested.credential_id = c.id AND requested.name = $3
JOIN credential_claims AS claims ON claims.credential_id = c.id
WHERE c.holder_user_id = $1 AND c.id = $2
ORDER BY claims.claim_index ASC;

-- name: GetCredentialEvidence :one
SELECT value
FROM credential_claims
WHERE credential_id = $1 AND name = 'evidence_note' AND visibility = 'private';

-- name: CreateEvidenceGrant :exec
INSERT INTO evidence_grants (token_hash, user_id, credential_id, created_at, expires_at)
VALUES ($1, $2, $3, $4, $5);

-- name: ConsumeEvidenceGrant :execrows
UPDATE evidence_grants
SET consumed_at = clock_timestamp()
WHERE token_hash = $1
  AND user_id = $2
  AND credential_id = $3
  AND consumed_at IS NULL
  AND expires_at > clock_timestamp();
