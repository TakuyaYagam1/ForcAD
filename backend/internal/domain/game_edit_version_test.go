package domain

import (
	"testing"
	"uuid"
)

func TestTeamEditVersion(t *testing.T) {
	team := Team{
		ID:          uuid.MustParse("01912345-6789-7000-8000-000000000001"),
		Name:        "team",
		IP:          "192.0.2.1",
		Token:       "0000000000000001",
		Kind:        TeamKindPlayer,
		Highlighted: true,
		Active:      true,
		LogoPath:    "https://example.test/logo.svg",
	}
	version := team.EditVersion()

	if version == "" {
		t.Fatal("EditVersion() returned an empty version")
	}

	nullKind := team
	nullKind.Kind = ""

	if got := nullKind.EditVersion(); got != version {
		t.Fatalf("default-kind version = %q, want %q", got, version)
	}

	for _, test := range []struct {
		name   string
		change func(*Team)
	}{
		{
			name: "id",
			change: func(team *Team) {
				team.ID[0]++
			},
		},
		{
			name: "name",
			change: func(team *Team) {
				team.Name += " changed"
			},
		},
		{
			name: "ip",
			change: func(team *Team) {
				team.IP = "192.0.2.2"
			},
		},
		{
			name: "token",
			change: func(team *Team) {
				team.Token = "0000000000000002"
			},
		},
		{
			name: "kind",
			change: func(team *Team) {
				team.Kind = TeamKindNPC
			},
		},
		{
			name: "highlighted",
			change: func(team *Team) {
				team.Highlighted = false
			},
		},
		{
			name: "active",
			change: func(team *Team) {
				team.Active = false
			},
		},
		{
			name: "logo path",
			change: func(team *Team) {
				team.LogoPath = "https://example.test/other.svg"
			},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			changed := team
			test.change(&changed)

			if got := changed.EditVersion(); got == version {
				t.Fatalf("changed version = %q, want a different version", got)
			}
		})
	}
}

func TestTaskEditVersion(t *testing.T) {
	task := Task{
		ID:             uuid.MustParse("01912345-6789-7000-8000-000000000001"),
		Name:           "task",
		Checker:        "checker.py",
		EnvPath:        "checker.env",
		Gets:           1,
		Puts:           2,
		Places:         3,
		CheckerTimeout: 10,
		CheckerType:    "hackerdom",
		GetPeriod:      60,
		DefaultScore:   2500,
		Active:         true,
	}
	version := task.EditVersion()

	if version == "" {
		t.Fatal("EditVersion() returned an empty version")
	}

	for _, test := range []struct {
		name   string
		change func(*Task)
	}{
		{
			name: "id",
			change: func(task *Task) {
				task.ID[0]++
			},
		},
		{
			name: "name",
			change: func(task *Task) {
				task.Name += " changed"
			},
		},
		{
			name: "checker",
			change: func(task *Task) {
				task.Checker += ".changed"
			},
		},
		{
			name: "env path",
			change: func(task *Task) {
				task.EnvPath += ".changed"
			},
		},
		{
			name: "gets",
			change: func(task *Task) {
				task.Gets++
			},
		},
		{
			name: "puts",
			change: func(task *Task) {
				task.Puts++
			},
		},
		{
			name: "places",
			change: func(task *Task) {
				task.Places++
			},
		},
		{
			name: "checker timeout",
			change: func(task *Task) {
				task.CheckerTimeout++
			},
		},
		{
			name: "checker type",
			change: func(task *Task) {
				task.CheckerType += "-changed"
			},
		},
		{
			name: "get period",
			change: func(task *Task) {
				task.GetPeriod++
			},
		},
		{
			name: "default score",
			change: func(task *Task) {
				task.DefaultScore++
			},
		},
		{
			name: "active",
			change: func(task *Task) {
				task.Active = false
			},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			changed := task
			test.change(&changed)

			if got := changed.EditVersion(); got == version {
				t.Fatalf("changed version = %q, want a different version", got)
			}
		})
	}
}
