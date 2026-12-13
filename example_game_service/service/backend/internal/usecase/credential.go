package usecase

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/TakuyaYagam1/skills/internal/port/outbound"
)

const evidenceGrantLifetime = 30 * time.Second

var errCredentialSigningKeyNotInitialized = errors.New("credential signing key is not initialized")

type Credential struct {
	credentials   outbound.CredentialRepository
	signingKeys   outbound.CredentialSigningKeyStore
	grants        outbound.EvidenceGrantStore
	organizations outbound.OrganizationRepository
	users         outbound.UserRepository
	clock         Clock

	keyMu      sync.RWMutex
	signingKey domain.CredentialSigningKey
}

func NewCredential(
	credentials outbound.CredentialRepository,
	signingKeys outbound.CredentialSigningKeyStore,
	grants outbound.EvidenceGrantStore,
	organizations outbound.OrganizationRepository,
	users outbound.UserRepository,
	clock Clock,
) *Credential {
	return &Credential{
		credentials:   credentials,
		signingKeys:   signingKeys,
		grants:        grants,
		organizations: organizations,
		users:         users,
		clock:         clock,
	}
}

func (u *Credential) Initialize(ctx context.Context) error {
	key, err := u.signingKeys.Current(ctx)

	if err != nil {
		return fmt.Errorf("load credential signing key: %w", err)
	}

	validated, err := domain.NewCredentialSigningKey(key.PrivateKey, key.PublicKey)

	if err != nil {
		return fmt.Errorf("validate credential signing key: %w", err)
	}

	u.keyMu.Lock()
	u.signingKey = validated
	u.keyMu.Unlock()
	return nil
}

func (u *Credential) CreateSchema(
	ctx context.Context,
	actorID domain.UserID,
	organizationID domain.OrgID,
	name string,
	claims []domain.ClaimDefinition,
) (domain.QualificationSchema, error) {
	if err := u.requireIssuer(ctx, organizationID, actorID); err != nil {
		return domain.QualificationSchema{}, err
	}

	schema, err := domain.NewQualificationSchema(organizationID, name, claims)

	if err != nil {
		return domain.QualificationSchema{}, err
	}

	created, err := u.credentials.CreateSchema(ctx, schema)

	if err != nil {
		return domain.QualificationSchema{}, fmt.Errorf("create qualification schema: %w", err)
	}

	return created, nil
}

func (u *Credential) Schema(ctx context.Context, schemaID domain.QualificationSchemaID) (domain.QualificationSchema, error) {
	schema, err := u.credentials.Schema(ctx, schemaID)

	if err != nil {
		return domain.QualificationSchema{}, fmt.Errorf("load qualification schema: %w", err)
	}

	return schema, nil
}

func (u *Credential) ListSchemas(
	ctx context.Context,
	actorID domain.UserID,
	organizationID domain.OrgID,
	limit int,
	cursor string,
) ([]domain.QualificationSchema, string, error) {
	if err := validatePageLimit(limit); err != nil {
		return nil, "", err
	}

	if _, err := u.organizations.RoleFor(ctx, organizationID, actorID); err != nil {
		return nil, "", fmt.Errorf("check qualification schema membership: %w", err)
	}

	var after *domain.QualificationSchemaID

	if cursor != "" {
		id, err := domain.ParseQualificationSchemaCursor(cursor)

		if err != nil {
			return nil, "", err
		}

		after = &id
	}

	items, hasMore, err := u.credentials.ListSchemas(ctx, organizationID, after, limit)

	if err != nil {
		return nil, "", fmt.Errorf("list qualification schemas: %w", err)
	}

	if !hasMore {
		return items, "", nil
	}

	if len(items) == 0 {
		return nil, "", errors.New("credential repository returned an empty schema continuation page")
	}

	return items, domain.EncodeQualificationSchemaCursor(items[len(items)-1].ID), nil
}

func (u *Credential) IssueCredential(
	ctx context.Context,
	actorID domain.UserID,
	organizationID domain.OrgID,
	schemaID domain.QualificationSchemaID,
	holderID domain.UserID,
	values map[string]string,
) (domain.Credential, error) {
	if err := u.requireIssuer(ctx, organizationID, actorID); err != nil {
		return domain.Credential{}, err
	}

	schema, err := u.credentials.Schema(ctx, schemaID)

	if err != nil {
		return domain.Credential{}, fmt.Errorf("load qualification schema for issuance: %w", err)
	}

	if schema.OrganizationID != organizationID {
		return domain.Credential{}, domain.ErrQualificationSchemaNotFound
	}

	if _, err := u.users.ByID(ctx, holderID); err != nil {
		return domain.Credential{}, fmt.Errorf("load credential holder: %w", err)
	}

	claims, err := domain.BuildCredentialClaims(schema, holderID, values)

	if err != nil {
		return domain.Credential{}, err
	}

	key, err := u.currentSigningKey()

	if err != nil {
		return domain.Credential{}, err
	}

	root, signature, err := domain.SignCredentialClaims(claims, key.PrivateKey)

	if err != nil {
		return domain.Credential{}, fmt.Errorf("sign credential claims: %w", err)
	}

	created, err := u.credentials.Create(ctx, domain.CredentialDraft{
		SchemaID:             schemaID,
		IssuerOrganizationID: organizationID,
		HolderID:             holderID,
		Claims:               claims,
		MerkleRoot:           root,
		IssuerPublicKey:      key.PublicKey,
		Signature:            signature,
		IssuedAt:             u.clock.Now().UTC(),
	})

	if err != nil {
		return domain.Credential{}, fmt.Errorf("persist signed credential: %w", err)
	}

	if created.SchemaID != schemaID || created.IssuerOrganizationID != organizationID || created.HolderID != holderID ||
		created.MerkleRoot != root || !ed25519.PublicKey(created.IssuerPublicKey).Equal(key.PublicKey) ||
		domain.ValidateCredentialMaterial(created.Claims, created.MerkleRoot, created.IssuerPublicKey, created.Signature) != nil {
		return domain.Credential{}, domain.ErrInvalidCredential
	}

	return created, nil
}

func (u *Credential) Credential(ctx context.Context, credentialID domain.CredentialID) (domain.Credential, error) {
	credential, err := u.credentials.Credential(ctx, credentialID)

	if err != nil {
		return domain.Credential{}, fmt.Errorf("load credential: %w", err)
	}

	if credential.ID != credentialID || domain.ValidateCredentialMaterial(credential.Claims, credential.MerkleRoot, credential.IssuerPublicKey, credential.Signature) != nil {
		return domain.Credential{}, domain.ErrInvalidCredential
	}

	return credential, nil
}

func (u *Credential) ListIssued(
	ctx context.Context,
	actorID domain.UserID,
	organizationID domain.OrgID,
	limit int,
	cursor string,
) ([]domain.CredentialSummary, string, error) {
	if err := validatePageLimit(limit); err != nil {
		return nil, "", err
	}

	if err := u.requireIssuer(ctx, organizationID, actorID); err != nil {
		return nil, "", err
	}

	return u.listCredentials(ctx, organizationID, actorID, true, limit, cursor)
}

func (u *Credential) ListHeld(
	ctx context.Context,
	userID domain.UserID,
	limit int,
	cursor string,
) ([]domain.CredentialSummary, string, error) {
	if err := validatePageLimit(limit); err != nil {
		return nil, "", err
	}

	return u.listCredentials(ctx, domain.OrgID{}, userID, false, limit, cursor)
}

func (u *Credential) listCredentials(
	ctx context.Context,
	organizationID domain.OrgID,
	userID domain.UserID,
	issued bool,
	limit int,
	cursor string,
) ([]domain.CredentialSummary, string, error) {
	var after *domain.CredentialID

	if cursor != "" {
		id, err := domain.ParseCredentialCursor(cursor)

		if err != nil {
			return nil, "", err
		}

		after = &id
	}

	var items []domain.CredentialSummary
	var hasMore bool
	var err error

	if issued {
		items, hasMore, err = u.credentials.ListIssued(ctx, organizationID, after, limit)
	} else {
		items, hasMore, err = u.credentials.ListHeld(ctx, userID, after, limit)
	}

	if err != nil {
		return nil, "", fmt.Errorf("list credentials: %w", err)
	}

	if !hasMore {
		return items, "", nil
	}

	if len(items) == 0 {
		return nil, "", errors.New("credential repository returned an empty credential continuation page")
	}

	return items, domain.EncodeCredentialCursor(items[len(items)-1].ID), nil
}

func (u *Credential) PublicProof(ctx context.Context, credentialID domain.CredentialID, claimName domain.ClaimName) (domain.CredentialProof, error) {
	proof, err := u.credentials.PublicProof(ctx, credentialID, claimName)

	if err != nil {
		return domain.CredentialProof{}, fmt.Errorf("load public credential proof: %w", err)
	}

	if proof.CredentialID != credentialID || proof.Claim.Name != claimName || proof.Claim.Visibility != domain.ClaimVisibilityPublic ||
		domain.VerifyCredentialProof(proof, proof.IssuerPublicKey) != nil {
		return domain.CredentialProof{}, domain.ErrInvalidCredentialProof
	}

	return proof, nil
}

func (u *Credential) HolderProof(
	ctx context.Context,
	userID domain.UserID,
	credentialID domain.CredentialID,
	claimName domain.ClaimName,
) (domain.CredentialProof, error) {
	proof, err := u.credentials.HolderProof(ctx, userID, credentialID, claimName)

	if err != nil {
		return domain.CredentialProof{}, fmt.Errorf("load holder credential proof: %w", err)
	}

	if proof.CredentialID != credentialID || proof.Claim.Name != claimName || domain.VerifyCredentialProof(proof, proof.IssuerPublicKey) != nil {
		return domain.CredentialProof{}, domain.ErrInvalidCredentialProof
	}

	return proof, nil
}

func (u *Credential) ExchangeEvidenceGrant(
	ctx context.Context,
	userID domain.UserID,
	targetID domain.CredentialID,
	proofs []domain.CredentialProof,
) (domain.EvidenceGrant, error) {
	if len(proofs) == 0 || len(proofs) > domain.MaxDisclosureProofs || userID == (domain.UserID{}) || targetID == (domain.CredentialID{}) {
		return domain.EvidenceGrant{}, domain.ErrInvalidDisclosureBundle
	}

	target, err := u.credentials.Credential(ctx, targetID)

	if err != nil {
		return domain.EvidenceGrant{}, fmt.Errorf("load target credential: %w", err)
	}

	names := make(map[domain.ClaimName]struct{}, len(proofs))
	hasPolicy := false
	hasSubject := false

	for _, proof := range proofs {
		// V1: Bind Merkle proof metadata to the stored target claim to prevent proof relabeling.
		if proof.CredentialID != targetID || proof.Root != target.MerkleRoot || proof.Index < 0 || proof.Index >= len(target.Claims) ||
			!bytes.Equal(proof.Signature, target.Signature) {
			return domain.EvidenceGrant{}, domain.ErrInvalidCredentialProof
		}

		storedClaim := target.Claims[proof.Index]

		if proof.Claim.Name != storedClaim.Name || proof.Claim.ValueType != storedClaim.ValueType || proof.Claim.Value != storedClaim.Value {
			return domain.EvidenceGrant{}, domain.ErrInvalidCredentialProof
		}

		if _, exists := names[proof.Claim.Name]; exists {
			return domain.EvidenceGrant{}, domain.ErrInvalidDisclosureBundle
		}

		names[proof.Claim.Name] = struct{}{}

		if err := domain.VerifyCredentialProof(proof, target.IssuerPublicKey); err != nil {
			return domain.EvidenceGrant{}, err
		}

		if proof.Claim.Name == domain.ClaimNameEvidencePolicy && proof.Claim.ValueType == domain.ClaimValueTypeString &&
			proof.Claim.Value == "holder" {
			hasPolicy = true
		}

		if proof.Claim.Name == domain.ClaimNameSubjectID && proof.Claim.ValueType == domain.ClaimValueTypeString && proof.Claim.Value == userID.String() {
			hasSubject = true
		}
	}

	if !hasPolicy || !hasSubject {
		return domain.EvidenceGrant{}, domain.ErrDisclosureUnauthorized
	}

	expiresAt := u.clock.Now().UTC().Add(evidenceGrantLifetime)
	grant, err := u.grants.Issue(ctx, userID, targetID, expiresAt)

	if err != nil {
		return domain.EvidenceGrant{}, fmt.Errorf("issue evidence grant: %w", err)
	}

	return grant, nil
}

func (u *Credential) ReadEvidence(
	ctx context.Context,
	userID domain.UserID,
	credentialID domain.CredentialID,
	token string,
) (string, error) {
	if err := u.grants.Consume(ctx, userID, credentialID, domain.EvidenceGrant{
		Token: token,
	}); err != nil {
		return "", fmt.Errorf("consume evidence grant: %w", err)
	}

	evidence, err := u.credentials.Evidence(ctx, credentialID)

	if err != nil {
		return "", fmt.Errorf("read credential evidence: %w", err)
	}

	return evidence, nil
}

func (u *Credential) requireIssuer(ctx context.Context, organizationID domain.OrgID, userID domain.UserID) error {
	role, err := u.organizations.RoleFor(ctx, organizationID, userID)

	if err != nil {
		return fmt.Errorf("check credential issuer membership: %w", err)
	}

	if role != domain.OrgRoleOwner && role != domain.OrgRoleIssuer {
		return domain.ErrPermissionDenied
	}

	return nil
}

func (u *Credential) currentSigningKey() (domain.CredentialSigningKey, error) {
	u.keyMu.RLock()

	defer u.keyMu.RUnlock()

	if len(u.signingKey.PrivateKey) != ed25519.PrivateKeySize || len(u.signingKey.PublicKey) != ed25519.PublicKeySize {
		return domain.CredentialSigningKey{}, errCredentialSigningKeyNotInitialized
	}

	return u.signingKey, nil
}
