package bootstrap

import (
	"io"
	"strings"
	"testing"

	"github.com/TakuyaYagam1/ForcAD/internal/adapter/secondary/postgres"
	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestParseCheckerReadinessOptionsRequiresExactSelectors(t *testing.T) {
	options, err := parseCheckerReadinessOptions([]string{"--task", "web", "--npc", "Practice NPC"}, io.Discard)

	if err != nil {
		t.Fatal(err)
	}

	if options.taskName != "web" || options.npcName != "Practice NPC" {
		t.Fatalf("parsed options = %+v", options)
	}

	for _, args := range [][]string{
		{"--task", "web"},
		{"--task", "web", "--npc", "Practice NPC", "extra"},
		{"--task", "web", "--npc", "Practice NPC", "--host", "192.0.2.1"},
		{"--task", "web", "--npc", "Practice NPC", "--command", "anything"},
	} {
		if _, err := parseCheckerReadinessOptions(args, io.Discard); err == nil {
			t.Fatalf("accepted unsafe or incomplete arguments %q", args)
		}
	}
}

func TestRequireCheckerReadinessActions(t *testing.T) {
	task := domain.Task{
		Name:      "web",
		Puts:      2,
		Gets:      1,
		GetPeriod: 10,
	}
	complete := map[string]postgres.CheckerActionEvidence{
		"check": {
			Successful: 1,
			Attempts:   1,
		},
		"put": {
			Successful: 2,
			Attempts:   2,
		},
		"get": {
			Successful: 1,
			Attempts:   1,
		},
	}

	if err := requireCheckerReadinessActions("classic", "Practice NPC", task, complete); err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name       string
		mode       string
		task       domain.Task
		counts     map[string]postgres.CheckerActionEvidence
		wantReason string
	}{
		{
			name:       "missing check",
			mode:       "classic",
			task:       task,
			wantReason: "no completed practice CHECK dispatch",
		},
		{
			name: "failed blitz check",
			mode: "blitz",
			task: task,
			counts: map[string]postgres.CheckerActionEvidence{
				"check": {
					Attempts: 1,
				},
			},
			wantReason: "successful check evidence",
		},
		{
			name:       "missing blitz check dispatch",
			mode:       "blitz",
			task:       task,
			wantReason: "no completed Blitz CHECK/GET dispatch",
		},
		{
			name: "blitz dispatch disabled",
			mode: "blitz",
			task: domain.Task{
				Name:      "web",
				Puts:      2,
				Gets:      1,
				GetPeriod: -1,
			},
			wantReason: "CHECK/GET dispatch is disabled",
		},
		{
			name: "missing put",
			mode: "classic",
			task: task,
			counts: map[string]postgres.CheckerActionEvidence{
				"check": {
					Successful: 1,
					Attempts:   1,
				},
				"put": {
					Successful: 1,
					Attempts:   1,
				},
			},
			wantReason: "successful put",
		},
		{
			name: "missing GET after PUTs",
			mode: "classic",
			task: task,
			counts: map[string]postgres.CheckerActionEvidence{
				"check": {
					Successful: 1,
					Attempts:   1,
				},
				"put": {
					Successful: 2,
					Attempts:   2,
				},
			},
			wantReason: "no successful GET evidence",
		},
		{
			name: "failed GET",
			mode: "blitz",
			task: task,
			counts: map[string]postgres.CheckerActionEvidence{
				"check": {
					Successful: 1,
					Attempts:   1,
				},
				"put": {
					Successful: 2,
					Attempts:   2,
				},
				"get": {
					Attempts: 1,
				},
			},
			wantReason: "inspect checker results for failed GET actions",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			err := requireCheckerReadinessActions(test.mode, "Practice NPC", test.task, test.counts)

			if err == nil || !strings.Contains(err.Error(), test.wantReason) {
				t.Fatalf("error = %v, want %q", err, test.wantReason)
			}
		})
	}
}
