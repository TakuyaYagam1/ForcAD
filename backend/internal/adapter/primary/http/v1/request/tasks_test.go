package request

import (
	"errors"
	"math"
	"strings"
	"testing"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestTaskRejectsScoreOutsideDomainRange(t *testing.T) {
	for _, score := range []int{-1, math.MaxInt32 + 1} {
		_, err := Task(&api.AdminTaskWrite{
			DefaultScore: score,
		}, uuid.Nil())

		var validation *domain.ValidationError

		if !errors.As(err, &validation) || validation.Message != "Invalid default score" {
			t.Fatalf("score %v: expected validation error, got %v", score, err)
		}
	}
}

func TestTaskValidatesFlagPrefixForCreateAndUpdate(t *testing.T) {
	tests := []struct {
		name  string
		input taskFields
	}{
		{
			name: "create",
			input: &api.AdminTaskWrite{
				Name: "_service",
			},
		},
		{
			name: "update",
			input: &api.AdminTaskUpdate{
				Name: "éclair",
			},
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			_, err := Task(test.input, uuid.Nil())

			var validation *domain.ValidationError

			if !errors.As(err, &validation) || !strings.Contains(validation.Message, "ASCII letter or digit") {
				t.Fatalf("Task() error = %v, want flag prefix validation", err)
			}
		})
	}
}

func TestTaskPreservesLowercaseAndDigitFlagPrefixes(t *testing.T) {
	for _, name := range []string{"alpha-service", "7zip"} {
		task, err := Task(&api.AdminTaskWrite{
			Name: name,
		}, uuid.Nil())

		if err != nil || task.Name != name {
			t.Fatalf("Task(%q) = %+v, %v", name, task, err)
		}
	}
}

func TestTaskDefaultsAndExplicitInactive(t *testing.T) {
	id := uuid.MustParse("01912345-6789-7000-8000-000000000001")
	req := &api.AdminTaskWrite{
		Name:         "service",
		DefaultScore: math.MaxInt32,
	}
	task, err := Task(req, id)

	if err != nil {
		t.Fatal(err)
	}

	if task.ID != id || !task.Active || task.EnvPath != "" || task.DefaultScore != math.MaxInt32 {
		t.Fatalf("unexpected task defaults: %+v", task)
	}

	req.Active = api.NewOptBool(false)
	task, err = Task(req, id)

	if err != nil || task.Active {
		t.Fatalf("explicit active=false was lost: %+v, %v", task, err)
	}
}
