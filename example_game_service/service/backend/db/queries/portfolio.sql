-- name: CreatePortfolio :one
INSERT INTO portfolios (owner_user_id, name)
VALUES ($1, $2)
RETURNING id, owner_user_id, name, created_at;

-- name: GetPortfolioByID :one
SELECT id, owner_user_id, name, created_at
FROM portfolios
WHERE id = $1;

-- name: ListOwnedPortfolios :many
SELECT id, owner_user_id, name, created_at
FROM portfolios
WHERE owner_user_id = $1
ORDER BY id ASC
LIMIT $2;

-- name: ListOwnedPortfoliosAfter :many
SELECT id, owner_user_id, name, created_at
FROM portfolios
WHERE owner_user_id = $1 AND id > $2
ORDER BY id ASC
LIMIT $3;
