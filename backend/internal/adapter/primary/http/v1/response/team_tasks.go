package response

import (
	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func PublicHistory(c domain.PublicCell) api.ParticipantTeamTaskHistory {
	return api.ParticipantTeamTaskHistory{
		TeamID:             api.UUID(c.TeamID),
		TaskID:             api.UUID(c.TaskID),
		Round:              c.Round,
		Status:             c.Status,
		Stolen:             c.Stolen,
		Lost:               c.Lost,
		RoundFlagsLost:     nullableInt64(c.RoundFlagsLost),
		RoundFlagsCaptured: nullableInt64(c.RoundFlagsCaptured),
		RoundOpponentFp:    nullableFloat64(c.RoundOpponentFP),
		RoundFpGained:      nullableFloat64(c.RoundFPGained),
		RoundAttackers:     publicRoundAttackers(c.RoundAttackers),
		Score:              c.Score,
		Checks:             c.Checks,
		ChecksPassed:       c.ChecksPassed,
		Timestamp:          c.Timestamp,
		Message:            api.NewNilString(c.Message),
	}
}

func publicRoundAttackers(rows []domain.RoundAttacker) []api.ParticipantRoundAttacker {
	if len(rows) == 0 {
		return nil
	}

	result := make([]api.ParticipantRoundAttacker, len(rows))

	for i, row := range rows {
		result[i] = api.ParticipantRoundAttacker{
			TeamID: api.UUID(row.TeamID),
			Name:   row.Name,
			Flags:  row.Flags,
			Fp:     nullableFloat64(row.FP),
		}
	}

	return result
}

func nullableInt64(value *int64) api.NilInt64 {
	if value == nil {
		return api.NilInt64{
			Null: true,
		}
	}

	return api.NewNilInt64(*value)
}

func nullableFloat64(value *float64) api.NilFloat64 {
	if value == nil {
		return api.NilFloat64{
			Null: true,
		}
	}

	return api.NewNilFloat64(*value)
}

func AdminHistory(c domain.HistoryCell) api.AdminTeamTaskLogEntry {
	result := api.AdminTeamTaskLogEntry{
		ID:             api.UUID(c.ID),
		TeamID:         api.UUID(c.TeamID),
		TaskID:         api.UUID(c.TaskID),
		Round:          c.Round,
		Status:         c.Status,
		Stolen:         c.Stolen,
		Lost:           c.Lost,
		Score:          c.Score,
		Checks:         c.Checks,
		ChecksPassed:   c.ChecksPassed,
		Ts:             float64(c.CreatedAt.UnixMicro()) / 1e6,
		PublicMessage:  api.NewNilString(c.PublicMessage),
		PrivateMessage: api.NewNilString(c.PrivateMessage),
		Command:        api.NewNilString(c.Command),
	}

	if c.RoundDelta.FPKnown {
		result.RoundFpDelta = api.NewOptFloat64(c.RoundDelta.FP)
	}

	if c.RoundDelta.CountsKnown {
		result.RoundFlagsCaptured = api.NewOptInt32(c.RoundDelta.Captured)
		result.RoundFlagsLost = api.NewOptInt32(c.RoundDelta.Lost)
		result.RoundChecks = api.NewOptInt32(c.RoundDelta.Checks)
		result.RoundChecksPassed = api.NewOptInt32(c.RoundDelta.Passed)
	}

	return result
}

func AdminTeamTaskHistory(rows []domain.HistoryCell) *api.GetAdminTeamTaskHistoryOKApplicationJSON {
	result := make(api.GetAdminTeamTaskHistoryOKApplicationJSON, 0, len(rows))

	for _, row := range rows {
		result = append(result, AdminHistory(row))
	}

	return &result
}

func PublicTeamHistory(rows []domain.PublicCell) []api.ParticipantTeamTaskHistory {
	result := make([]api.ParticipantTeamTaskHistory, 0, len(rows))

	for _, row := range rows {
		result = append(result, PublicHistory(row))
	}

	return result
}
