package postgres

import (
	"errors"
	"fmt"
	"testing"
	"testing/synctest"
	"time"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres/sqlc"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestUnknownTeamTokensShareOneRosterRead(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		db := &queryCounter{}
		repo := New(nil)
		repo.queries = sqlc.New(db)

		for i := range 12 {
			if _, err := repo.ActiveIDByToken(t.Context(), fmt.Sprintf("%016x", i)); !errors.Is(err, domain.ErrTeamTokenInvalid) {
				t.Fatalf("unknown token: %v", err)
			}
		}

		if db.calls != 1 {
			t.Fatalf("unknown tokens caused %d database calls, want one shared load", db.calls)
		}

		time.Sleep(time.Second)

		if _, err := repo.ActiveIDByToken(t.Context(), "0000000000000001"); !errors.Is(err, domain.ErrTeamTokenInvalid) || db.calls != 2 {
			t.Fatalf("expired roster: %d reads, %v", db.calls, err)
		}
	})
}
