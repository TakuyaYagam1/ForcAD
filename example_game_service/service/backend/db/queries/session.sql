-- name: CreateSession :exec
INSERT INTO refresh_sessions (user_id, token_hash, expires_at)
VALUES ($1, $2, $3);

-- name: GetSessionForUpdate :one
SELECT user_id, expires_at, revoked_at
FROM refresh_sessions
WHERE token_hash = $1
FOR UPDATE;

-- name: MarkSessionRotated :execrows
UPDATE refresh_sessions
SET revoked_at = clock_timestamp(), replaced_by_hash = $2
WHERE token_hash = $1
  AND revoked_at IS NULL
  AND expires_at > clock_timestamp();

-- name: MarkSessionRevoked :execrows
UPDATE refresh_sessions
SET revoked_at = clock_timestamp()
WHERE token_hash = $1
  AND revoked_at IS NULL;

-- name: GetAccessSigningKey :one
SELECT private_key, public_key
FROM access_signing_keys
WHERE singleton = true;

-- name: InsertAccessSigningKey :exec
INSERT INTO access_signing_keys (singleton, private_key, public_key)
VALUES (true, $1, $2)
ON CONFLICT (singleton) DO NOTHING;
