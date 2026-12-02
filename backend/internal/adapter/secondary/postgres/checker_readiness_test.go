package postgres

import (
	"testing"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestReadinessNPCRequiresAnActiveUniqueNPC(t *testing.T) {
	npc := domain.Team{
		Name:   "Practice",
		Kind:   domain.TeamKindNPC,
		Active: true,
	}

	selected, err := readinessNPC([]domain.Team{npc}, "Practice")

	if err != nil || selected.ID != npc.ID {
		t.Fatalf("readinessNPC() = %+v, %v", selected, err)
	}

	for _, teams := range [][]domain.Team{
		{{
			Name:   "Practice",
			Kind:   domain.TeamKindPlayer,
			Active: true,
		}},
		{npc, npc},
	} {
		if _, err := readinessNPC(teams, "Practice"); err == nil {
			t.Fatalf("accepted non-NPC or ambiguous active team list: %+v", teams)
		}
	}
}

func TestReadinessTaskRequiresAnUnambiguousActiveTask(t *testing.T) {
	task := domain.Task{
		Name:   "web",
		Active: true,
	}

	selected, err := readinessTask([]domain.Task{task}, "web")

	if err != nil || selected.ID != task.ID {
		t.Fatalf("readinessTask() = %+v, %v", selected, err)
	}

	for _, tasks := range [][]domain.Task{
		{{
			Name:   "other",
			Active: true,
		}},
		{task, task},
	} {
		if _, err := readinessTask(tasks, "web"); err == nil {
			t.Fatalf("accepted missing or ambiguous active task list: %+v", tasks)
		}
	}
}
