package domain

import "uuid"

// LiveScoreboardData is the minimal projection needed to construct a live frame.
type LiveScoreboardData struct {
	GameRunning  bool
	ResetPending bool
	Round        int32
	Generation   int64
	TeamTasks    []LiveScoreboardCell
}

type LiveScoreboardFrame struct {
	Generation int64                `json:"generation"`
	Round      int32                `json:"round"`
	Revision   int64                `json:"revision"`
	TeamTasks  []LiveScoreboardCell `json:"team_tasks"`
}

type LiveScoreboardCell struct {
	TeamID       uuid.UUID `json:"team_id"`
	TaskID       uuid.UUID `json:"task_id"`
	Score        float64   `json:"score"`
	Checks       int32     `json:"checks"`
	ChecksPassed int32     `json:"checks_passed"`
	Stolen       int32     `json:"stolen"`
	Lost         int32     `json:"lost"`
	Status       int32     `json:"status"`
}
