package v1

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/ogen-go/ogen/ogenerrors"
)

var (
	errNotFound         = errors.New("route not found")
	errMethodNotAllowed = errors.New("method not allowed")
)

func (h *Handler) NewError(ctx context.Context, err error) *api.ErrorStatusCode {
	status, response := newError(ctx, err)
	return &api.ErrorStatusCode{
		StatusCode: status,
		Response:   response,
	}
}

func errorHandler(
	ctx context.Context,
	writer http.ResponseWriter,
	_ *http.Request,
	err error,
) {
	status, response := newError(ctx, err)
	writer.Header().Set("Content-Type", "application/json")
	writer.Header().Set("Cache-Control", "no-store")
	writer.Header().Set("X-Content-Type-Options", "nosniff")

	if requestID := requestIDFromContext(ctx); requestID != "" {
		writer.Header().Set(requestIDHeader, requestID)
	}

	writer.WriteHeader(status)
	_ = json.NewEncoder(writer).Encode(&response)
}

func newError(ctx context.Context, err error) (int, api.Error) {
	status := http.StatusInternalServerError
	code := "internal_error"
	message := "internal server error"

	switch {
	case errors.Is(err, domain.ErrInvalidCredentials):
		status = http.StatusUnauthorized
		code = "invalid_credentials"
		message = "invalid username or password"
	case errors.Is(err, domain.ErrInvalidAccessToken), errors.Is(err, ogenerrors.ErrSecurityRequirementIsNotSatisfied):
		status = http.StatusUnauthorized
		code = "unauthorized"
		message = "authentication required"
	case errors.Is(err, domain.ErrInvalidRefreshToken), errors.Is(err, domain.ErrSessionNotFound), errors.Is(err, domain.ErrSessionExpired), errors.Is(err, domain.ErrSessionRevoked):
		status = http.StatusUnauthorized
		code = "invalid_session"
		message = "session is no longer valid"
	case errors.Is(err, domain.ErrInvalidUsername), errors.Is(err, domain.ErrInvalidPassword),
		errors.Is(err, domain.ErrInvalidOrganizationName), errors.Is(err, domain.ErrInvalidOrgRole),
		errors.Is(err, domain.ErrInvalidInvitationToken), errors.Is(err, domain.ErrInvalidCursor),
		errors.Is(err, domain.ErrInvalidPageLimit), errors.Is(err, domain.ErrInvalidQualificationSchema),
		errors.Is(err, domain.ErrInvalidCredential), errors.Is(err, domain.ErrInvalidCredentialProof),
		errors.Is(err, domain.ErrInvalidDisclosureBundle), errors.Is(err, domain.ErrInvalidPortfolioName),
		errors.Is(err, domain.ErrInvalidHolderMessage), errors.Is(err, domain.ErrInvalidPortfolioPackage),
		errors.Is(err, domain.ErrInvalidPortfolioSample):
		status = http.StatusBadRequest
		code = "validation_error"
		message = "request validation failed"
	case errors.Is(err, domain.ErrPermissionDenied), errors.Is(err, domain.ErrDisclosureUnauthorized),
		errors.Is(err, domain.ErrInvalidEvidenceGrant), errors.Is(err, domain.ErrClaimNotPublic),
		errors.Is(err, domain.ErrPortfolioPermissionDenied):
		status = http.StatusForbidden
		code = "forbidden"
		message = "permission denied"
	case errors.Is(err, domain.ErrInvitationExpired):
		status = http.StatusGone
		code = "expired"
		message = "resource has expired"
	case errors.Is(err, domain.ErrInvitationUsed):
		status = http.StatusConflict
		code = "invitation_used"
		message = "invitation has already been used"
	case errors.Is(err, domain.ErrUsernameConflict), errors.Is(err, domain.ErrSessionConflict),
		errors.Is(err, domain.ErrInvitationConflict), errors.Is(err, domain.ErrMembershipConflict),
		errors.Is(err, domain.ErrOwnerRoleProtected), errors.Is(err, domain.ErrQualificationSchemaConflict):
		status = http.StatusConflict
		code = "conflict"
		message = "request conflicts with existing state"
	case errors.Is(err, domain.ErrUserNotFound), errors.Is(err, domain.ErrOrganizationNotFound),
		errors.Is(err, domain.ErrMembershipNotFound), errors.Is(err, domain.ErrInvitationNotFound),
		errors.Is(err, domain.ErrQualificationSchemaNotFound), errors.Is(err, domain.ErrCredentialNotFound),
		errors.Is(err, domain.ErrClaimNotFound), errors.Is(err, domain.ErrPortfolioNotFound),
		errors.Is(err, errNotFound):
		status = http.StatusNotFound
		code = "not_found"
		message = "resource not found"
	case errors.Is(err, domain.ErrPreviewUnavailable):
		status = http.StatusServiceUnavailable
		code = "unavailable"
		message = "service is temporarily unavailable"
	case errors.Is(err, errMethodNotAllowed):
		status = http.StatusMethodNotAllowed
		code = "method_not_allowed"
		message = "method not allowed"
	default:
		var bodyTooLarge *http.MaxBytesError
		var requestDecodeError *ogenerrors.DecodeRequestError
		var paramsDecodeError *ogenerrors.DecodeParamsError

		switch {
		case errors.As(err, &bodyTooLarge):
			status = http.StatusRequestEntityTooLarge
			code = "request_too_large"
			message = "request body exceeds the allowed size"
		case errors.As(err, &requestDecodeError), errors.As(err, &paramsDecodeError):
			status = http.StatusBadRequest
			code = "bad_request"
			message = "invalid request"
		}
	}

	return status, api.Error{
		Code:      code,
		Message:   message,
		RequestID: requestIDFromContext(ctx),
	}
}
