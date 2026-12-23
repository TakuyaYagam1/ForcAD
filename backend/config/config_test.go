package config

import (
	"slices"
	"strings"
	"testing"
)

func loadTest(values map[string]string) (Config, error) {
	return Load(func(key string) (string, bool) {
		v, ok := values[key]
		return v, ok
	})
}

func TestPublicOriginsParseWithLegacyFallback(t *testing.T) {
	t.Run("configured list", func(t *testing.T) {
		cfg, err := loadTest(map[string]string{
			"FORCAD_ROLE":    "worker",
			"PUBLIC_ORIGIN":  "https://public.example",
			"PUBLIC_ORIGINS": "https://public.example, http://10.0.0.10\nhttps://admin.example/",
		})

		if err != nil {
			t.Fatal(err)
		}

		want := []string{
			"https://public.example",
			"http://10.0.0.10",
			"https://admin.example",
		}

		if !slices.Equal(cfg.PublicOrigins, want) {
			t.Fatalf("public origins = %v, want %v", cfg.PublicOrigins, want)
		}
	})

	t.Run("legacy fallback", func(t *testing.T) {
		cfg, err := loadTest(map[string]string{
			"FORCAD_ROLE":   "worker",
			"PUBLIC_ORIGIN": "https://public.example",
		})

		if err != nil {
			t.Fatal(err)
		}

		if !slices.Equal(cfg.PublicOrigins, []string{"https://public.example"}) {
			t.Fatalf("public origins = %v", cfg.PublicOrigins)
		}
	})
}

func TestPublicOriginsRejectPaths(t *testing.T) {
	for _, value := range []string{
		"https://public.example/admin",
		"https://public.example,,https://private.example",
	} {
		t.Run(value, func(t *testing.T) {
			_, err := loadTest(map[string]string{
				"FORCAD_ROLE":    "worker",
				"PUBLIC_ORIGINS": value,
			})

			if err == nil || !strings.Contains(err.Error(), "PUBLIC_ORIGINS") {
				t.Fatalf("expected PUBLIC_ORIGINS validation error, got %v", err)
			}
		})
	}
}

func TestRuntimeBounds(t *testing.T) {
	for _, key := range []string{"DATABASE_MAX_CONNS", "WORKER_CONCURRENCY", "FLAG_RATE", "FLAG_BURST"} {
		t.Run(key, func(t *testing.T) {
			_, err := loadTest(map[string]string{
				"FORCAD_ROLE": "receiver",
				key:           "0",
			})

			if err == nil || !strings.Contains(err.Error(), key) {
				t.Fatalf("expected bounded %s: %v", key, err)
			}
		})
	}
}

func TestPFRHintLimit(t *testing.T) {
	const key = "FORCAD_PFR_HINT_LIMIT_BYTES"

	for _, tc := range []struct {
		value string
		want  int
	}{
		{"", 2048},
		{"1", 1},
		{"4096", 4096},
		{"2097152", 2 << 20},
		{"0", 0},
		{"-1", 0},
		{"2097153", 0},
		{"2KiB", 0},
	} {
		t.Run(tc.value, func(t *testing.T) {
			env := map[string]string{
				"FORCAD_ROLE": "worker",
			}

			if tc.value != "" {
				env[key] = tc.value
			}

			cfg, err := loadTest(env)

			if tc.want == 0 {
				if err == nil || !strings.Contains(err.Error(), key) {
					t.Fatalf("expected invalid hint limit, got %v", err)
				}

				return
			}

			if err != nil || cfg.PFRHintLimitBytes != tc.want {
				t.Fatalf("hint limit = %d, want %d; error: %v", cfg.PFRHintLimitBytes, tc.want, err)
			}
		})
	}
}

func TestHTTPInflightLimitsByRole(t *testing.T) {
	for _, test := range []struct {
		name, role, common, override string
		want                         int
	}{
		{
			name: "default",
			role: "receiver",
			want: 128,
		},
		{
			name:   "common fallback",
			role:   "receiver",
			common: "64",
			want:   64,
		},
		{
			name:     "API override",
			role:     "api",
			common:   "64",
			override: "256",
			want:     256,
		},
		{
			name:     "receiver override",
			role:     "receiver",
			common:   "64",
			override: "128",
			want:     128,
		},
		{
			name:     "zero",
			role:     "api",
			common:   "64",
			override: "0",
		},
		{
			name:     "above maximum",
			role:     "receiver",
			override: "4097",
		},
		{
			name:     "malformed",
			role:     "receiver",
			override: "invalid",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			values := map[string]string{
				"FORCAD_ROLE":    test.role,
				"ADMIN_USERNAME": "operator",
				"ADMIN_PASSWORD": strings.Repeat("a", 16),
			}

			if test.common != "" {
				values["HTTP_MAX_INFLIGHT"] = test.common
			}

			if test.override != "" {
				values["FORCAD_"+strings.ToUpper(test.role)+"_HTTP_MAX_INFLIGHT"] = test.override
			}

			cfg, err := loadTest(values)

			if test.want == 0 {
				if err == nil || !strings.Contains(err.Error(), "HTTP_MAX_INFLIGHT") {
					t.Fatalf("expected admission validation error, got %v", err)
				}

				return
			}

			if err != nil || cfg.HTTPMaxInflight != test.want {
				t.Fatalf("admission = %d, want %d; error: %v", cfg.HTTPMaxInflight, test.want, err)
			}
		})
	}
}

func TestLoginLimitAtProxyRequiresExplicitValidSetting(t *testing.T) {
	for _, test := range []struct {
		name, value string
		want        bool
		wantErr     bool
	}{
		{
			name: "direct by default",
		},
		{
			name:  "proxy enabled",
			value: "true",
			want:  true,
		},
		{
			name:    "invalid setting",
			value:   "garbage",
			wantErr: true,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			values := map[string]string{
				"FORCAD_ROLE":    "api",
				"ADMIN_USERNAME": "operator",
				"ADMIN_PASSWORD": strings.Repeat("a", 16),
			}

			if test.value != "" {
				values["FORCAD_LOGIN_RATE_LIMIT_AT_PROXY"] = test.value
			}

			cfg, err := loadTest(values)

			if test.wantErr {
				if err == nil || !strings.Contains(err.Error(), "FORCAD_LOGIN_RATE_LIMIT_AT_PROXY") {
					t.Fatalf("invalid proxy setting accepted: %v", err)
				}

				return
			}

			if err != nil || cfg.LoginRateLimitAtProxy != test.want {
				t.Fatalf("proxy limiter = %t, want %t; error: %v", cfg.LoginRateLimitAtProxy, test.want, err)
			}
		})
	}
}

func TestDatabasePoolerKeepsCredentialsAndSeparatesRoles(t *testing.T) {
	for role, limit := range map[string]int32{
		"api":      16,
		"receiver": 16,
		"worker":   4,
		"ticker":   8,
	} {
		c, err := loadTest(map[string]string{
			"ADMIN_USERNAME":       "operator",
			"ADMIN_PASSWORD":       strings.Repeat("a", 16),
			"FORCAD_ROLE":          role,
			"POSTGRES_HOST":        "database.example",
			"POSTGRES_DB":          "custom",
			"POSTGRES_PASSWORD":    "a@b/c?d#e",
			"DATABASE_POOLER_ADDR": "pgbouncer:6432",
		})

		if err != nil {
			t.Fatal(err)
		}

		if c.DatabaseMaxConns != limit || !strings.Contains(c.DatabaseURL, "@pgbouncer:6432/forcad_"+role+"?") || !strings.Contains(c.DatabaseURL, "a%40b%2Fc%3Fd%23e") {
			t.Fatalf("incorrect pooler routing or limit for %s", role)
		}
	}

	c, err := loadTest(map[string]string{
		"FORCAD_ROLE":                        "receiver",
		"DATABASE_MAX_CONNS":                 "50",
		"FORCAD_RECEIVER_DATABASE_MAX_CONNS": "24",
	})

	if err != nil || c.DatabaseMaxConns != 24 {
		t.Fatalf("role override: limit=%d err=%v", c.DatabaseMaxConns, err)
	}

	c, err = loadTest(map[string]string{
		"FORCAD_ROLE":                      "worker",
		"DATABASE_MAX_CONNS":               "50",
		"FORCAD_WORKER_DATABASE_MAX_CONNS": "24",
	})

	if err != nil || c.DatabaseMaxConns != 24 {
		t.Fatalf("worker role override: limit=%d err=%v", c.DatabaseMaxConns, err)
	}

	if _, err := loadTest(map[string]string{
		"FORCAD_ROLE":          "worker",
		"DATABASE_POOLER_ADDR": "missing-port",
	}); err == nil {
		t.Fatal("invalid pooler endpoint accepted")
	}
}

func TestDatabaseMinimumPoolSize(t *testing.T) {
	for _, test := range []struct {
		name     string
		settings map[string]string
		want     int32
		invalid  bool
	}{
		{
			name: "default",
		},
		{
			name: "zero",
			settings: map[string]string{
				"DATABASE_MIN_CONNS": "0",
			},
		},
		{
			name: "partial",
			settings: map[string]string{
				"DATABASE_MIN_CONNS": "8",
			},
			want: 8,
		},
		{
			name: "full",
			settings: map[string]string{
				"DATABASE_MIN_CONNS": "16",
			},
			want: 16,
		},
		{
			name: "configured maximum",
			settings: map[string]string{
				"DATABASE_MAX_CONNS": "1000",
				"DATABASE_MIN_CONNS": "1000",
			},
			want: 1000,
		},
		{
			name: "negative",
			settings: map[string]string{
				"DATABASE_MIN_CONNS": "-1",
			},
			invalid: true,
		},
		{
			name: "above maximum",
			settings: map[string]string{
				"DATABASE_MIN_CONNS": "17",
			},
			invalid: true,
		},
		{
			name: "role maximum",
			settings: map[string]string{
				"DATABASE_MAX_CONNS":                 "50",
				"FORCAD_RECEIVER_DATABASE_MAX_CONNS": "24",
				"DATABASE_MIN_CONNS":                 "25",
			},
			invalid: true,
		},
		{
			name: "fraction",
			settings: map[string]string{
				"DATABASE_MIN_CONNS": "1.5",
			},
			invalid: true,
		},
		{
			name: "malformed",
			settings: map[string]string{
				"DATABASE_MIN_CONNS": "invalid",
			},
			invalid: true,
		},
		{
			name: "overflow",
			settings: map[string]string{
				"DATABASE_MIN_CONNS": "999999999999999999999",
			},
			invalid: true,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			values := map[string]string{
				"FORCAD_ROLE": "receiver",
			}

			for key, value := range test.settings {
				values[key] = value
			}

			cfg, err := loadTest(values)

			if test.invalid {
				if err == nil || !strings.Contains(err.Error(), "DATABASE_MIN_CONNS") {
					t.Fatalf("expected DATABASE_MIN_CONNS validation error, got %v", err)
				}

				return
			}

			if err != nil || cfg.DatabaseMinConns != test.want {
				t.Fatalf("minimum connections = %d, want %d; error: %v", cfg.DatabaseMinConns, test.want, err)
			}
		})
	}
}

func TestAdminCredentialsRequiredOnlyForAdminProcess(t *testing.T) {
	if _, err := loadTest(nil); err == nil {
		t.Fatal("admin API accepted empty credentials")
	}

	if _, err := loadTest(map[string]string{
		"FORCAD_ROLE": "receiver",
	}); err != nil {
		t.Fatal(err)
	}
}

func TestSecretsAreEncodedAndNotReturnedInErrors(t *testing.T) {
	c, err := loadTest(map[string]string{
		"FORCAD_ROLE":        "worker",
		"POSTGRES_PASSWORD":  "a@b/c?d#e",
		"DATABASE_MAX_CONNS": "16",
	})

	if err != nil {
		t.Fatal(err)
	}

	if !strings.Contains(c.DatabaseURL, "a%40b%2Fc%3Fd%23e") {
		t.Fatal("password must be URL escaped")
	}

	_, err = loadTest(map[string]string{
		"FORCAD_ROLE":  "worker",
		"DATABASE_URL": "secret://private-password",
	})

	if err == nil || strings.Contains(err.Error(), "private-password") {
		t.Fatal("invalid URL error exposed a secret")
	}
}

func TestProxyFlagIPRequestRateIsOptionalAndValidated(t *testing.T) {
	cfg, err := loadTest(map[string]string{
		"FORCAD_ROLE": "worker",
	})

	if err != nil || cfg.ProxyFlagIPRequestRate != nil {
		t.Fatalf("unconfigured per-IP rate = %v, error = %v", cfg.ProxyFlagIPRequestRate, err)
	}

	cfg, err = loadTest(map[string]string{
		"FORCAD_ROLE":         "worker",
		"FORCAD_FLAGS_IP_RPS": "123",
	})

	if err != nil {
		t.Fatal(err)
	}

	if cfg.ProxyFlagIPRequestRate == nil || *cfg.ProxyFlagIPRequestRate != 123 {
		t.Errorf("per-IP proxy rate = %v, want 123", cfg.ProxyFlagIPRequestRate)
	}

	for _, rate := range []string{"0", "many", "1000001"} {
		if _, err := loadTest(map[string]string{
			"FORCAD_ROLE":         "worker",
			"FORCAD_FLAGS_IP_RPS": rate,
		}); err == nil {
			t.Errorf("invalid proxy rate %q accepted", rate)
		}
	}
}
