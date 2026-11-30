package usecase

import (
	"context"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"golang.org/x/sync/singleflight"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

const (
	EventPageSize              = 100
	maxEventCursorLength       = 128
	maxAnnouncementTitleRunes  = 160
	maxAnnouncementBodyRunes   = 4000
	maxAnnouncementAuthorRunes = 160
	firstBloodCacheTTL         = time.Second
	firstBloodLoadTimeout      = 5 * time.Second
)

type EventRepository interface {
	ListEvents(ctx context.Context, after string, limit int) ([]domain.Event, error)
	ListFirstBlood(ctx context.Context, generation int64) ([]domain.Event, error)
	CreateAnnouncement(
		ctx context.Context,
		title, markdown, author string,
	) (domain.Event, error)
}

type firstBloodSnapshot struct {
	generation int64
	expiresAt  time.Time
	events     []domain.Event
}

type EventPublisher interface {
	Publish(ctx context.Context, event string, payload any) error
}

type Events struct {
	repository       EventRepository
	publisher        EventPublisher
	logger           *slog.Logger
	firstBloodMu     sync.Mutex
	firstBlood       firstBloodSnapshot
	firstBloodFlight singleflight.Group
}

func NewEvents(repository EventRepository, publisher EventPublisher, logger *slog.Logger) *Events {
	return &Events{
		repository: repository,
		publisher:  publisher,
		logger:     logger,
	}
}

func (e *Events) List(ctx context.Context, after string) ([]domain.Event, error) {
	const location = "usecase.Events.List"

	if len(after) > maxEventCursorLength {
		return nil, fmt.Errorf("%s - validate cursor: %w", location, domain.ErrEventCursorInvalid)
	}

	rows, err := e.repository.ListEvents(ctx, after, EventPageSize)

	if err != nil {
		return nil, fmt.Errorf("%s - read public events: %w", location, err)
	}

	return rows, nil
}

func (e *Events) FirstBlood(ctx context.Context, generation int64) ([]domain.Event, error) {
	const location = "usecase.Events.FirstBlood"

	if err := ctx.Err(); err != nil {
		return nil, fmt.Errorf("%s - read first blood: %w", location, err)
	}

	if events, ok := e.cachedFirstBlood(generation, time.Now()); ok {
		return events, nil
	}

	resultCh := e.firstBloodFlight.DoChan(strconv.FormatInt(generation, 10), func() (any, error) {
		if events, ok := e.cachedFirstBlood(generation, time.Now()); ok {
			return events, nil
		}

		loadCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), firstBloodLoadTimeout)

		defer cancel()

		events, err := e.repository.ListFirstBlood(loadCtx, generation)

		if err != nil {
			return nil, fmt.Errorf("%s - query first blood: %w", location, err)
		}

		e.firstBloodMu.Lock()

		if e.firstBlood.generation <= generation {
			e.firstBlood = firstBloodSnapshot{
				generation: generation,
				expiresAt:  time.Now().Add(firstBloodCacheTTL),
				events:     events,
			}
		}

		e.firstBloodMu.Unlock()
		return events, nil
	})

	var result singleflight.Result

	select {
	case <-ctx.Done():
		return nil, fmt.Errorf("%s - wait for first blood: %w", location, ctx.Err())
	case result = <-resultCh:
	}

	if err := ctx.Err(); err != nil {
		return nil, fmt.Errorf("%s - read shared first blood: %w", location, err)
	}

	if result.Err != nil {
		return nil, fmt.Errorf("%s - read shared first blood: %w", location, result.Err)
	}

	events, ok := result.Val.([]domain.Event)

	if !ok {
		return nil, fmt.Errorf("%s - invalid shared first-blood result type %T", location, result.Val)
	}

	return events, nil
}

func (e *Events) cachedFirstBlood(generation int64, now time.Time) ([]domain.Event, bool) {
	e.firstBloodMu.Lock()

	defer e.firstBloodMu.Unlock()

	if e.firstBlood.generation != generation || !now.Before(e.firstBlood.expiresAt) {
		return nil, false
	}

	return e.firstBlood.events, true
}

func (e *Events) Announce(
	ctx context.Context,
	title, markdown, author string,
) (domain.Event, error) {
	const location = "usecase.Events.Announce"

	title = strings.TrimSpace(title)
	markdown = strings.TrimSpace(markdown)
	author = strings.TrimSpace(author)

	if utf8.RuneCountInString(title) == 0 || utf8.RuneCountInString(title) > maxAnnouncementTitleRunes {
		return domain.Event{}, fmt.Errorf("%s - validate title: %w", location, &domain.ValidationError{
			Message: "Title must contain 1 to 160 characters",
		})
	}

	if utf8.RuneCountInString(markdown) == 0 || utf8.RuneCountInString(markdown) > maxAnnouncementBodyRunes {
		return domain.Event{}, fmt.Errorf("%s - validate markdown: %w", location, &domain.ValidationError{
			Message: "Markdown must contain 1 to 4000 characters",
		})
	}

	if utf8.RuneCountInString(author) == 0 || utf8.RuneCountInString(author) > maxAnnouncementAuthorRunes {
		return domain.Event{}, fmt.Errorf("%s - validate author: %w", location, &domain.ValidationError{
			Message: "Author must contain 1 to 160 characters",
		})
	}

	created, err := e.repository.CreateAnnouncement(ctx, title, markdown, author)

	if err != nil {
		return domain.Event{}, fmt.Errorf("%s - save announcement: %w", location, err)
	}

	if e.publisher != nil {
		if err := e.publisher.Publish(ctx, string(domain.EventAdminMessage), map[string]any{
			"data": created,
		}); err != nil && ctx.Err() == nil {
			e.logger.Warn("announcement notification unavailable", "error", err)
		}
	}

	return created, nil
}
