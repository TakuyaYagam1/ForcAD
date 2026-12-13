package postgres

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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

var (
	errInvalidCredentialSigningKey = errors.New("postgres: invalid credential signing key")
	errInvalidEvidenceGrantToken   = errors.New("postgres: invalid evidence grant token")
)

type CredentialStore struct {
	pool    *pgxpool.Pool
	queries *sqlc.Queries
	tokens  io.Reader
}

func NewCredentialStore(pool *pgxpool.Pool) *CredentialStore {
	return &CredentialStore{
		pool:    pool,
		queries: sqlc.New(pool),
		tokens:  rand.Reader,
	}
}

func (s *CredentialStore) Current(ctx context.Context) (domain.CredentialSigningKey, error) {
	stored, err := s.queries.GetCredentialSigningKey(ctx)

	if errors.Is(err, pgx.ErrNoRows) {
		publicKey, privateKey, generateErr := ed25519.GenerateKey(rand.Reader)

		if generateErr != nil {
			return domain.CredentialSigningKey{}, fmt.Errorf("generate credential signing key: %w", generateErr)
		}

		if err := s.queries.CreateCredentialSigningKey(ctx, sqlc.CreateCredentialSigningKeyParams{
			PrivateKey: privateKey,
			PublicKey:  publicKey,
		}); err != nil {
			return domain.CredentialSigningKey{}, fmt.Errorf("persist credential signing key: %w", err)
		}

		stored, err = s.queries.GetCredentialSigningKey(ctx)
	}

	if err != nil {
		return domain.CredentialSigningKey{}, fmt.Errorf("load credential signing key: %w", err)
	}

	return credentialSigningKeyFromBytes(stored.PrivateKey, stored.PublicKey)
}

func (s *CredentialStore) CreateSchema(ctx context.Context, schema domain.QualificationSchema) (domain.QualificationSchema, error) {
	validated, err := domain.NewQualificationSchema(schema.OrganizationID, schema.Name, schema.Claims)

	if err != nil {
		return domain.QualificationSchema{}, err
	}

	claimsJSON, err := json.Marshal(validated.Claims)

	if err != nil {
		return domain.QualificationSchema{}, fmt.Errorf("encode qualification schema claims: %w", err)
	}

	row, err := s.queries.CreateQualificationSchema(ctx, sqlc.CreateQualificationSchemaParams{
		OrganizationID: uuid.UUID(validated.OrganizationID),
		Name:           validated.Name,
		Claims:         claimsJSON,
	})

	if isUniqueViolation(err) {
		return domain.QualificationSchema{}, domain.ErrQualificationSchemaConflict
	}

	if err != nil {
		return domain.QualificationSchema{}, fmt.Errorf("insert qualification schema: %w", err)
	}

	return qualificationSchemaFromRow(row.ID, row.OrganizationID, row.Name, row.Claims, row.CreatedAt.Time)
}

func (s *CredentialStore) Schema(ctx context.Context, schemaID domain.QualificationSchemaID) (domain.QualificationSchema, error) {
	row, err := s.queries.GetQualificationSchema(ctx, uuid.UUID(schemaID))

	if errors.Is(err, pgx.ErrNoRows) {
		return domain.QualificationSchema{}, domain.ErrQualificationSchemaNotFound
	}

	if err != nil {
		return domain.QualificationSchema{}, fmt.Errorf("select qualification schema: %w", err)
	}

	return qualificationSchemaFromRow(row.ID, row.OrganizationID, row.Name, row.Claims, row.CreatedAt.Time)
}

func (s *CredentialStore) ListSchemas(
	ctx context.Context,
	organizationID domain.OrgID,
	after *domain.QualificationSchemaID,
	limit int,
) ([]domain.QualificationSchema, bool, error) {
	if err := validateRepositoryPageLimit(limit); err != nil {
		return nil, false, err
	}

	var rows []sqlc.QualificationSchema
	var err error

	if after == nil {
		rows, err = s.queries.ListQualificationSchemas(ctx, sqlc.ListQualificationSchemasParams{
			OrganizationID: uuid.UUID(organizationID),
			Limit:          int32(limit + 1),
		})
	} else {
		rows, err = s.queries.ListQualificationSchemasAfter(ctx, sqlc.ListQualificationSchemasAfterParams{
			OrganizationID: uuid.UUID(organizationID),
			ID:             uuid.UUID(*after),
			Limit:          int32(limit + 1),
		})
	}

	if err != nil {
		return nil, false, fmt.Errorf("list qualification schemas: %w", err)
	}

	count := min(len(rows), limit)
	items := make([]domain.QualificationSchema, 0, count)

	for _, row := range rows[:count] {
		item, err := qualificationSchemaFromRow(row.ID, row.OrganizationID, row.Name, row.Claims, row.CreatedAt.Time)

		if err != nil {
			return nil, false, err
		}

		items = append(items, item)
	}

	return items, len(rows) > limit, nil
}

func (s *CredentialStore) Create(ctx context.Context, draft domain.CredentialDraft) (domain.Credential, error) {
	if uuid.UUID(draft.SchemaID) == uuid.Nil || uuid.UUID(draft.IssuerOrganizationID) == uuid.Nil ||
		uuid.UUID(draft.HolderID) == uuid.Nil || draft.IssuedAt.IsZero() ||
		domain.ValidateCredentialMaterial(draft.Claims, draft.MerkleRoot, draft.IssuerPublicKey, draft.Signature) != nil {
		return domain.Credential{}, domain.ErrInvalidCredential
	}

	transaction, err := s.pool.BeginTx(ctx, pgx.TxOptions{})

	if err != nil {
		return domain.Credential{}, fmt.Errorf("begin credential creation: %w", err)
	}

	defer func() {
		_ = transaction.Rollback(context.WithoutCancel(ctx))
	}()

	queries := s.queries.WithTx(transaction)
	row, err := queries.CreateCredential(ctx, sqlc.CreateCredentialParams{
		SchemaID:             uuid.UUID(draft.SchemaID),
		IssuerOrganizationID: uuid.UUID(draft.IssuerOrganizationID),
		HolderUserID:         uuid.UUID(draft.HolderID),
		MerkleRoot:           draft.MerkleRoot[:],
		IssuerPublicKey:      []byte(draft.IssuerPublicKey),
		Signature:            draft.Signature,
		IssuedAt: pgtype.Timestamptz{
			Time:  draft.IssuedAt,
			Valid: true,
		},
	})

	if err != nil {
		return domain.Credential{}, fmt.Errorf("insert credential metadata: %w", err)
	}

	for index, claim := range draft.Claims {
		if err := queries.CreateCredentialClaim(ctx, sqlc.CreateCredentialClaimParams{
			CredentialID: row.ID,
			ClaimIndex:   int16(index),
			Name:         string(claim.Name),
			ValueType:    string(claim.ValueType),
			Visibility:   string(claim.Visibility),
			Value:        claim.Value,
		}); err != nil {
			return domain.Credential{}, fmt.Errorf("insert credential claim %d: %w", index, err)
		}
	}

	if err := transaction.Commit(ctx); err != nil {
		return domain.Credential{}, fmt.Errorf("commit credential creation: %w", err)
	}

	return domain.Credential{
		ID:                   domain.CredentialID(row.ID),
		SchemaID:             draft.SchemaID,
		IssuerOrganizationID: draft.IssuerOrganizationID,
		HolderID:             draft.HolderID,
		Claims:               append([]domain.CredentialClaim(nil), draft.Claims...),
		MerkleRoot:           draft.MerkleRoot,
		IssuerPublicKey:      append(ed25519.PublicKey(nil), draft.IssuerPublicKey...),
		Signature:            append([]byte(nil), draft.Signature...),
		IssuedAt:             draft.IssuedAt,
	}, nil
}

func (s *CredentialStore) Credential(ctx context.Context, credentialID domain.CredentialID) (domain.Credential, error) {
	row, err := s.queries.GetCredential(ctx, uuid.UUID(credentialID))

	if errors.Is(err, pgx.ErrNoRows) {
		return domain.Credential{}, domain.ErrCredentialNotFound
	}

	if err != nil {
		return domain.Credential{}, fmt.Errorf("select credential: %w", err)
	}

	claims, err := s.credentialClaims(ctx, row.ID)

	if err != nil {
		return domain.Credential{}, err
	}

	return credentialFromFields(
		row.ID, row.SchemaID, row.IssuerOrganizationID, row.HolderUserID,
		row.MerkleRoot, row.IssuerPublicKey, row.Signature, row.IssuedAt.Time, claims,
	)
}

func (s *CredentialStore) ListIssued(
	ctx context.Context,
	organizationID domain.OrgID,
	after *domain.CredentialID,
	limit int,
) ([]domain.CredentialSummary, bool, error) {
	if err := validateRepositoryPageLimit(limit); err != nil {
		return nil, false, err
	}

	items := make([]domain.CredentialSummary, 0, limit+1)

	if after == nil {
		rows, err := s.queries.ListIssuedCredentials(ctx, sqlc.ListIssuedCredentialsParams{
			IssuerOrganizationID: uuid.UUID(organizationID),
			Limit:                int32(limit + 1),
		})

		if err != nil {
			return nil, false, fmt.Errorf("list issued credentials: %w", err)
		}

		for _, row := range rows {
			items = append(items, credentialSummaryFromFields(
				row.ID, row.SchemaID, row.SchemaName, row.IssuerOrganizationID,
				row.IssuerOrganizationName, row.HolderUserID, row.HolderUsername, row.IssuedAt.Time,
			))
		}
	} else {
		rows, err := s.queries.ListIssuedCredentialsAfter(ctx, sqlc.ListIssuedCredentialsAfterParams{
			IssuerOrganizationID: uuid.UUID(organizationID),
			ID:                   uuid.UUID(*after),
			Limit:                int32(limit + 1),
		})

		if err != nil {
			return nil, false, fmt.Errorf("list issued credentials after cursor: %w", err)
		}

		for _, row := range rows {
			items = append(items, credentialSummaryFromFields(
				row.ID, row.SchemaID, row.SchemaName, row.IssuerOrganizationID,
				row.IssuerOrganizationName, row.HolderUserID, row.HolderUsername, row.IssuedAt.Time,
			))
		}
	}

	hasMore := len(items) > limit

	if hasMore {
		items = items[:limit]
	}

	return items, hasMore, nil
}

func (s *CredentialStore) ListHeld(
	ctx context.Context,
	userID domain.UserID,
	after *domain.CredentialID,
	limit int,
) ([]domain.CredentialSummary, bool, error) {
	if err := validateRepositoryPageLimit(limit); err != nil {
		return nil, false, err
	}

	items := make([]domain.CredentialSummary, 0, limit+1)

	if after == nil {
		rows, err := s.queries.ListHeldCredentials(ctx, sqlc.ListHeldCredentialsParams{
			HolderUserID: uuid.UUID(userID),
			Limit:        int32(limit + 1),
		})

		if err != nil {
			return nil, false, fmt.Errorf("list held credentials: %w", err)
		}

		for _, row := range rows {
			items = append(items, credentialSummaryFromFields(
				row.ID, row.SchemaID, row.SchemaName, row.IssuerOrganizationID,
				row.IssuerOrganizationName, row.HolderUserID, row.HolderUsername, row.IssuedAt.Time,
			))
		}
	} else {
		rows, err := s.queries.ListHeldCredentialsAfter(ctx, sqlc.ListHeldCredentialsAfterParams{
			HolderUserID: uuid.UUID(userID),
			ID:           uuid.UUID(*after),
			Limit:        int32(limit + 1),
		})

		if err != nil {
			return nil, false, fmt.Errorf("list held credentials after cursor: %w", err)
		}

		for _, row := range rows {
			items = append(items, credentialSummaryFromFields(
				row.ID, row.SchemaID, row.SchemaName, row.IssuerOrganizationID,
				row.IssuerOrganizationName, row.HolderUserID, row.HolderUsername, row.IssuedAt.Time,
			))
		}
	}

	hasMore := len(items) > limit

	if hasMore {
		items = items[:limit]
	}

	return items, hasMore, nil
}

func (s *CredentialStore) PublicProof(ctx context.Context, credentialID domain.CredentialID, claimName domain.ClaimName) (domain.CredentialProof, error) {
	rows, err := s.queries.GetPublicCredentialProof(ctx, sqlc.GetPublicCredentialProofParams{
		ID:   uuid.UUID(credentialID),
		Name: string(claimName),
	})

	if err != nil {
		return domain.CredentialProof{}, fmt.Errorf("select public credential proof: %w", err)
	}

	if len(rows) == 0 {
		return s.publicProofNotFound(ctx, credentialID, claimName)
	}

	credential, err := credentialFromPublicProofRows(rows)

	if err != nil {
		return domain.CredentialProof{}, err
	}

	return credentialProofByIndex(credential, claimName)
}

func (s *CredentialStore) HolderProof(
	ctx context.Context,
	userID domain.UserID,
	credentialID domain.CredentialID,
	claimName domain.ClaimName,
) (domain.CredentialProof, error) {
	rows, err := s.queries.GetHolderCredentialProof(ctx, sqlc.GetHolderCredentialProofParams{
		HolderUserID: uuid.UUID(userID),
		ID:           uuid.UUID(credentialID),
		Name:         string(claimName),
	})

	if err != nil {
		return domain.CredentialProof{}, fmt.Errorf("select holder credential proof: %w", err)
	}

	if len(rows) == 0 {
		return s.holderProofNotFound(ctx, userID, credentialID, claimName)
	}

	credential, err := credentialFromHolderProofRows(rows)

	if err != nil {
		return domain.CredentialProof{}, err
	}

	return credentialProofByIndex(credential, claimName)
}

func (s *CredentialStore) IssuerPublicKey(ctx context.Context, credentialID domain.CredentialID) (ed25519.PublicKey, error) {
	publicKey, err := s.queries.GetCredentialIssuerPublicKey(ctx, uuid.UUID(credentialID))

	if errors.Is(err, pgx.ErrNoRows) {
		return nil, domain.ErrCredentialNotFound
	}

	if err != nil {
		return nil, fmt.Errorf("select credential issuer key: %w", err)
	}

	if len(publicKey) != ed25519.PublicKeySize {
		return nil, domain.ErrInvalidCredential
	}

	return append(ed25519.PublicKey(nil), publicKey...), nil
}

func (s *CredentialStore) Evidence(ctx context.Context, credentialID domain.CredentialID) (string, error) {
	value, err := s.queries.GetCredentialEvidence(ctx, uuid.UUID(credentialID))

	if errors.Is(err, pgx.ErrNoRows) {
		return "", domain.ErrCredentialNotFound
	}

	if err != nil {
		return "", fmt.Errorf("select credential evidence: %w", err)
	}

	return value, nil
}

func (s *CredentialStore) Issue(
	ctx context.Context,
	userID domain.UserID,
	credentialID domain.CredentialID,
	expiresAt time.Time,
) (domain.EvidenceGrant, error) {
	if uuid.UUID(userID) == uuid.Nil || uuid.UUID(credentialID) == uuid.Nil {
		return domain.EvidenceGrant{}, domain.ErrInvalidEvidenceGrant
	}

	createdAt := time.Now().UTC()

	if !expiresAt.After(createdAt) {
		return domain.EvidenceGrant{}, domain.ErrInvalidEvidenceGrant
	}

	rawToken := make([]byte, 32)

	if _, err := io.ReadFull(s.tokens, rawToken); err != nil {
		return domain.EvidenceGrant{}, fmt.Errorf("generate evidence grant: %w", err)
	}

	tokenHash := sha256.Sum256(rawToken)
	token := base64.RawURLEncoding.EncodeToString(rawToken)

	if err := s.queries.CreateEvidenceGrant(ctx, sqlc.CreateEvidenceGrantParams{
		TokenHash:    tokenHash[:],
		UserID:       uuid.UUID(userID),
		CredentialID: uuid.UUID(credentialID),
		CreatedAt: pgtype.Timestamptz{
			Time:  createdAt,
			Valid: true,
		},
		ExpiresAt: pgtype.Timestamptz{
			Time:  expiresAt,
			Valid: true,
		},
	}); err != nil {
		return domain.EvidenceGrant{}, fmt.Errorf("persist evidence grant: %w", err)
	}

	return domain.EvidenceGrant{
		Token:        token,
		UserID:       userID,
		CredentialID: credentialID,
		ExpiresAt:    expiresAt,
	}, nil
}

func (s *CredentialStore) Consume(
	ctx context.Context,
	userID domain.UserID,
	credentialID domain.CredentialID,
	grant domain.EvidenceGrant,
) error {
	tokenHash, err := evidenceGrantTokenHash(grant.Token)

	if err != nil {
		return domain.ErrInvalidEvidenceGrant
	}

	rows, err := s.queries.ConsumeEvidenceGrant(ctx, sqlc.ConsumeEvidenceGrantParams{
		TokenHash:    tokenHash[:],
		UserID:       uuid.UUID(userID),
		CredentialID: uuid.UUID(credentialID),
	})

	if err != nil {
		return fmt.Errorf("consume evidence grant: %w", err)
	}

	if rows != 1 {
		return domain.ErrInvalidEvidenceGrant
	}

	return nil
}

func (s *CredentialStore) credentialClaims(ctx context.Context, credentialID uuid.UUID) ([]domain.CredentialClaim, error) {
	rows, err := s.queries.GetCredentialClaims(ctx, credentialID)

	if err != nil {
		return nil, fmt.Errorf("select credential claims: %w", err)
	}

	if len(rows) != domain.CredentialClaimCount {
		return nil, domain.ErrInvalidCredential
	}

	claims := make([]domain.CredentialClaim, 0, domain.CredentialClaimCount)

	for index, row := range rows {
		claim, err := credentialClaimFromFields(index, row.ClaimIndex, row.Name, row.ValueType, row.Visibility, row.Value)

		if err != nil {
			return nil, err
		}

		claims = append(claims, claim)
	}

	return claims, nil
}

func credentialProofByIndex(credential domain.Credential, claimName domain.ClaimName) (domain.CredentialProof, error) {
	proofs, err := domain.CredentialProofs(credential)

	if err != nil {
		return domain.CredentialProof{}, err
	}

	for _, proof := range proofs {
		if proof.Claim.Name == claimName {
			return proof, nil
		}
	}

	return domain.CredentialProof{}, domain.ErrClaimNotFound
}

func credentialFromFields(
	id, schemaID, organizationID, holderID uuid.UUID,
	root, publicKey, signature []byte,
	issuedAt time.Time,
	claims []domain.CredentialClaim,
) (domain.Credential, error) {
	if id == uuid.Nil || schemaID == uuid.Nil || organizationID == uuid.Nil || holderID == uuid.Nil ||
		issuedAt.IsZero() || len(root) != len(domain.MerkleRoot{}) {
		return domain.Credential{}, domain.ErrInvalidCredential
	}

	var merkleRoot domain.MerkleRoot

	copy(merkleRoot[:], root)
	credential := domain.Credential{
		ID:                   domain.CredentialID(id),
		SchemaID:             domain.QualificationSchemaID(schemaID),
		IssuerOrganizationID: domain.OrgID(organizationID),
		HolderID:             domain.UserID(holderID),
		Claims:               claims,
		MerkleRoot:           merkleRoot,
		IssuerPublicKey:      append(ed25519.PublicKey(nil), publicKey...),
		Signature:            append([]byte(nil), signature...),
		IssuedAt:             issuedAt,
	}

	if domain.ValidateCredentialMaterial(credential.Claims, credential.MerkleRoot, credential.IssuerPublicKey, credential.Signature) != nil {
		return domain.Credential{}, domain.ErrInvalidCredential
	}

	return credential, nil
}

func credentialClaimFromFields(
	index int,
	claimIndex int16,
	name, valueType, visibility, value string,
) (domain.CredentialClaim, error) {
	if index < 0 || index >= domain.CredentialClaimCount || claimIndex != int16(index) {
		return domain.CredentialClaim{}, domain.ErrInvalidCredential
	}

	return domain.CredentialClaim{
		Name:       domain.ClaimName(name),
		Value:      value,
		ValueType:  domain.ClaimValueType(valueType),
		Visibility: domain.ClaimVisibility(visibility),
	}, nil
}

func credentialFromPublicProofRows(rows []sqlc.GetPublicCredentialProofRow) (domain.Credential, error) {
	if len(rows) != domain.CredentialClaimCount {
		return domain.Credential{}, domain.ErrInvalidCredential
	}

	first := rows[0]
	claims := make([]domain.CredentialClaim, 0, len(rows))

	for index, row := range rows {
		claim, err := credentialClaimFromFields(index, row.ClaimIndex, row.Name, row.ValueType, row.Visibility, row.Value)

		if err != nil {
			return domain.Credential{}, err
		}

		claims = append(claims, claim)
	}

	return credentialFromFields(
		first.ID, first.SchemaID, first.IssuerOrganizationID, first.HolderUserID,
		first.MerkleRoot, first.IssuerPublicKey, first.Signature, first.IssuedAt.Time, claims,
	)
}

func credentialFromHolderProofRows(rows []sqlc.GetHolderCredentialProofRow) (domain.Credential, error) {
	if len(rows) != domain.CredentialClaimCount {
		return domain.Credential{}, domain.ErrInvalidCredential
	}

	first := rows[0]
	claims := make([]domain.CredentialClaim, 0, len(rows))

	for index, row := range rows {
		claim, err := credentialClaimFromFields(index, row.ClaimIndex, row.Name, row.ValueType, row.Visibility, row.Value)

		if err != nil {
			return domain.Credential{}, err
		}

		claims = append(claims, claim)
	}

	return credentialFromFields(
		first.ID, first.SchemaID, first.IssuerOrganizationID, first.HolderUserID,
		first.MerkleRoot, first.IssuerPublicKey, first.Signature, first.IssuedAt.Time, claims,
	)
}

func (s *CredentialStore) publicProofNotFound(ctx context.Context, credentialID domain.CredentialID, claimName domain.ClaimName) (domain.CredentialProof, error) {
	credential, err := s.Credential(ctx, credentialID)

	if err != nil {
		return domain.CredentialProof{}, err
	}

	for _, claim := range credential.Claims {
		if claim.Name == claimName {
			if claim.Visibility != domain.ClaimVisibilityPublic {
				return domain.CredentialProof{}, domain.ErrClaimNotPublic
			}

			return domain.CredentialProof{}, domain.ErrInvalidCredentialProof
		}
	}

	return domain.CredentialProof{}, domain.ErrClaimNotFound
}

func (s *CredentialStore) holderProofNotFound(
	ctx context.Context,
	userID domain.UserID,
	credentialID domain.CredentialID,
	claimName domain.ClaimName,
) (domain.CredentialProof, error) {
	credential, err := s.Credential(ctx, credentialID)

	if err != nil {
		return domain.CredentialProof{}, err
	}

	if credential.HolderID != userID {
		return domain.CredentialProof{}, domain.ErrPermissionDenied
	}

	for _, claim := range credential.Claims {
		if claim.Name == claimName {
			return domain.CredentialProof{}, domain.ErrInvalidCredentialProof
		}
	}

	return domain.CredentialProof{}, domain.ErrClaimNotFound
}

func credentialSummaryFromFields(
	id, schemaID uuid.UUID,
	schemaName string,
	issuerID uuid.UUID,
	issuerName string,
	holderID uuid.UUID,
	holderUsername string,
	issuedAt time.Time,
) domain.CredentialSummary {
	return domain.CredentialSummary{
		ID:                     domain.CredentialID(id),
		SchemaID:               domain.QualificationSchemaID(schemaID),
		SchemaName:             schemaName,
		IssuerOrganizationID:   domain.OrgID(issuerID),
		IssuerOrganizationName: domain.OrganizationName(issuerName),
		HolderID:               domain.UserID(holderID),
		HolderUsername:         domain.Username(holderUsername),
		IssuedAt:               issuedAt,
	}
}

func qualificationSchemaFromRow(
	id, organizationID uuid.UUID,
	name string,
	claimsJSON []byte,
	createdAt time.Time,
) (domain.QualificationSchema, error) {
	var claims []domain.ClaimDefinition

	if err := json.Unmarshal(claimsJSON, &claims); err != nil {
		return domain.QualificationSchema{}, fmt.Errorf("decode qualification schema claims: %w", err)
	}

	schema, err := domain.NewQualificationSchema(domain.OrgID(organizationID), name, claims)

	if err != nil {
		return domain.QualificationSchema{}, fmt.Errorf("validate stored qualification schema: %w", err)
	}

	schema.ID = domain.QualificationSchemaID(id)
	schema.CreatedAt = createdAt
	return schema, nil
}

func credentialSigningKeyFromBytes(privateKey, publicKey []byte) (domain.CredentialSigningKey, error) {
	key, err := domain.NewCredentialSigningKey(privateKey, publicKey)

	if err != nil {
		return domain.CredentialSigningKey{}, fmt.Errorf("%w: %v", errInvalidCredentialSigningKey, err)
	}

	return key, nil
}

func evidenceGrantTokenHash(token string) (domain.TokenHash, error) {
	if len(token) != base64.RawURLEncoding.EncodedLen(32) {
		return domain.TokenHash{}, errInvalidEvidenceGrantToken
	}

	rawToken, err := base64.RawURLEncoding.DecodeString(token)

	if err != nil || len(rawToken) != 32 || base64.RawURLEncoding.EncodeToString(rawToken) != token {
		return domain.TokenHash{}, errInvalidEvidenceGrantToken
	}

	return domain.TokenHash(sha256.Sum256(rawToken)), nil
}

func isUniqueViolation(err error) bool {
	var databaseError *pgconn.PgError

	return errors.As(err, &databaseError) && databaseError.Code == "23505"
}

var _ outbound.CredentialRepository = (*CredentialStore)(nil)

var _ outbound.CredentialSigningKeyStore = (*CredentialStore)(nil)

var _ outbound.EvidenceGrantStore = (*CredentialStore)(nil)
