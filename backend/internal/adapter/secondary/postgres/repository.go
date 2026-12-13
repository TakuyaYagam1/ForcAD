package postgres

import (
	"time"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres/sqlc"
	"github.com/TakuyaYagam1/ForcAD/internal/port/outbound"
	"github.com/jackc/pgx/v5/pgxpool"
	cachekit "github.com/wahrwelt-kit/go-cachekit"
)

type Repository struct {
	pool         *pgxpool.Pool
	queries      *sqlc.Queries
	playerTokens *cachekit.CachedValue[playerTokenSet]
}

func New(pool *pgxpool.Pool) *Repository {
	return &Repository{
		pool:    pool,
		queries: sqlc.New(pool),
		playerTokens: cachekit.MustNewCachedValue[playerTokenSet](
			"active-player-tokens", 100*time.Millisecond, cachekit.WithLoadTimeout(5*time.Second),
		),
	}
}

var (
	_ outbound.TeamRepository      = (*Repository)(nil)
	_ outbound.FlagRepository      = (*Repository)(nil)
	_ outbound.AttackRepository    = (*Repository)(nil)
	_ outbound.SessionRepository   = (*Repository)(nil)
	_ outbound.JobRepository       = (*Repository)(nil)
	_ outbound.OutboxRepository    = (*Repository)(nil)
	_ outbound.SchedulerRepository = (*Repository)(nil)
)
