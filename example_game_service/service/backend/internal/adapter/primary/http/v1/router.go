package v1

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/skills/internal/adapter/primary/http/middleware"
	"github.com/TakuyaYagam1/skills/internal/usecase"
)

const (
	jsonBodyLimitBytes      int64 = 128 << 10
	portfolioMultipartLimit int64 = 1088 << 10
	portfolioPackagesPrefix       = "/api/v1/portfolios/"
	portfolioPackagesSuffix       = "/packages"
)

type Handler struct {
	auth          *usecase.Auth
	organizations *usecase.Organization
	features      FeatureSet
	cookieSecure  bool
}

type FeatureSet struct {
	Credential *usecase.Credential
	Portfolio  *usecase.Portfolio
}

var _ api.Handler = (*Handler)(nil)

func NewHandler(
	auth *usecase.Auth,
	organizations *usecase.Organization,
	features FeatureSet,
	cookieSecure bool,
) *Handler {
	return &Handler{
		auth:          auth,
		organizations: organizations,
		features:      features,
		cookieSecure:  cookieSecure,
	}
}

func NewServer(handler *Handler, security *middleware.SecurityHandler) (http.Handler, error) {
	server, err := api.NewServer(
		handler,
		security,
		api.WithErrorHandler(errorHandler),
		api.WithNotFound(func(writer http.ResponseWriter, request *http.Request) {
			errorHandler(request.Context(), writer, request, errNotFound)
		}),
		api.WithMethodNotAllowed(func(writer http.ResponseWriter, request *http.Request, allowed string) {
			if allowed != "" {
				writer.Header().Set("Allow", allowed)
			}

			errorHandler(request.Context(), writer, request, errMethodNotAllowed)
		}),
	)

	if err != nil {
		return nil, fmt.Errorf("create OpenAPI router: %w", err)
	}

	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		requestID := request.Header.Get(requestIDHeader)

		if !validRequestID(requestID) {
			requestID = newRequestID()
		}

		writer.Header().Set(requestIDHeader, requestID)
		writer.Header().Set("Cache-Control", "no-store")
		writer.Header().Set("X-Content-Type-Options", "nosniff")
		request = request.WithContext(withRequestID(request.Context(), requestID))
		bodyLimit := requestBodyLimit(request)

		if request.ContentLength > bodyLimit {
			errorHandler(request.Context(), writer, request, &http.MaxBytesError{
				Limit: bodyLimit,
			})
			return
		}

		request.Body = http.MaxBytesReader(writer, request.Body, bodyLimit)
		server.ServeHTTP(writer, request)
	}), nil
}

func requestBodyLimit(request *http.Request) int64 {
	if request.Method != http.MethodPost || !strings.HasPrefix(request.URL.Path, portfolioPackagesPrefix) || !strings.HasSuffix(request.URL.Path, portfolioPackagesSuffix) {
		return jsonBodyLimitBytes
	}

	portfolioID := strings.TrimSuffix(strings.TrimPrefix(request.URL.Path, portfolioPackagesPrefix), portfolioPackagesSuffix)

	if portfolioID == "" || strings.Contains(portfolioID, "/") {
		return jsonBodyLimitBytes
	}

	return portfolioMultipartLimit
}
