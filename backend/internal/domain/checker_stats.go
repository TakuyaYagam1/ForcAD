package domain

import "uuid"

type CheckerActionCount struct {
	Maximum  int64
	Reported int64
	Failed   int64
	NoResult int64
	TimedOut int64
	// Counts for statuses 101, 102, 103, 104 and 110, in that order.
	Statuses       [5]int64
	FailureMessage string
}

type TaskCheckerStats struct {
	TaskID     uuid.UUID
	Name       string
	Check      CheckerActionCount
	Put        CheckerActionCount
	Get        CheckerActionCount
	Diagnostic string
}
