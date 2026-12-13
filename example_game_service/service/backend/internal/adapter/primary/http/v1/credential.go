package v1

import (
	"context"
	"encoding/base64"
	"encoding/hex"

	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/google/uuid"
)

func (h *Handler) CreateQualificationSchema(ctx context.Context, request *api.CreateQualificationSchemaRequest, params api.CreateQualificationSchemaParams) (*api.QualificationSchema, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	claims := make([]domain.ClaimDefinition, len(request.Claims))

	for index, claim := range request.Claims {
		claims[index] = domain.ClaimDefinition{
			Name:       domain.ClaimName(claim.Name),
			ValueType:  domain.ClaimValueType(claim.ValueType),
			Visibility: domain.ClaimVisibility(claim.Visibility),
		}
	}

	schema, err := h.features.Credential.CreateSchema(ctx, userID, domain.OrgID(params.OrganizationID), request.Name, claims)

	if err != nil {
		return nil, err
	}

	response := qualificationSchemaToAPI(schema)
	return &response, nil
}

func (h *Handler) ListQualificationSchemas(ctx context.Context, params api.ListQualificationSchemasParams) (*api.QualificationSchemaList, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	schemas, nextCursor, err := h.features.Credential.ListSchemas(
		ctx,
		userID,
		domain.OrgID(params.OrganizationID),
		params.Limit.Or(50),
		params.Cursor.Value,
	)

	if err != nil {
		return nil, err
	}

	items := make([]api.QualificationSchema, len(schemas))

	for index, schema := range schemas {
		items[index] = qualificationSchemaToAPI(schema)
	}

	return &api.QualificationSchemaList{
		Items:      items,
		NextCursor: optionalCursor(nextCursor),
	}, nil
}

func (h *Handler) GetQualificationSchema(ctx context.Context, params api.GetQualificationSchemaParams) (*api.QualificationSchema, error) {
	schema, err := h.features.Credential.Schema(ctx, domain.QualificationSchemaID(params.SchemaID))

	if err != nil {
		return nil, err
	}

	response := qualificationSchemaToAPI(schema)
	return &response, nil
}

func (h *Handler) IssueCredential(ctx context.Context, request *api.IssueCredentialRequest, params api.IssueCredentialParams) (*api.Credential, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	credential, err := h.features.Credential.IssueCredential(ctx, userID, domain.OrgID(params.OrganizationID), domain.QualificationSchemaID(request.SchemaID), domain.UserID(request.HolderID), request.Claims)

	if err != nil {
		return nil, err
	}

	response := credentialToAPI(credential)
	return &response, nil
}

func (h *Handler) GetCredential(ctx context.Context, params api.GetCredentialParams) (*api.Credential, error) {
	credential, err := h.features.Credential.Credential(ctx, domain.CredentialID(params.CredentialID))

	if err != nil {
		return nil, err
	}

	response := credentialToAPI(credential)
	return &response, nil
}

func (h *Handler) ListIssuedCredentials(ctx context.Context, params api.ListIssuedCredentialsParams) (*api.CredentialSummaryList, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	credentials, nextCursor, err := h.features.Credential.ListIssued(
		ctx,
		userID,
		domain.OrgID(params.OrganizationID),
		params.Limit.Or(50),
		params.Cursor.Value,
	)

	if err != nil {
		return nil, err
	}

	return credentialSummaryList(credentials, nextCursor), nil
}

func (h *Handler) ListHeldCredentials(ctx context.Context, params api.ListHeldCredentialsParams) (*api.CredentialSummaryList, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	credentials, nextCursor, err := h.features.Credential.ListHeld(ctx, userID, params.Limit.Or(50), params.Cursor.Value)

	if err != nil {
		return nil, err
	}

	return credentialSummaryList(credentials, nextCursor), nil
}

func (h *Handler) GetPublicCredentialProof(ctx context.Context, params api.GetPublicCredentialProofParams) (*api.CredentialProof, error) {
	proof, err := h.features.Credential.PublicProof(ctx, domain.CredentialID(params.CredentialID), domain.ClaimName(params.ClaimName))

	if err != nil {
		return nil, err
	}

	if proof.Claim.Visibility != domain.ClaimVisibilityPublic {
		return nil, domain.ErrClaimNotPublic
	}

	response, err := credentialProofToAPI(proof)

	if err != nil {
		return nil, err
	}

	return &response, nil
}

func (h *Handler) GetHolderCredentialProof(ctx context.Context, params api.GetHolderCredentialProofParams) (*api.CredentialProof, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	proof, err := h.features.Credential.HolderProof(ctx, userID, domain.CredentialID(params.CredentialID), domain.ClaimName(params.ClaimName))

	if err != nil {
		return nil, err
	}

	response, err := credentialProofToAPI(proof)

	if err != nil {
		return nil, err
	}

	return &response, nil
}

func (h *Handler) ExchangeEvidenceGrant(ctx context.Context, request *api.DisclosureBundle, params api.ExchangeEvidenceGrantParams) (*api.EvidenceGrant, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	if len(request.Proofs) == 0 || len(request.Proofs) > domain.MaxDisclosureProofs {
		return nil, domain.ErrInvalidDisclosureBundle
	}

	proofs := make([]domain.CredentialProof, len(request.Proofs))

	for index, proof := range request.Proofs {
		proofs[index], err = credentialProofFromAPI(proof)

		if err != nil {
			return nil, err
		}
	}

	grant, err := h.features.Credential.ExchangeEvidenceGrant(ctx, userID, domain.CredentialID(params.CredentialID), proofs)

	if err != nil {
		return nil, err
	}

	response := api.EvidenceGrant{
		Token:        grant.Token,
		CredentialID: uuid.UUID(grant.CredentialID),
		ExpiresAt:    grant.ExpiresAt,
	}
	return &response, nil
}

func (h *Handler) ReadCredentialEvidence(ctx context.Context, params api.ReadCredentialEvidenceParams) (*api.CredentialEvidence, error) {
	userID, err := currentUserID(ctx)

	if err != nil {
		return nil, err
	}

	evidence, err := h.features.Credential.ReadEvidence(ctx, userID, domain.CredentialID(params.CredentialID), params.XEvidenceGrant)

	if err != nil {
		return nil, err
	}

	return &api.CredentialEvidence{
		CredentialID: params.CredentialID,
		EvidenceNote: evidence,
	}, nil
}

func credentialSummaryList(credentials []domain.CredentialSummary, nextCursor string) *api.CredentialSummaryList {
	items := make([]api.CredentialSummary, len(credentials))

	for index, credential := range credentials {
		items[index] = api.CredentialSummary{
			ID:                     uuid.UUID(credential.ID),
			SchemaID:               uuid.UUID(credential.SchemaID),
			SchemaName:             credential.SchemaName,
			IssuerOrganizationID:   uuid.UUID(credential.IssuerOrganizationID),
			IssuerOrganizationName: string(credential.IssuerOrganizationName),
			HolderID:               uuid.UUID(credential.HolderID),
			HolderUsername:         string(credential.HolderUsername),
			IssuedAt:               credential.IssuedAt,
		}
	}

	return &api.CredentialSummaryList{
		Items:      items,
		NextCursor: optionalCursor(nextCursor),
	}
}

func qualificationSchemaToAPI(schema domain.QualificationSchema) api.QualificationSchema {
	claims := make([]api.ClaimDefinition, len(schema.Claims))

	for index, claim := range schema.Claims {
		claims[index] = api.ClaimDefinition{
			Name:       string(claim.Name),
			ValueType:  api.ClaimDefinitionValueType(claim.ValueType),
			Visibility: api.ClaimDefinitionVisibility(claim.Visibility),
		}
	}

	return api.QualificationSchema{
		ID:             uuid.UUID(schema.ID),
		OrganizationID: uuid.UUID(schema.OrganizationID),
		Name:           schema.Name,
		Claims:         claims,
		CreatedAt:      schema.CreatedAt,
	}
}

func credentialToAPI(credential domain.Credential) api.Credential {
	return api.Credential{
		ID:                   uuid.UUID(credential.ID),
		SchemaID:             uuid.UUID(credential.SchemaID),
		IssuerOrganizationID: uuid.UUID(credential.IssuerOrganizationID),
		PublicClaims:         credential.PublicClaims(),
		MerkleRoot:           domain.FormatMerkleRoot(credential.MerkleRoot),
		Signature:            base64.RawURLEncoding.EncodeToString(credential.Signature),
		IssuedAt:             credential.IssuedAt,
	}
}

func credentialProofToAPI(proof domain.CredentialProof) (api.CredentialProof, error) {
	if len(proof.IssuerPublicKey) != 32 || len(proof.Signature) != 64 || len(proof.Siblings) != domain.CredentialMerkleDepth {
		return api.CredentialProof{}, domain.ErrInvalidCredentialProof
	}

	siblings := make([]string, len(proof.Siblings))

	for index, sibling := range proof.Siblings {
		siblings[index] = domain.FormatMerkleRoot(sibling)
	}

	return api.CredentialProof{
		Proof: api.DisclosureProof{
			CredentialID: uuid.UUID(proof.CredentialID),
			ClaimName:    string(proof.Claim.Name),
			Value:        proof.Claim.Value,
			ValueType:    api.DisclosureProofValueType(proof.Claim.ValueType),
			Index:        proof.Index,
			Root:         domain.FormatMerkleRoot(proof.Root),
			Siblings:     siblings,
			Signature:    base64.RawURLEncoding.EncodeToString(proof.Signature),
		},
		IssuerPublicKey: base64.RawURLEncoding.EncodeToString(proof.IssuerPublicKey),
	}, nil
}

func credentialProofFromAPI(proof api.DisclosureProof) (domain.CredentialProof, error) {
	if proof.Index < 0 || proof.Index >= domain.CredentialClaimCount || len(proof.Root) != 64 ||
		len(proof.Siblings) != domain.CredentialMerkleDepth || len(proof.Value) > domain.MaxCredentialClaimValueBytes ||
		len(proof.Signature) != 86 {
		return domain.CredentialProof{}, domain.ErrInvalidDisclosureBundle
	}

	var root domain.MerkleRoot

	rootBytes, err := hex.DecodeString(proof.Root)

	if err != nil || len(rootBytes) != len(root) {
		return domain.CredentialProof{}, domain.ErrInvalidDisclosureBundle
	}

	copy(root[:], rootBytes)

	if domain.FormatMerkleRoot(root) != proof.Root {
		return domain.CredentialProof{}, domain.ErrInvalidDisclosureBundle
	}

	siblings := make([]domain.MerkleRoot, len(proof.Siblings))

	for index, encoded := range proof.Siblings {
		siblingBytes, err := hex.DecodeString(encoded)

		if err != nil || len(siblingBytes) != len(siblings[index]) {
			return domain.CredentialProof{}, domain.ErrInvalidDisclosureBundle
		}

		copy(siblings[index][:], siblingBytes)

		if domain.FormatMerkleRoot(siblings[index]) != encoded {
			return domain.CredentialProof{}, domain.ErrInvalidDisclosureBundle
		}
	}

	signature, err := base64.RawURLEncoding.DecodeString(proof.Signature)

	if err != nil || len(signature) != 64 || base64.RawURLEncoding.EncodeToString(signature) != proof.Signature {
		return domain.CredentialProof{}, domain.ErrInvalidDisclosureBundle
	}

	claimName := domain.ClaimName(proof.ClaimName)

	if claimName == "" {
		return domain.CredentialProof{}, domain.ErrInvalidDisclosureBundle
	}

	return domain.CredentialProof{
		CredentialID: domain.CredentialID(proof.CredentialID),
		Claim: domain.CredentialClaim{
			Name:      claimName,
			Value:     proof.Value,
			ValueType: domain.ClaimValueType(proof.ValueType),
		},
		Index:     proof.Index,
		Siblings:  siblings,
		Root:      root,
		Signature: signature,
	}, nil
}
