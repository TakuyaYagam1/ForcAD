package domain

import "errors"

var (
	ErrNotFound              = errors.New("not found")
	ErrStaleVersion          = errors.New("stale edit version")
	ErrConflict              = errors.New("data conflicts with existing state")
	ErrEventCursorInvalid    = errors.New("event cursor is invalid")
	ErrRoundRollbackConflict = errors.New("round rollback is not available for the current game state")
)

type ValidationError struct {
	Message string
}

func (e *ValidationError) Error() string {
	return e.Message
}

type StateError struct {
	Message string
}

func (e *StateError) Error() string {
	return e.Message
}
