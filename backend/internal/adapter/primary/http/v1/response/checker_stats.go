package response

import (
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/primary/http/api"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func CheckerStats(teamID uuid.UUID, round int32, rows []domain.TaskCheckerStats) *api.AdminCheckerStats {
	tasks := make([]api.AdminTaskCheckerStats, len(rows))

	for i, row := range rows {
		tasks[i] = api.AdminTaskCheckerStats{
			TaskID: api.UUID(row.TaskID),
			Name:   row.Name,
			Check:  checkerActionCount(row.Check),
			Put:    checkerActionCount(row.Put),
			Get:    checkerActionCount(row.Get),
		}

		if row.Diagnostic != "" {
			tasks[i].Diagnostic = api.NewOptString(row.Diagnostic)
		}
	}

	return &api.AdminCheckerStats{
		TeamID: api.UUID(teamID),
		Round:  round,
		Tasks:  tasks,
	}
}

func checkerActionCount(count domain.CheckerActionCount) api.AdminCheckerActionCount {
	var statuses []api.AdminCheckerStatusCount

	for i, code := range [...]int32{101, 102, 103, 104, 110} {
		if count.Statuses[i] > 0 {
			statuses = append(statuses, api.AdminCheckerStatusCount{
				Status: code,
				Count:  count.Statuses[i],
			})
		}
	}

	result := api.AdminCheckerActionCount{
		Maximum:  count.Maximum,
		Reported: count.Reported,
		Failed:   count.Failed,
		NoResult: count.NoResult,
		TimedOut: api.NewOptInt64(count.TimedOut),
		Statuses: statuses,
	}

	if count.FailureMessage != "" {
		result.FailureMessage = api.NewOptString(count.FailureMessage)
	}

	return result
}
