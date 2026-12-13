package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/TakuyaYagam1/skills/config"
	previewworker "github.com/TakuyaYagam1/skills/internal/adapter/primary/previewworker"
	"github.com/TakuyaYagam1/skills/internal/bootstrap"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

const previewRequestTimeout = 5 * time.Second

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)

	defer stop()

	if err := run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	command := "serve"

	if len(args) > 1 {
		return errors.New("usage: skills [serve|preview-worker|migrate|migrate-down]")
	}

	if len(args) == 1 {
		command = args[0]
	}

	switch command {
	case "serve":
		cfg, err := config.Load()

		if err != nil {
			return err
		}

		if err := migrate(ctx, "up", cfg.PostgresDSN); err != nil {
			return fmt.Errorf("apply database migrations: %w", err)
		}

		return bootstrap.Run(ctx, cfg)
	case "preview-worker":
		return runPreviewWorker(ctx)
	case "migrate":
		return migrate(ctx, "up", os.Getenv("POSTGRES_DSN"))
	case "migrate-down":
		return migrate(ctx, "down", os.Getenv("POSTGRES_DSN"))
	default:
		return errors.New("usage: skills [serve|preview-worker|migrate|migrate-down]")
	}
}

func runPreviewWorker(ctx context.Context) error {
	root, err := config.PortfolioRoot()

	if err != nil {
		return err
	}

	handler, err := previewworker.NewHandler(root, previewRequestTimeout)

	if err != nil {
		return err
	}

	listener, err := previewworker.Listen(filepath.Join(root, previewworker.SocketName))

	if err != nil {
		return err
	}

	defer listener.Close()

	return handler.Serve(ctx, listener)
}

func migrate(ctx context.Context, action, dsn string) error {
	if action != "up" && action != "down" {
		return fmt.Errorf("unsupported migration action: %s", action)
	}

	if strings.TrimSpace(dsn) == "" {
		return errors.New("POSTGRES_DSN is required")
	}

	database, err := sql.Open("pgx", dsn)

	if err != nil {
		return fmt.Errorf("open PostgreSQL: %w", err)
	}

	database.SetMaxOpenConns(1)
	database.SetMaxIdleConns(1)

	if err := database.PingContext(ctx); err != nil {
		_ = database.Close()
		return fmt.Errorf("connect to PostgreSQL: %w", err)
	}

	provider, err := goose.NewProvider(goose.DialectPostgres, database, fs.FS(os.DirFS("db/migrations")))

	if err != nil {
		_ = database.Close()
		return fmt.Errorf("configure PostgreSQL migrations: %w", err)
	}

	defer func() {
		_ = provider.Close()
	}()

	if action == "up" {
		_, err = provider.Up(ctx)
	} else {
		_, err = provider.Down(ctx)
	}

	if err != nil {
		return fmt.Errorf("run PostgreSQL migrations: %w", err)
	}

	return nil
}
