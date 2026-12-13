package bootstrap

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/TakuyaYagam1/skills/config"
	"github.com/jackc/pgx/v5/pgxpool"
)

type App struct {
	server          *http.Server
	pool            *pgxpool.Pool
	initialize      func(context.Context) error
	shutdownTimeout time.Duration
}

func NewPool(cfg config.Config) (*pgxpool.Pool, error) {
	pool, err := pgxpool.New(context.Background(), cfg.PostgresDSN)

	if err != nil {
		return nil, fmt.Errorf("configure PostgreSQL pool: %w", err)
	}

	return pool, nil
}

func NewApp(
	cfg config.Config,
	pool *pgxpool.Pool,
	handler http.Handler,
	initialize func(context.Context) error,
) (*App, error) {
	if pool == nil {
		return nil, errors.New("PostgreSQL pool is required")
	}

	if handler == nil || initialize == nil {
		pool.Close()
		return nil, errors.New("HTTP handler and initializer are required")
	}

	return &App{
		server: &http.Server{
			Addr:              cfg.HTTPAddr,
			Handler:           handler,
			ReadHeaderTimeout: 2 * time.Second,
			ReadTimeout:       5 * time.Second,
			WriteTimeout:      10 * time.Second,
			IdleTimeout:       60 * time.Second,
		},
		pool:            pool,
		initialize:      initialize,
		shutdownTimeout: cfg.ShutdownTimeout,
	}, nil
}

func (a *App) Run(ctx context.Context) error {
	defer a.pool.Close()

	initializeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)

	defer cancel()

	if err := a.initialize(initializeCtx); err != nil {
		return fmt.Errorf("initialize application: %w", err)
	}

	serveResult := make(chan error, 1)

	go func() {
		serveResult <- a.server.ListenAndServe()
	}()

	select {
	case err := <-serveResult:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}

		return fmt.Errorf("serve HTTP: %w", err)
	case <-ctx.Done():
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), a.shutdownTimeout)

	defer cancel()

	if err := a.server.Shutdown(shutdownCtx); err != nil {
		_ = a.server.Close()
		return fmt.Errorf("shut down HTTP server: %w", err)
	}

	if err := <-serveResult; !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("serve HTTP during shutdown: %w", err)
	}

	return nil
}
