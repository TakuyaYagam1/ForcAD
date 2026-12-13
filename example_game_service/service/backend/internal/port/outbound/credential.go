package outbound

import (
	"context"
	"crypto/ed25519"
	"time"

	"github.com/TakuyaYagam1/skills/internal/domain"
)

type CredentialRepository interface {
	CreateSchema(context.Context, domain.QualificationSchema) (domain.QualificationSchema, error)
	Schema(context.Context, domain.QualificationSchemaID) (domain.QualificationSchema, error)
	ListSchemas(
		context.Context,
		domain.OrgID,
		*domain.QualificationSchemaID,
		int,
	) ([]domain.QualificationSchema, bool, error)
	Create(context.Context, domain.CredentialDraft) (domain.Credential, error)
	Credential(context.Context, domain.CredentialID) (domain.Credential, error)
	ListIssued(
		context.Context,
		domain.OrgID,
		*domain.CredentialID,
		int,
	) ([]domain.CredentialSummary, bool, error)
	ListHeld(
		context.Context,
		domain.UserID,
		*domain.CredentialID,
		int,
	) ([]domain.CredentialSummary, bool, error)
	PublicProof(context.Context, domain.CredentialID, domain.ClaimName) (domain.CredentialProof, error)
	HolderProof(
		context.Context,
		domain.UserID,
		domain.CredentialID,
		domain.ClaimName,
	) (domain.CredentialProof, error)
	IssuerPublicKey(context.Context, domain.CredentialID) (ed25519.PublicKey, error)
	Evidence(context.Context, domain.CredentialID) (string, error)
}

type CredentialSigningKeyStore interface {
	Current(context.Context) (domain.CredentialSigningKey, error)
}

type EvidenceGrantStore interface {
	Issue(
		context.Context,
		domain.UserID,
		domain.CredentialID,
		time.Time,
	) (domain.EvidenceGrant, error)
	Consume(
		context.Context,
		domain.UserID,
		domain.CredentialID,
		domain.EvidenceGrant,
	) error
}
