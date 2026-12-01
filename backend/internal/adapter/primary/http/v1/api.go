package v1

import (
	"github.com/TakuyaYagam1/ForcAD/config"
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
)

type Handler struct {
	*authHandler
	*gameHandler
	*teamsHandler
	*tasksHandler
	*teamTasksHandler
	*scoreboardHandler
	*gameRulesHandler
	*flagsHandler
	*healthHandler
	*metricsHandler
	*eventsHandler
	*BackupHandler
}

func NewHandler(
	game GameService,
	auth AuthService,
	flags FlagService,
	events EventService,
) *Handler {
	return &Handler{
		authHandler: &authHandler{
			auth: auth,
		},
		gameHandler: &gameHandler{
			game: game,
		},
		teamsHandler: &teamsHandler{
			game: game,
		},
		tasksHandler: &tasksHandler{
			game: game,
		},
		teamTasksHandler: &teamTasksHandler{
			game: game,
		},
		scoreboardHandler: &scoreboardHandler{
			game: game,
		},
		gameRulesHandler: &gameRulesHandler{
			game: game,
		},
		flagsHandler: &flagsHandler{
			flags: flags,
		},
		healthHandler:  &healthHandler{},
		metricsHandler: &metricsHandler{},
		eventsHandler: &eventsHandler{
			game:   game,
			events: events,
		},
	}
}

func (h *Handler) withConfig(cfg config.Config) *Handler {
	configured := *h

	if h.gameRulesHandler != nil {
		rules := *h.gameRulesHandler
		rules.cfg = cfg
		configured.gameRulesHandler = &rules
	}

	return &configured
}

var _ api.Handler = (*Handler)(nil)

var _ api.RawHandler = (*Handler)(nil)

var _ api.SecurityHandler = (*Handler)(nil)
