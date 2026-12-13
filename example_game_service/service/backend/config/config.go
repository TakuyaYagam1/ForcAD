package config

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	HTTPAddr            string
	PostgresDSN         string
	PortfolioRoot       string
	AccessTokenTTL      time.Duration
	ShutdownTimeout     time.Duration
	SessionCookieSecure bool
}

func Load() (Config, error) {
	postgresDSN := strings.TrimSpace(os.Getenv("POSTGRES_DSN"))

	if postgresDSN == "" {
		return Config{}, errors.New("POSTGRES_DSN is required")
	}

	portfolioRoot, err := PortfolioRoot()

	if err != nil {
		return Config{}, err
	}

	httpAddr := strings.TrimSpace(os.Getenv("HTTP_ADDR"))

	if httpAddr == "" {
		httpAddr = ":8081"
	}

	sessionCookieSecure := false

	if value := strings.TrimSpace(os.Getenv("SESSION_COOKIE_SECURE")); value != "" {
		enabled, err := strconv.ParseBool(value)

		if err != nil {
			return Config{}, errors.New("SESSION_COOKIE_SECURE must be a boolean")
		}

		sessionCookieSecure = enabled
	}

	return Config{
		HTTPAddr:            httpAddr,
		PostgresDSN:         postgresDSN,
		PortfolioRoot:       portfolioRoot,
		AccessTokenTTL:      5 * time.Minute,
		ShutdownTimeout:     10 * time.Second,
		SessionCookieSecure: sessionCookieSecure,
	}, nil
}

func PortfolioRoot() (string, error) {
	path := strings.TrimSpace(os.Getenv("PORTFOLIO_ROOT"))

	if path == "" {
		return "", errors.New("PORTFOLIO_ROOT is required")
	}

	if !filepath.IsAbs(path) {
		return "", errors.New("PORTFOLIO_ROOT must be an absolute path")
	}

	if err := os.MkdirAll(path, 0o700); err != nil {
		return "", err
	}

	return filepath.EvalSymlinks(path)
}
