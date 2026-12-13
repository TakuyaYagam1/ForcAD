package v1

import (
	"context"
	"net/http"
	"time"

	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/middleware"
	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/google/uuid"
)

func (h *Handler) GetHealth(context.Context) (*api.HealthResponse, error) {
	return &api.HealthResponse{
		Status: api.HealthResponseStatusOk,
	}, nil
}

func (h *Handler) GetCurrentUser(ctx context.Context) (*api.User, error) {
	principal, err := middleware.CurrentPrincipal(ctx)

	if err != nil {
		return nil, err
	}

	user, err := h.auth.User(ctx, principal.UserID)

	if err != nil {
		return nil, err
	}

	response := apiUser(user)
	return &response, nil
}

func (h *Handler) ResolveUser(ctx context.Context, params api.ResolveUserParams) (*api.User, error) {
	if _, err := currentUserID(ctx); err != nil {
		return nil, err
	}

	user, err := h.auth.ResolveUser(ctx, params.Username)

	if err != nil {
		return nil, err
	}

	response := apiUser(user)
	return &response, nil
}

func (h *Handler) RegisterUser(ctx context.Context, request *api.RegisterUserRequest) (*api.User, error) {
	user, err := h.auth.Register(ctx, request.Username, request.Password)

	if err != nil {
		return nil, err
	}

	response := apiUser(user)
	return &response, nil
}

func (h *Handler) LoginUser(ctx context.Context, request *api.LoginRequest) (*api.SessionResponseHeaders, error) {
	session, err := h.auth.Login(ctx, request.Username, request.Password)

	if err != nil {
		return nil, err
	}

	return h.sessionResponse(session), nil
}

func (h *Handler) RefreshSession(ctx context.Context) (*api.SessionResponseHeaders, error) {
	token, err := middleware.CurrentRefreshToken(ctx)

	if err != nil {
		return nil, err
	}

	session, err := h.auth.Refresh(ctx, token)

	if err != nil {
		return nil, err
	}

	return h.sessionResponse(session), nil
}

func (h *Handler) LogoutUser(ctx context.Context) (*api.LogoutUserNoContent, error) {
	token, err := middleware.CurrentRefreshToken(ctx)

	if err != nil {
		return nil, err
	}

	if err := h.auth.Logout(ctx, token); err != nil {
		return nil, err
	}

	cookie := h.sessionCookie("", time.Unix(1, 0).UTC(), -1)
	return &api.LogoutUserNoContent{
		CacheControl: api.NewOptString("no-store"),
		SetCookie:    api.NewOptString(cookie.String()),
	}, nil
}

func (h *Handler) sessionResponse(session domain.Session) *api.SessionResponseHeaders {
	cookie := h.sessionCookie(session.RefreshToken, session.RefreshExpiresAt, int(session.RefreshTokenTTL.Seconds()))
	return &api.SessionResponseHeaders{
		CacheControl: api.NewOptString("no-store"),
		SetCookie:    api.NewOptString(cookie.String()),
		Response: api.SessionResponse{
			AccessToken: session.AccessToken,
			TokenType:   api.SessionResponseTokenTypeBearer,
			ExpiresIn:   int(session.AccessTokenTTL.Seconds()),
			User:        apiUser(session.User),
		},
	}
}

func (h *Handler) sessionCookie(value string, expires time.Time, maxAge int) *http.Cookie {
	return &http.Cookie{
		Name:     "refresh_token",
		Value:    value,
		Path:     "/api/v1/auth",
		Expires:  expires,
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   h.cookieSecure,
		SameSite: http.SameSiteStrictMode,
	}
}

func apiUser(user domain.User) api.User {
	return api.User{
		ID:       uuid.UUID(user.ID),
		Username: string(user.Username),
	}
}
