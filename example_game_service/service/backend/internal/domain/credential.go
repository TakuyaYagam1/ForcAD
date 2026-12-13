package domain

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

var (
	ErrInvalidQualificationSchema  = errors.New("domain: invalid qualification schema")
	ErrQualificationSchemaNotFound = errors.New("domain: qualification schema not found")
	ErrQualificationSchemaConflict = errors.New("domain: qualification schema conflict")
	ErrInvalidCredential           = errors.New("domain: invalid credential")
	ErrCredentialNotFound          = errors.New("domain: credential not found")
	ErrClaimNotFound               = errors.New("domain: credential claim not found")
	ErrClaimNotPublic              = errors.New("domain: credential claim is not public")
	ErrInvalidCredentialProof      = errors.New("domain: invalid credential proof")
	ErrInvalidDisclosureBundle     = errors.New("domain: invalid disclosure bundle")
	ErrDisclosureUnauthorized      = errors.New("domain: disclosure does not authorize the principal")
	ErrInvalidEvidenceGrant        = errors.New("domain: invalid evidence grant")
	ErrInvalidCredentialSigningKey = errors.New("domain: invalid credential signing key")
)

const (
	CredentialClaimCount         = 6
	MaxCredentialClaimValueBytes = 4096
	MaxDisclosureProofs          = 16
	CredentialMerkleDepth        = 3
	credentialClaimValueMaxBytes = MaxCredentialClaimValueBytes
	credentialSchemaNameMaxBytes = 128
	credentialClaimNameMaxBytes  = 64
	credentialMerkleDepth        = CredentialMerkleDepth
)

const (
	qualificationSchemaCursorPrefix = "sch1."
	credentialCursorPrefix          = "crd1."
)

type CredentialID uuid.UUID

type QualificationSchemaID uuid.UUID

type ClaimName string

type ClaimValueType string

type ClaimVisibility string

const (
	ClaimNameQualification  ClaimName = "qualification"
	ClaimNameStatus         ClaimName = "status"
	ClaimNameSubjectKind    ClaimName = "subject_kind"
	ClaimNameSubjectID      ClaimName = "subject_id"
	ClaimNameEvidencePolicy ClaimName = "evidence_policy"
	ClaimNameEvidenceNote   ClaimName = "evidence_note"

	ClaimValueTypeString  ClaimValueType = "string"
	ClaimValueTypeInteger ClaimValueType = "integer"
	ClaimValueTypeBoolean ClaimValueType = "boolean"

	ClaimVisibilityPublic  ClaimVisibility = "public"
	ClaimVisibilityPrivate ClaimVisibility = "private"
)

var credentialClaimOrder = [...]ClaimName{
	ClaimNameQualification,
	ClaimNameStatus,
	ClaimNameSubjectKind,
	ClaimNameSubjectID,
	ClaimNameEvidencePolicy,
	ClaimNameEvidenceNote,
}

type ClaimDefinition struct {
	Name       ClaimName
	ValueType  ClaimValueType
	Visibility ClaimVisibility
}

type QualificationSchema struct {
	ID             QualificationSchemaID
	OrganizationID OrgID
	Name           string
	Claims         []ClaimDefinition
	CreatedAt      time.Time
}

type CredentialClaim struct {
	Name       ClaimName
	Value      string
	ValueType  ClaimValueType
	Visibility ClaimVisibility
}

type MerkleRoot [sha256.Size]byte

type Credential struct {
	ID                   CredentialID
	SchemaID             QualificationSchemaID
	IssuerOrganizationID OrgID
	HolderID             UserID
	Claims               []CredentialClaim
	MerkleRoot           MerkleRoot
	IssuerPublicKey      ed25519.PublicKey
	Signature            []byte
	IssuedAt             time.Time
}

type CredentialSummary struct {
	ID                     CredentialID
	SchemaID               QualificationSchemaID
	SchemaName             string
	IssuerOrganizationID   OrgID
	IssuerOrganizationName OrganizationName
	HolderID               UserID
	HolderUsername         Username
	IssuedAt               time.Time
}

type CredentialDraft struct {
	SchemaID             QualificationSchemaID
	IssuerOrganizationID OrgID
	HolderID             UserID
	Claims               []CredentialClaim
	MerkleRoot           MerkleRoot
	IssuerPublicKey      ed25519.PublicKey
	Signature            []byte
	IssuedAt             time.Time
}

type CredentialProof struct {
	CredentialID    CredentialID
	Claim           CredentialClaim
	Index           int
	Siblings        []MerkleRoot
	Root            MerkleRoot
	IssuerPublicKey ed25519.PublicKey
	Signature       []byte
}

type CredentialSigningKey struct {
	PrivateKey ed25519.PrivateKey
	PublicKey  ed25519.PublicKey
}

type EvidenceGrant struct {
	Token        string
	UserID       UserID
	CredentialID CredentialID
	ExpiresAt    time.Time
}

func (id CredentialID) String() string {
	return uuid.UUID(id).String()
}

func (id QualificationSchemaID) String() string {
	return uuid.UUID(id).String()
}

func EncodeQualificationSchemaCursor(id QualificationSchemaID) string {
	value := uuid.UUID(id)
	return qualificationSchemaCursorPrefix + base64.RawURLEncoding.EncodeToString(value[:])
}

func ParseQualificationSchemaCursor(value string) (QualificationSchemaID, error) {
	id, err := parseCursor(value, qualificationSchemaCursorPrefix)

	if err != nil {
		return QualificationSchemaID{}, err
	}

	return QualificationSchemaID(id), nil
}

func EncodeCredentialCursor(id CredentialID) string {
	value := uuid.UUID(id)
	return credentialCursorPrefix + base64.RawURLEncoding.EncodeToString(value[:])
}

func ParseCredentialCursor(value string) (CredentialID, error) {
	id, err := parseCursor(value, credentialCursorPrefix)

	if err != nil {
		return CredentialID{}, err
	}

	return CredentialID(id), nil
}

func NewQualificationSchema(organizationID OrgID, name string, claims []ClaimDefinition) (QualificationSchema, error) {
	if uuid.UUID(organizationID) == uuid.Nil || !utf8.ValidString(name) || strings.TrimSpace(name) == "" || len(name) > credentialSchemaNameMaxBytes {
		return QualificationSchema{}, ErrInvalidQualificationSchema
	}

	if err := validateClaimDefinitions(claims); err != nil {
		return QualificationSchema{}, err
	}

	return QualificationSchema{
		OrganizationID: organizationID,
		Name:           name,
		Claims:         append([]ClaimDefinition(nil), claims...),
	}, nil
}

func BuildCredentialClaims(schema QualificationSchema, holderID UserID, values map[string]string) ([]CredentialClaim, error) {
	if uuid.UUID(schema.OrganizationID) == uuid.Nil || uuid.UUID(holderID) == uuid.Nil ||
		!utf8.ValidString(schema.Name) || strings.TrimSpace(schema.Name) == "" || len(schema.Name) > credentialSchemaNameMaxBytes {
		return nil, ErrInvalidCredential
	}

	if err := validateClaimDefinitions(schema.Claims); err != nil {
		return nil, ErrInvalidCredential
	}

	if len(values) != 4 {
		return nil, ErrInvalidCredential
	}

	definitions := make(map[ClaimName]ClaimDefinition, len(schema.Claims))

	for _, definition := range schema.Claims {
		definitions[definition.Name] = definition
	}

	for _, name := range []ClaimName{ClaimNameStatus, ClaimNameSubjectKind, ClaimNameEvidencePolicy, ClaimNameEvidenceNote} {
		if _, ok := values[string(name)]; !ok {
			return nil, ErrInvalidCredential
		}
	}

	for name := range values {
		if name != string(ClaimNameStatus) && name != string(ClaimNameSubjectKind) &&
			name != string(ClaimNameEvidencePolicy) && name != string(ClaimNameEvidenceNote) {
			return nil, ErrInvalidCredential
		}
	}

	claims := make([]CredentialClaim, len(credentialClaimOrder))

	for index, name := range credentialClaimOrder {
		definition := definitions[name]
		value := ""

		switch name {
		case ClaimNameQualification:
			value = schema.Name
		case ClaimNameSubjectID:
			value = UserID(holderID).String()
		default:
			value = values[string(name)]
		}

		if err := validateClaimValue(definition.ValueType, value); err != nil {
			return nil, ErrInvalidCredential
		}

		claims[index] = CredentialClaim{
			Name:       name,
			Value:      value,
			ValueType:  definition.ValueType,
			Visibility: definition.Visibility,
		}
	}

	if err := validateCredentialClaims(claims); err != nil {
		return nil, err
	}

	return claims, nil
}

func NewCredentialSigningKey(privateKey, publicKey []byte) (CredentialSigningKey, error) {
	if len(privateKey) != ed25519.PrivateKeySize || len(publicKey) != ed25519.PublicKeySize {
		return CredentialSigningKey{}, ErrInvalidCredentialSigningKey
	}

	privateCopy := append(ed25519.PrivateKey(nil), privateKey...)
	publicCopy := append(ed25519.PublicKey(nil), publicKey...)
	derived, ok := privateCopy.Public().(ed25519.PublicKey)

	if !ok || !bytes.Equal(derived, publicCopy) {
		return CredentialSigningKey{}, ErrInvalidCredentialSigningKey
	}

	return CredentialSigningKey{
		PrivateKey: privateCopy,
		PublicKey:  publicCopy,
	}, nil
}

func SignCredentialClaims(claims []CredentialClaim, privateKey ed25519.PrivateKey) (MerkleRoot, []byte, error) {
	if len(privateKey) != ed25519.PrivateKeySize {
		return MerkleRoot{}, nil, ErrInvalidCredentialSigningKey
	}

	if err := validateCredentialClaims(claims); err != nil {
		return MerkleRoot{}, nil, err
	}

	root := merkleRoot(claims)
	return root, ed25519.Sign(privateKey, root[:]), nil
}

func ValidateCredentialMaterial(
	claims []CredentialClaim,
	root MerkleRoot,
	publicKey ed25519.PublicKey,
	signature []byte,
) error {
	if err := validateCredentialClaims(claims); err != nil {
		return err
	}

	if len(publicKey) != ed25519.PublicKeySize || len(signature) != ed25519.SignatureSize || merkleRoot(claims) != root || !ed25519.Verify(publicKey, root[:], signature) {
		return ErrInvalidCredential
	}

	return nil
}

func CredentialProofs(credential Credential) ([]CredentialProof, error) {
	if uuid.UUID(credential.ID) == uuid.Nil || uuid.UUID(credential.SchemaID) == uuid.Nil ||
		uuid.UUID(credential.IssuerOrganizationID) == uuid.Nil || uuid.UUID(credential.HolderID) == uuid.Nil {
		return nil, ErrInvalidCredential
	}

	if err := ValidateCredentialMaterial(credential.Claims, credential.MerkleRoot, credential.IssuerPublicKey, credential.Signature); err != nil {
		return nil, err
	}

	levels := merkleLevels(credential.Claims)
	proofs := make([]CredentialProof, len(credential.Claims))
	publicKey := append(ed25519.PublicKey(nil), credential.IssuerPublicKey...)

	for index, claim := range credential.Claims {
		position := index
		siblings := make([]MerkleRoot, 0, len(levels)-1)

		for _, level := range levels[:len(levels)-1] {
			sibling := position ^ 1

			if sibling >= len(level) {
				sibling = position
			}

			siblings = append(siblings, level[sibling])
			position /= 2
		}

		proofs[index] = CredentialProof{
			CredentialID:    credential.ID,
			Claim:           claim,
			Index:           index,
			Siblings:        siblings,
			Root:            credential.MerkleRoot,
			IssuerPublicKey: publicKey,
			Signature:       append([]byte(nil), credential.Signature...),
		}
	}

	return proofs, nil
}

func VerifyCredentialProof(proof CredentialProof, issuerPublicKey ed25519.PublicKey) error {
	if uuid.UUID(proof.CredentialID) == uuid.Nil || proof.Index < 0 || proof.Index >= len(credentialClaimOrder) ||
		len(proof.Siblings) != credentialMerkleDepth || len(issuerPublicKey) != ed25519.PublicKeySize ||
		len(proof.Signature) != ed25519.SignatureSize || !validClaimName(proof.Claim.Name) || !validClaimValueType(proof.Claim.ValueType) ||
		len(proof.Claim.Value) > credentialClaimValueMaxBytes || !utf8.ValidString(proof.Claim.Value) {
		return ErrInvalidCredentialProof
	}

	if !ed25519.Verify(issuerPublicKey, proof.Root[:], proof.Signature) {
		return ErrInvalidCredentialProof
	}

	current := valueLeafHash([]byte(proof.Claim.Value))
	index := proof.Index

	for _, sibling := range proof.Siblings {
		if index&1 == 0 {
			current = hashMerklePair(current, sibling)
		} else {
			current = hashMerklePair(sibling, current)
		}

		index >>= 1
	}

	if index != 0 || current != proof.Root {
		return ErrInvalidCredentialProof
	}

	return nil
}

func validateClaimDefinitions(claims []ClaimDefinition) error {
	if len(claims) != len(credentialClaimOrder) {
		return ErrInvalidQualificationSchema
	}

	seen := make(map[ClaimName]struct{}, len(claims))
	definitions := make(map[ClaimName]ClaimDefinition, len(claims))

	for _, definition := range claims {
		if !validClaimName(definition.Name) || !validClaimValueType(definition.ValueType) ||
			(definition.Visibility != ClaimVisibilityPublic && definition.Visibility != ClaimVisibilityPrivate) {
			return ErrInvalidQualificationSchema
		}

		if _, exists := seen[definition.Name]; exists {
			return ErrInvalidQualificationSchema
		}

		seen[definition.Name] = struct{}{}
		definitions[definition.Name] = definition
	}

	for _, name := range credentialClaimOrder {
		definition, ok := definitions[name]

		if !ok {
			return ErrInvalidQualificationSchema
		}

		wantVisibility := ClaimVisibilityPrivate

		if name == ClaimNameQualification || name == ClaimNameStatus || name == ClaimNameSubjectKind {
			wantVisibility = ClaimVisibilityPublic
		}

		if definition.Visibility != wantVisibility {
			return ErrInvalidQualificationSchema
		}

		if name == ClaimNameQualification || name == ClaimNameSubjectID || name == ClaimNameEvidencePolicy || name == ClaimNameEvidenceNote {
			if definition.ValueType != ClaimValueTypeString {
				return ErrInvalidQualificationSchema
			}
		}
	}

	return nil
}

func validateCredentialClaims(claims []CredentialClaim) error {
	if len(claims) != len(credentialClaimOrder) {
		return ErrInvalidCredential
	}

	for index, claim := range claims {
		if claim.Name != credentialClaimOrder[index] || !validClaimValueType(claim.ValueType) ||
			!validClaimName(claim.Name) || !utf8.ValidString(claim.Value) || len(claim.Value) > credentialClaimValueMaxBytes {
			return ErrInvalidCredential
		}

		wantVisibility := ClaimVisibilityPrivate

		if claim.Name == ClaimNameQualification || claim.Name == ClaimNameStatus || claim.Name == ClaimNameSubjectKind {
			wantVisibility = ClaimVisibilityPublic
		}

		if claim.Visibility != wantVisibility {
			return ErrInvalidCredential
		}

		if claim.Name == ClaimNameQualification || claim.Name == ClaimNameSubjectID || claim.Name == ClaimNameEvidencePolicy || claim.Name == ClaimNameEvidenceNote {
			if claim.ValueType != ClaimValueTypeString {
				return ErrInvalidCredential
			}
		}

		if err := validateClaimValue(claim.ValueType, claim.Value); err != nil {
			return ErrInvalidCredential
		}
	}

	if strings.TrimSpace(claims[0].Value) == "" || len(claims[0].Value) > credentialSchemaNameMaxBytes {
		return ErrInvalidCredential
	}

	if _, err := uuid.Parse(claims[3].Value); err != nil {
		return ErrInvalidCredential
	}

	return nil
}

func validateClaimValue(valueType ClaimValueType, value string) error {
	if len(value) > credentialClaimValueMaxBytes || !utf8.ValidString(value) {
		return ErrInvalidCredential
	}

	switch valueType {
	case ClaimValueTypeString:
		return nil
	case ClaimValueTypeInteger:
		parsed, err := strconv.ParseInt(value, 10, 64)

		if err != nil || strconv.FormatInt(parsed, 10) != value {
			return ErrInvalidCredential
		}
	case ClaimValueTypeBoolean:
		if value != "true" && value != "false" {
			return ErrInvalidCredential
		}
	default:
		return ErrInvalidCredential
	}

	return nil
}

func validClaimValueType(valueType ClaimValueType) bool {
	return valueType == ClaimValueTypeString || valueType == ClaimValueTypeInteger || valueType == ClaimValueTypeBoolean
}

func validClaimName(name ClaimName) bool {
	if len(name) == 0 || len(name) > credentialClaimNameMaxBytes || name[0] < 'a' || name[0] > 'z' {
		return false
	}

	for _, character := range name[1:] {
		if (character < 'a' || character > 'z') && (character < '0' || character > '9') && character != '_' {
			return false
		}
	}

	return true
}

func merkleRoot(claims []CredentialClaim) MerkleRoot {
	levels := merkleLevels(claims)
	return levels[len(levels)-1][0]
}

func merkleLevels(claims []CredentialClaim) [][]MerkleRoot {
	leaves := make([]MerkleRoot, len(claims))

	for index, claim := range claims {
		leaves[index] = valueLeafHash([]byte(claim.Value))
	}

	levels := [][]MerkleRoot{leaves}

	for len(levels[len(levels)-1]) > 1 {
		current := levels[len(levels)-1]
		next := make([]MerkleRoot, (len(current)+1)/2)

		for index := 0; index < len(current); index += 2 {
			right := current[index]

			if index+1 < len(current) {
				right = current[index+1]
			}

			next[index/2] = hashMerklePair(current[index], right)
		}

		levels = append(levels, next)
	}

	return levels
}

func valueLeafHash(value []byte) MerkleRoot {
	return MerkleRoot(sha256.Sum256(value))
}

func hashMerklePair(left, right MerkleRoot) MerkleRoot {
	var input [2 * sha256.Size]byte

	copy(input[:sha256.Size], left[:])
	copy(input[sha256.Size:], right[:])
	return MerkleRoot(sha256.Sum256(input[:]))
}

func (credential Credential) PublicClaims() map[string]string {
	claims := make(map[string]string, 3)

	for _, claim := range credential.Claims {
		if claim.Visibility == ClaimVisibilityPublic {
			claims[string(claim.Name)] = claim.Value
		}
	}

	return claims
}

func FormatMerkleRoot(root MerkleRoot) string {
	const hexDigits = "0123456789abcdef"

	var encoded [sha256.Size * 2]byte

	for index, value := range root {
		encoded[index*2] = hexDigits[value>>4]
		encoded[index*2+1] = hexDigits[value&0x0f]
	}

	return string(encoded[:])
}
