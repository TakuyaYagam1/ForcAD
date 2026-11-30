package v1

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/v1/response"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/middleware"
	"github.com/TakuyaYagam1/ForcAD/internal/usecase"
)

type authHandler struct {
	auth AuthService
}

type csrfContextKey struct{}

func (h *authHandler) HandleSessionCookie(ctx context.Context, _ api.OperationName, token api.SessionCookie) (context.Context, error) {
	const location = "httpv1.authHandler.HandleSessionCookie"

	username, csrf, err := h.auth.StatusDetails(ctx, token.APIKey)

	if err != nil {
		return ctx, fmt.Errorf("%s - validate session cookie: %w", location, err)
	}

	if provided, mutation := middleware.CSRFRequest(ctx); mutation && !usecase.MatchCSRFToken(provided, csrf) {
		return ctx, fmt.Errorf("%s - validate administrative mutation: %w", location, usecase.ErrInvalidCSRF)
	}

	ctx = context.WithValue(ctx, csrfContextKey{}, csrf)
	return context.WithValue(ctx, usernameKey, username), nil
}

func sessionCookie(ctx context.Context, token string, expired bool) string {
	//nolint:gosec // Secure is enabled from TLS, configured HTTPS, or a trusted proxy.
	c := http.Cookie{
		Name:     "session",
		Value:    token,
		Path:     "/",
		MaxAge:   int(usecase.SessionTTL.Seconds()),
		HttpOnly: true,
		Secure:   middleware.IsSecureRequest(ctx),
		SameSite: http.SameSiteLaxMode,
	}

	if expired {
		c.MaxAge = -1
		c.Expires = time.Unix(1, 0)
	}

	return c.String()
}

func (h *authHandler) AdminLogin(ctx context.Context, req *api.AdminLoginRequest) (api.AdminLoginRes, error) {
	const location = "httpv1.authHandler.AdminLogin"

	token, err := h.auth.Login(ctx, req.Username, req.Password)

	if err != nil {
		return nil, fmt.Errorf("%s - authenticate administrator: %w", location, err)
	}

	username, csrf, err := h.auth.StatusDetails(ctx, token)

	if err != nil {
		return nil, fmt.Errorf("%s - read created session: %w", location, err)
	}

	return &api.AdminSessionHeaders{
		SetCookie: api.NewOptString(sessionCookie(ctx, token, false)),
		Response:  response.AdminSession(username, csrf),
	}, nil
}

func (h *authHandler) AdminLogout(ctx context.Context) (api.AdminLogoutRes, error) {
	const location = "httpv1.authHandler.AdminLogout"

	if err := h.auth.Logout(ctx, middleware.Session(ctx)); err != nil {
		return nil, fmt.Errorf("%s - end administrator session: %w", location, err)
	}

	return &api.StatusResponseHeaders{
		SetCookie: api.NewOptString(sessionCookie(ctx, "", true)),
		Response: api.StatusResponse{
			Status: api.StatusResponseStatusOk,
		},
	}, nil
}

func (h *authHandler) GetAdminSessionStatus(ctx context.Context) (api.GetAdminSessionStatusRes, error) {
	username, _ := ctx.Value(usernameKey).(string)
	csrf, _ := ctx.Value(csrfContextKey{}).(string)
	return new(response.AdminSession(username, csrf)), nil
}
