package application_test

import (
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/TakuyaYagam1/ForcAD/config"
	"github.com/TakuyaYagam1/ForcAD/integration_test/testutil"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
)

func TestFlagQuotaRequiresActivePlayerAcrossReceivers(t *testing.T) {
	redisAddr := os.Getenv("FORCAD_TEST_REDIS_ADDR")

	if redisAddr == "" {
		t.Skip("local Redis integration endpoint is not set")
	}

	pool, dsn := testutil.Database(t)
	document, err := config.DecodeDocument(strings.NewReader(`game:
  start_time: "2050-01-01 00:00:00"
  round_time: 60
  flag_lifetime: 5
tasks:
  - name: example
    checker: fixture.py
teams:
  - name: first
    ip: 192.0.2.1
    token: "0000000000000001"
  - name: second
    ip: 192.0.2.2
    token: "0000000000000002"
  - name: practice
    ip: 192.0.2.3
    token: "0000000000000003"
    kind: npc
`))

	if err != nil {
		t.Fatal(err)
	}

	if _, err := postgres.NewGameStore(pool).Initialize(t.Context(), document); err != nil {
		t.Fatal(err)
	}

	update := func(statement string) {
		t.Helper()

		if _, err := pool.Exec(t.Context(), statement); err != nil {
			t.Fatal(err)
		}
	}

	update(`UPDATE GameConfig SET game_running=TRUE, real_round=1`)

	var servers [2]*applicationProcess

	for i := range servers {
		servers[i] = startApplication(t, map[string]string{
			"FORCAD_ROLE":  "receiver",
			"DATABASE_URL": dsn,
			"REDIS_ADDR":   redisAddr,
			"REDIS_DB":     "15",
			"FLAG_RATE":    "1",
			"FLAG_BURST":   "100",
		})
	}

	client := &http.Client{
		Timeout: 5 * time.Second,
	}
	batch := `[` + strings.Repeat(`"bad",`, 99) + `"bad"]`

	submit := func(replica int, path, token string) int {
		t.Helper()
		req, err := http.NewRequestWithContext(t.Context(), http.MethodPut, servers[replica].URL+path, strings.NewReader(batch))

		if err != nil {
			t.Fatal(err)
		}

		req.Header.Set("Content-Type", "application/json")

		if token != "" {
			req.Header.Set("X-Team-Token", token)
		}

		reply, err := client.Do(req)

		if err != nil {
			t.Fatal(err)
		}

		defer reply.Body.Close()

		return reply.StatusCode
	}

	const first = "0000000000000001"
	const second = "0000000000000002"
	const rotated = "0000000000000004"

	for i, token := range []string{"", "invalid", "0000000000000000", "0000000000000003"} {
		if got := submit(i%2, "/flags/", token); got != http.StatusBadRequest {
			t.Fatalf("invalid credential case %d: HTTP %d", i, got)
		}
	}

	if got := submit(0, "/flags", first); got != http.StatusOK {
		t.Fatalf("first team: HTTP %d", got)
	}

	if got := submit(1, "/flags/", first); got != http.StatusTooManyRequests {
		t.Fatalf("same team on another receiver: HTTP %d", got)
	}

	update(`UPDATE Teams SET active=FALSE WHERE name='second'`)

	if got := submit(1, "/flags", second); got != http.StatusBadRequest {
		t.Fatalf("disabled team: HTTP %d", got)
	}

	update(`UPDATE Teams SET active=TRUE, token='0000000000000004' WHERE name='second'`)

	if got := submit(0, "/flags/", second); got != http.StatusBadRequest {
		t.Fatalf("revoked token: HTTP %d", got)
	}

	deadline := time.Now().Add(2 * time.Second)

	for {
		got := submit(0, "/flags/", rotated)

		if got == http.StatusOK {
			break
		}

		if got != http.StatusBadRequest || time.Now().After(deadline) {
			t.Fatalf("second team's independent budget after rotation: HTTP %d", got)
		}

		time.Sleep(20 * time.Millisecond)
	}
}
