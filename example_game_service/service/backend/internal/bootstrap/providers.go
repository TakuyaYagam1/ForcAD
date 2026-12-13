package bootstrap

import (
	"context"
	"fmt"

	"github.com/TakuyaYagam1/skills/config"
)

func Run(ctx context.Context, cfg config.Config) error {
	app, err := Build(cfg)

	if err != nil {
		return fmt.Errorf("initialize application: %w", err)
	}

	return app.Run(ctx)
}
