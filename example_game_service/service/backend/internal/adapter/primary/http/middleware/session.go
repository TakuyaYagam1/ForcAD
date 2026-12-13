package middleware

import (
	"context"
	"strings"

	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/skills/internal/domain"
)

type principalKey struct{}

type refreshTokenKey struct{}

type Authenticator interface {
	Authenticate(context.Context, string) (domain.Principal, error)
}

type SecurityHandler struct {
	auth Authenticator
}

func NewSecurityHandler(auth Authenticator) *SecurityHandler {
	return &SecurityHandler{
		auth: auth,
	}
}

func (s *SecurityHandler) HandleAccessToken(ctx context.Context, _ api.OperationName, token api.AccessToken) (context.Context, error) {
	if s.auth == nil {
		return nil, domain.ErrInvalidAccessToken
	}

	principal, err := s.auth.Authenticate(ctx, token.Token)

	if err != nil {
		return nil, err
	}

	if principal.UserID == (domain.UserID{}) {
		return nil, domain.ErrInvalidAccessToken
	}

	return context.WithValue(ctx, principalKey{}, principal), nil
}

func (s *SecurityHandler) HandleRefreshCookie(ctx context.Context, _ api.OperationName, cookie api.RefreshCookie) (context.Context, error) {
	if cookie.APIKey == "" || strings.TrimSpace(cookie.APIKey) != cookie.APIKey {
		return nil, domain.ErrInvalidRefreshToken
	}

	return context.WithValue(ctx, refreshTokenKey{}, cookie.APIKey), nil
}

func CurrentPrincipal(ctx context.Context) (domain.Principal, error) {
	principal, ok := ctx.Value(principalKey{}).(domain.Principal)

	if !ok || principal.UserID == (domain.UserID{}) {
		return domain.Principal{}, domain.ErrInvalidAccessToken
	}

	return principal, nil
}

func CurrentRefreshToken(ctx context.Context) (string, error) {
	token, ok := ctx.Value(refreshTokenKey{}).(string)

	if !ok || token == "" {
		return "", domain.ErrInvalidRefreshToken
	}

	return token, nil
}

var _ api.SecurityHandler = (*SecurityHandler)(nil)
