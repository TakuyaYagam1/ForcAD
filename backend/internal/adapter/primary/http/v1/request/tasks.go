package request

import (
	"fmt"
	"math"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

// Both generated task request types expose the same editable fields.
type taskFields interface {
	GetName() string
	GetChecker() string
	GetGets() int32
	GetPuts() int32
	GetPlaces() int32
	GetCheckerTimeout() int32
	GetCheckerType() string
	GetEnvPath() api.OptString
	GetDefaultScore() int
	GetGetPeriod() int32
	GetActive() api.OptBool
}

func Task(t taskFields, id uuid.UUID) (domain.Task, error) {
	const location = "httpv1.request.Task"

	score := t.GetDefaultScore()

	if score < 0 || score > math.MaxInt32 {
		return domain.Task{}, fmt.Errorf("%s - invalid default score: %w", location, &domain.ValidationError{
			Message: "Invalid default score",
		})
	}

	if _, err := domain.FlagPrefix(t.GetName()); err != nil {
		return domain.Task{}, fmt.Errorf("%s - invalid task name: %w", location, &domain.ValidationError{
			Message: err.Error(),
		})
	}

	defaultScore := int32(score)
	return domain.Task{
		ID:             id,
		Name:           t.GetName(),
		Checker:        t.GetChecker(),
		Gets:           t.GetGets(),
		Puts:           t.GetPuts(),
		Places:         t.GetPlaces(),
		CheckerTimeout: t.GetCheckerTimeout(),
		CheckerType:    t.GetCheckerType(),
		EnvPath:        t.GetEnvPath().Or(""),
		DefaultScore:   defaultScore,
		GetPeriod:      t.GetGetPeriod(),
		Active:         t.GetActive().Or(true),
	}, nil
}
