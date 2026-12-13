package postgres

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/subtle"
	"errors"
	"fmt"
	"sync"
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

type UserStore struct {
	queries *sqlc.Queries
}

func NewUserStore(pool *pgxpool.Pool) *UserStore {
	return &UserStore{
		queries: sqlc.New(pool),
	}
}

type SessionStore struct {
	pool       *pgxpool.Pool
	queries    *sqlc.Queries
	keyMu      sync.Mutex
	currentKey domain.AccessKey
	keyLoaded  bool
}

func NewSessionStore(pool *pgxpool.Pool) *SessionStore {
	return &SessionStore{
		pool:    pool,
		queries: sqlc.New(pool),
	}
}

func (s *UserStore) Create(ctx context.Context, username domain.Username, passwordHash domain.PasswordHash) (domain.User, error) {
	row, err := s.queries.CreateUser(ctx, sqlc.CreateUserParams{
		Username:     string(username),
		PasswordHash: string(passwordHash),
	})

	if err != nil {
		var postgresError *pgconn.PgError

		if errors.As(err, &postgresError) && postgresError.Code == "23505" && postgresError.ConstraintName == "users_username_unique" {
			return domain.User{}, domain.ErrUsernameConflict
		}

		return domain.User{}, fmt.Errorf("insert user: %w", err)
	}

	return userFromRow(row.ID, row.Username, row.PasswordHash, row.CreatedAt.Time), nil
}

func (s *UserStore) ByUsername(ctx context.Context, username domain.Username) (domain.User, error) {
	row, err := s.queries.GetUserByUsername(ctx, string(username))

	if errors.Is(err, pgx.ErrNoRows) {
		return domain.User{}, domain.ErrUserNotFound
	}

	if err != nil {
		return domain.User{}, fmt.Errorf("select user by username: %w", err)
	}

	return userFromRow(row.ID, row.Username, row.PasswordHash, row.CreatedAt.Time), nil
}

func (s *UserStore) ByID(ctx context.Context, id domain.UserID) (domain.User, error) {
	row, err := s.queries.GetUserByID(ctx, uuidFromUserID(id))

	if errors.Is(err, pgx.ErrNoRows) {
		return domain.User{}, domain.ErrUserNotFound
	}

	if err != nil {
		return domain.User{}, fmt.Errorf("select user by id: %w", err)
	}

	return userFromRow(row.ID, row.Username, row.PasswordHash, row.CreatedAt.Time), nil
}

func (s *SessionStore) Create(
	ctx context.Context,
	userID domain.UserID,
	tokenHash domain.TokenHash,
	expiresAt time.Time,
) error {
	if err := s.queries.CreateSession(ctx, sqlc.CreateSessionParams{
		UserID:    uuidFromUserID(userID),
		TokenHash: tokenHash[:],
		ExpiresAt: pgtype.Timestamptz{
			Time:  expiresAt,
			Valid: true,
		},
	}); err != nil {
		var postgresError *pgconn.PgError

		if errors.As(err, &postgresError) && postgresError.Code == "23505" {
			return domain.ErrSessionConflict
		}

		return fmt.Errorf("insert refresh session: %w", err)
	}

	return nil
}

func (s *SessionStore) Rotate(
	ctx context.Context,
	oldHash, newHash domain.TokenHash,
	expiresAt time.Time,
) (domain.UserID, error) {
	transaction, err := s.pool.BeginTx(ctx, pgx.TxOptions{})

	if err != nil {
		return domain.UserID{}, fmt.Errorf("begin refresh rotation: %w", err)
	}

	defer func() {
		_ = transaction.Rollback(context.WithoutCancel(ctx))
	}()

	queries := s.queries.WithTx(transaction)
	row, err := queries.GetSessionForUpdate(ctx, oldHash[:])

	if errors.Is(err, pgx.ErrNoRows) {
		return domain.UserID{}, domain.ErrSessionNotFound
	}

	if err != nil {
		return domain.UserID{}, fmt.Errorf("lock refresh session: %w", err)
	}

	if row.RevokedAt.Valid {
		return domain.UserID{}, domain.ErrSessionRevoked
	}

	updated, err := queries.MarkSessionRotated(ctx, sqlc.MarkSessionRotatedParams{
		TokenHash:      oldHash[:],
		ReplacedByHash: newHash[:],
	})

	if err != nil {
		return domain.UserID{}, fmt.Errorf("revoke old refresh session: %w", err)
	}

	if updated != 1 {
		return domain.UserID{}, domain.ErrSessionExpired
	}

	if err := queries.CreateSession(ctx, sqlc.CreateSessionParams{
		UserID:    row.UserID,
		TokenHash: newHash[:],
		ExpiresAt: pgtype.Timestamptz{
			Time:  expiresAt,
			Valid: true,
		},
	}); err != nil {
		var postgresError *pgconn.PgError

		if errors.As(err, &postgresError) && postgresError.Code == "23505" {
			return domain.UserID{}, domain.ErrSessionConflict
		}

		return domain.UserID{}, fmt.Errorf("insert replacement refresh session: %w", err)
	}

	if err := transaction.Commit(ctx); err != nil {
		return domain.UserID{}, fmt.Errorf("commit refresh rotation: %w", err)
	}

	return domain.UserID(row.UserID), nil
}

func (s *SessionStore) Revoke(ctx context.Context, tokenHash domain.TokenHash) error {
	transaction, err := s.pool.BeginTx(ctx, pgx.TxOptions{})

	if err != nil {
		return fmt.Errorf("begin refresh revocation: %w", err)
	}

	defer func() {
		_ = transaction.Rollback(context.WithoutCancel(ctx))
	}()

	queries := s.queries.WithTx(transaction)
	row, err := queries.GetSessionForUpdate(ctx, tokenHash[:])

	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ErrSessionNotFound
	}

	if err != nil {
		return fmt.Errorf("lock refresh session: %w", err)
	}

	if row.RevokedAt.Valid {
		return domain.ErrSessionRevoked
	}

	updated, err := queries.MarkSessionRevoked(ctx, tokenHash[:])

	if err != nil {
		return fmt.Errorf("revoke refresh session: %w", err)
	}

	if updated != 1 {
		return domain.ErrSessionRevoked
	}

	if err := transaction.Commit(ctx); err != nil {
		return fmt.Errorf("commit refresh revocation: %w", err)
	}

	return nil
}

func (s *SessionStore) Current(ctx context.Context) (domain.AccessKey, error) {
	s.keyMu.Lock()

	defer s.keyMu.Unlock()

	if s.keyLoaded {
		return s.currentKey, nil
	}

	row, err := s.queries.GetAccessSigningKey(ctx)

	if err == nil {
		key, err := accessKeyFromBytes(row.PrivateKey, row.PublicKey)

		if err != nil {
			return domain.AccessKey{}, err
		}

		s.currentKey, s.keyLoaded = key, true
		return key, nil
	}

	if !errors.Is(err, pgx.ErrNoRows) {
		return domain.AccessKey{}, fmt.Errorf("select access signing key: %w", err)
	}

	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)

	if err != nil {
		return domain.AccessKey{}, fmt.Errorf("generate access signing key: %w", err)
	}

	if err := s.queries.InsertAccessSigningKey(ctx, sqlc.InsertAccessSigningKeyParams{
		PrivateKey: privateKey,
		PublicKey:  publicKey,
	}); err != nil {
		return domain.AccessKey{}, fmt.Errorf("persist access signing key: %w", err)
	}

	row, err = s.queries.GetAccessSigningKey(ctx)

	if err != nil {
		return domain.AccessKey{}, fmt.Errorf("read persisted access signing key: %w", err)
	}

	key, err := accessKeyFromBytes(row.PrivateKey, row.PublicKey)

	if err != nil {
		return domain.AccessKey{}, err
	}

	s.currentKey, s.keyLoaded = key, true
	return key, nil
}

func accessKeyFromBytes(privateValue, publicValue []byte) (domain.AccessKey, error) {
	if len(privateValue) != ed25519.PrivateKeySize || len(publicValue) != ed25519.PublicKeySize {
		return domain.AccessKey{}, errors.New("persisted Ed25519 key has an invalid size")
	}

	privateKey := append(ed25519.PrivateKey(nil), privateValue...)
	publicKey := append(ed25519.PublicKey(nil), publicValue...)
	derived, ok := privateKey.Public().(ed25519.PublicKey)

	if !ok || subtle.ConstantTimeCompare(derived, publicKey) != 1 {
		return domain.AccessKey{}, errors.New("persisted Ed25519 key pair does not match")
	}

	return domain.AccessKey{
		PrivateKey: privateKey,
		PublicKey:  publicKey,
	}, nil
}

func userFromRow(
	id uuid.UUID,
	username, passwordHash string,
	createdAt time.Time,
) domain.User {
	return domain.User{
		ID:           domain.UserID(id),
		Username:     domain.Username(username),
		PasswordHash: domain.PasswordHash(passwordHash),
		CreatedAt:    createdAt,
	}
}

func uuidFromUserID(id domain.UserID) uuid.UUID {
	return uuid.UUID(id)
}

var _ outbound.UserRepository = (*UserStore)(nil)

var _ outbound.SessionStore = (*SessionStore)(nil)

var _ outbound.AccessKeyStore = (*SessionStore)(nil)
