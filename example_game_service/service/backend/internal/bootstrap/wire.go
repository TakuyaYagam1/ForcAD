//go:build wireinject

package bootstrap

import (
	"context"
	"crypto/rand"
	"io"
	"path/filepath"
	"time"

	"github.com/TakuyaYagam1/skills/config"
	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/middleware"
	httpv1 "github.com/TakuyaYagam1/skills/internal/adapter/primary/http/v1"
	"github.com/TakuyaYagam1/skills/internal/adapter/secondary/filesystem"
	"github.com/TakuyaYagam1/skills/internal/adapter/secondary/password"
	"github.com/TakuyaYagam1/skills/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/skills/internal/adapter/secondary/previewworker"
	"github.com/TakuyaYagam1/skills/internal/port/outbound"
	"github.com/TakuyaYagam1/skills/internal/usecase"
	"github.com/goforj/wire"
)

var appSet = wire.NewSet(
	NewPool,
	postgres.NewUserStore,
	postgres.NewSessionStore,
	postgres.NewOrganizationStore,
	postgres.NewCredentialStore,
	postgres.NewPortfolioStore,
	password.New,
	provideClock,
	provideTokens,
	provideAuth,
	provideOrganization,
	usecase.NewCredential,
	providePreviewClient,
	providePortfolioFiles,
	usecase.NewPortfolio,
	provideHandler,
	provideSecurity,
	httpv1.NewServer,
	provideInitializer,
	NewApp,
	wire.Bind(new(outbound.UserRepository), new(*postgres.UserStore)),
	wire.Bind(new(outbound.SessionStore), new(*postgres.SessionStore)),
	wire.Bind(new(outbound.AccessKeyStore), new(*postgres.SessionStore)),
	wire.Bind(new(outbound.OrganizationRepository), new(*postgres.OrganizationStore)),
	wire.Bind(new(outbound.InvitationStore), new(*postgres.OrganizationStore)),
	wire.Bind(new(outbound.CredentialRepository), new(*postgres.CredentialStore)),
	wire.Bind(new(outbound.CredentialSigningKeyStore), new(*postgres.CredentialStore)),
	wire.Bind(new(outbound.EvidenceGrantStore), new(*postgres.CredentialStore)),
	wire.Bind(new(outbound.PortfolioRepository), new(*postgres.PortfolioStore)),
	wire.Bind(new(outbound.PortfolioFiles), new(*filesystem.Store)),
	wire.Bind(new(outbound.PasswordHasher), new(*password.Hasher)),
)

func provideClock() usecase.Clock {
	return systemClock{}
}

func provideTokens() io.Reader {
	return rand.Reader
}

func provideAuth(
	cfg config.Config,
	users outbound.UserRepository,
	sessions outbound.SessionStore,
	keys outbound.AccessKeyStore,
	passwords outbound.PasswordHasher,
	clock usecase.Clock,
	tokens io.Reader,
) (*usecase.Auth, error) {
	return usecase.NewAuth(users, sessions, keys, passwords, clock, tokens, cfg.AccessTokenTTL)
}

func provideOrganization(
	organizations outbound.OrganizationRepository,
	invitations outbound.InvitationStore,
	clock usecase.Clock,
	tokens io.Reader,
) (*usecase.Organization, error) {
	return usecase.NewOrganization(organizations, invitations, clock, tokens)
}

func providePreviewClient(cfg config.Config) (*previewworker.Client, error) {
	return previewworker.NewClient(filepath.Join(cfg.PortfolioRoot, "preview.sock"), 2*time.Second)
}

func providePortfolioFiles(cfg config.Config, preview *previewworker.Client) (*filesystem.Store, error) {
	return filesystem.New(cfg.PortfolioRoot, preview)
}

func provideHandler(
	cfg config.Config,
	auth *usecase.Auth,
	organizations *usecase.Organization,
	credential *usecase.Credential,
	portfolio *usecase.Portfolio,
) *httpv1.Handler {
	return httpv1.NewHandler(auth, organizations, httpv1.FeatureSet{
		Credential: credential,
		Portfolio:  portfolio,
	}, cfg.SessionCookieSecure)
}

func provideSecurity(auth *usecase.Auth) *middleware.SecurityHandler {
	return middleware.NewSecurityHandler(auth)
}

func provideInitializer(auth *usecase.Auth, credential *usecase.Credential) func(context.Context) error {
	return func(ctx context.Context) error {
		if err := auth.Initialize(ctx); err != nil {
			return err
		}

		return credential.Initialize(ctx)
	}
}

type systemClock struct{}

func (systemClock) Now() time.Time {
	return time.Now()
}

func Build(config.Config) (*App, error) {
	wire.Build(appSet)
	return nil, nil
}
