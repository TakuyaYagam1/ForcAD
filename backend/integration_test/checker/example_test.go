package checker_test

import (
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	processchecker "github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/checker"
)

func runExample(
	t *testing.T,
	host string,
	action processchecker.Action,
	private string,
	place int,
	want processchecker.Status,
) {
	t.Helper()
	t.Setenv("PYTHONDONTWRITEBYTECODE", "1")
	python, err := exec.LookPath("python3")

	if err != nil {
		t.Fatal(err)
	}

	program, err := filepath.Abs("../../../example_game_service/checker/checker.py")

	if err != nil {
		t.Fatal(err)
	}

	const flag = "SBCDEFGHIJKLMNOPQRSTUVWXYZ12345="

	runner := processchecker.NewRunner(processchecker.Options{
		DisableMemoryLimit: true,
	})
	result, err := runner.Run(t.Context(), processchecker.Request{
		Executable:      program,
		Action:          action,
		TeamIP:          host,
		PrivateFlagData: private,
		Flag:            flag,
		VulnNumber:      place,
		EnvPath:         filepath.Dir(python),
		Timeout:         20 * time.Second,
	})

	if err != nil {
		t.Fatal(err)
	}

	if result.Status != want || result.ExitCode != int(want) || result.TimedOut {
		t.Fatalf("status=%d exit=%d timeout=%t, want %d", result.Status, result.ExitCode, result.TimedOut, want)
	}

	output := string(result.Stdout) + string(result.Stderr)

	if strings.Contains(output, flag) || strings.Contains(output, "private-password") {
		t.Fatal("checker failure exposed private data")
	}
}

func TestExampleServiceFailure(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
		want   processchecker.Status
	}{
		{"malformed", 200, "not JSON", processchecker.StatusMumble},
		{"shape", 200, `[]`, processchecker.StatusMumble},
		{"unhealthy", 200, `{"status":"bad"}`, processchecker.StatusMumble},
		{"oversized", 200, strings.Repeat("x", 65537), processchecker.StatusMumble},
		{"redirect", 302, "", processchecker.StatusMumble},
		{"bad request", 400, "", processchecker.StatusMumble},
		{"overload", 429, "", processchecker.StatusDown},
		{"server error", 503, "", processchecker.StatusDown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32

			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)

				if r.URL.Path != "/healthz" || r.Method != http.MethodGet {
					t.Error("unexpected request before a successful health check")
				}

				if len(r.Header.Values("User-Agent")) != 1 || strings.TrimSpace(r.UserAgent()) == "" {
					t.Error("expected a single nonempty User-Agent")
				}

				w.Header().Set("Content-Type", "application/json")
				w.Header().Set("Location", "/unexpected")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))

			defer server.Close()

			runExample(t, server.Listener.Addr().String(), processchecker.ActionCheck, "", 0, tc.want)

			if calls.Load() != 1 {
				t.Fatal("expected exactly one health request")
			}
		})
	}
}

func TestExampleInvalidPrivateData(t *testing.T) {
	const wrongPlace = `{"version":1,"place":1,"username":"user","password":"private-password","credential_id":"a208a779-0433-4354-a3ef-b6b85d794cf2"}`

	for _, private := range []string{"broken", "null", "[]", "{}", strings.Repeat("x", 4097), wrongPlace} {
		runExample(t, "127.0.0.1", processchecker.ActionGet, private, 2, processchecker.StatusCheckFailed)
	}

	runExample(t, "127.0.0.1", processchecker.ActionPut, strings.Repeat("a", 40), 3, processchecker.StatusCheckFailed)
}

func TestExampleConnectionFailure(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	host := server.Listener.Addr().String()
	server.Close()
	runExample(t, host, processchecker.ActionCheck, "", 0, processchecker.StatusDown)
}
