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

	makeBatch := func(size int) string {
		return `[` + strings.Repeat(`"bad",`, size-1) + `"bad"]`
	}

	fullBatch := makeBatch(100)
	halfBatch := makeBatch(50)

	submit := func(
		replica int,
		path, token, batch string,
	) int {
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
		if got := submit(i%2, "/flags/", token, fullBatch); got != http.StatusBadRequest {
			t.Fatalf("invalid credential case %d: HTTP %d", i, got)
		}
	}

	if got := submit(0, "/flags", first, fullBatch); got != http.StatusOK {
		t.Fatalf("first team: HTTP %d", got)
	}

	if got := submit(1, "/flags/", first, fullBatch); got != http.StatusTooManyRequests {
		t.Fatalf("same team on another receiver: HTTP %d", got)
	}

	update(`UPDATE Teams SET active=FALSE WHERE name='second'`)

	if got := submit(1, "/flags", second, fullBatch); got != http.StatusBadRequest {
		t.Fatalf("disabled team: HTTP %d", got)
	}

	update(`UPDATE Teams SET active=TRUE, token='0000000000000004' WHERE name='second'`)

	for replica := range servers {
		if got := submit(replica, "/flags/", second, fullBatch); got != http.StatusBadRequest {
			t.Fatalf("revoked token on receiver %d: HTTP %d", replica, got)
		}
	}

	waitForRotatedToken := func(replica int) {
		t.Helper()

		deadline := time.Now().Add(2 * time.Second)

		for {
			got := submit(replica, "/flags/", rotated, halfBatch)

			if got == http.StatusOK {
				return
			}

			if got != http.StatusBadRequest || time.Now().After(deadline) {
				t.Fatalf("rotated token on receiver %d: HTTP %d, want 200 after cache refresh", replica, got)
			}

			time.Sleep(20 * time.Millisecond)
		}
	}

	waitForRotatedToken(0)
	waitForRotatedToken(1)

	if got := submit(1, "/flags/", rotated, fullBatch); got != http.StatusTooManyRequests {
		t.Fatalf("rotated token after the shared 100-flag quota was consumed: HTTP %d", got)
	}
}
