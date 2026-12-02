package v1

import (
	"context"
	"strings"
	"testing"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

type taskSaveSpy struct {
	GameService

	calls int
}

func (g *taskSaveSpy) SaveTask(_ context.Context, task domain.Task, _ *string) (domain.Task, error) {
	g.calls++
	return task, nil
}

func TestTaskHandlersRejectInvalidFlagPrefixBeforeSave(t *testing.T) {
	tests := []struct {
		name   string
		invoke func(*tasksHandler) error
	}{
		{
			name: "create",
			invoke: func(handler *tasksHandler) error {
				_, err := handler.CreateAdminTask(context.Background(), &api.AdminTaskWrite{
					Name: "_service",
				})
				return err
			},
		},
		{
			name: "update",
			invoke: func(handler *tasksHandler) error {
				_, err := handler.UpdateAdminTask(
					context.Background(),
					&api.AdminTaskUpdate{
						Name: "-service",
					},
					api.UpdateAdminTaskParams{
						TaskID: uuid.Nil(),
					},
				)
				return err
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			game := &taskSaveSpy{}
			handler := &tasksHandler{
				game: game,
			}
			err := test.invoke(handler)

			if err == nil || !strings.Contains(err.Error(), "ASCII letter or digit") {
				t.Fatalf("handler error = %v, want flag prefix validation", err)
			}

			if game.calls != 0 {
				t.Fatalf("SaveTask calls = %d, want 0", game.calls)
			}
		})
	}
}
