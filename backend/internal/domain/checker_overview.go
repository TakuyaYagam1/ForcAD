package domain

import "uuid"

type CheckerOverviewState string

const (
	CheckerOverviewDown        CheckerOverviewState = "down"
	CheckerOverviewUp          CheckerOverviewState = "up"
	CheckerOverviewProblem     CheckerOverviewState = "problem"
	CheckerOverviewTimedOut    CheckerOverviewState = "timed_out"
	CheckerOverviewPending     CheckerOverviewState = "pending"
	CheckerOverviewNoResult    CheckerOverviewState = "no_result"
	CheckerOverviewNoTelemetry CheckerOverviewState = "no_telemetry"
)

type CheckerOverview struct {
	ServiceID        uuid.UUID                         `json:"service_id"`
	CurrentRound     int32                             `json:"current_round"`
	Rounds           []int32                           `json:"rounds"`
	Teams            []CheckerOverviewTeam             `json:"teams"`
	Cells            []CheckerOverviewCell             `json:"cells"`
	RoundPutCoverage []CheckerOverviewRoundPutCoverage `json:"round_put_coverage"`
}

type CheckerOverviewTeam struct {
	TeamID uuid.UUID `json:"team_id"`
	Name   string    `json:"name"`
}

type CheckerOverviewCell struct {
	TeamID        uuid.UUID            `json:"team_id"`
	Round         int32                `json:"round"`
	State         CheckerOverviewState `json:"state"`
	SuccessfulPut bool                 `json:"successful_put"`
}

type CheckerOverviewRoundPutCoverage struct {
	Round           int32 `json:"round"`
	HasTelemetry    bool  `json:"has_telemetry"`
	SuccessfulTeams int32 `json:"successful_teams"`
	TotalTeams      int32 `json:"total_teams"`
}
