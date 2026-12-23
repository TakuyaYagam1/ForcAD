package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAdminOriginAcceptsAnyConfiguredOrigin(t *testing.T) {
	allowed := []string{"https://public.example", "http://10.0.0.10"}

	for _, test := range []struct {
		name   string
		origin string
		status int
	}{
		{
			name:   "public origin",
			origin: "https://public.example",
			status: http.StatusNoContent,
		},
		{
			name:   "private origin",
			origin: "http://10.0.0.10",
			status: http.StatusNoContent,
		},
		{
			name:   "unlisted origin",
			origin: "https://other.example",
			status: http.StatusForbidden,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, "/api/v1/admin/teams/", nil)
			request.Header.Set("Origin", test.origin)
			writer := httptest.NewRecorder()
			AdminOrigin(allowed...)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusNoContent)
			})).ServeHTTP(writer, request)

			if writer.Code != test.status {
				t.Fatalf("status = %d, want %d", writer.Code, test.status)
			}
		})
	}
}
