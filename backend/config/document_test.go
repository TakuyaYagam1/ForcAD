package config

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const example = `game:
  round_time: 60
  flag_lifetime: 5
  rounds: 300
  start_time: 2027-01-01 12:00:00
  timezone: Europe/Moscow
teams:
  - ip: 192.0.2.1
    name: Example
tasks:
  - name: example
    checker: example/checker.py
`

func TestDocumentDefaultsAndTimezone(t *testing.T) {
	d, err := DecodeDocument(strings.NewReader(example))

	if err != nil {
		t.Fatal(err)
	}

	start, err := d.Game.StartAt()

	if err != nil {
		t.Fatal(err)
	}

	if start.UTC() != time.Date(2027, 1, 1, 9, 0, 0, 0, time.UTC) {
		t.Fatalf("incorrect timezone: %v", start)
	}

	if *d.Tasks[0].Puts != 1 || *d.Tasks[0].Gets != 1 || d.Tasks[0].Checker != "/checkers/example/checker.py" || *d.Tasks[0].GetPeriod != 60 {
		t.Fatal("incorrect task defaults")
	}

	if d.Game.DefaultScore != 2500 || d.Game.GameHardness != 10 || d.Game.Inflation {
		t.Fatalf("incorrect fresh-game scoring defaults: %+v", d.Game)
	}

	if d.Game.ExtraChecks != 0 {
		t.Fatal("extra checks must remain opt-in")
	}
}

func TestDocumentScoreboardFreezeRounds(t *testing.T) {
	document, err := DecodeDocument(strings.NewReader(example))

	if err != nil {
		t.Fatal(err)
	}

	if document.Game.PublicScoreboardFreezeRounds != 0 {
		t.Fatalf("default freeze rounds = %d, want 0", document.Game.PublicScoreboardFreezeRounds)
	}

	configured := strings.Replace(example, "  rounds: 300\n", "  rounds: 300\n  public_scoreboard_freeze_rounds: 5\n", 1)
	document, err = DecodeDocument(strings.NewReader(configured))

	if err != nil {
		t.Fatal(err)
	}

	if document.Game.PublicScoreboardFreezeRounds != 5 {
		t.Fatalf("configured freeze rounds = %d, want 5", document.Game.PublicScoreboardFreezeRounds)
	}

	for _, value := range []string{"-1", "1.5", "true", "'5'", "300"} {
		source := strings.Replace(example, "  rounds: 300\n", "  rounds: 300\n  public_scoreboard_freeze_rounds: "+value+"\n", 1)

		if _, err := DecodeDocument(strings.NewReader(source)); err == nil {
			t.Fatalf("accepted invalid freeze rounds %s", value)
		}
	}
}

func TestDocumentCanEnableInflationExplicitly(t *testing.T) {
	configured := strings.Replace(example, "  timezone: Europe/Moscow\n", "  timezone: Europe/Moscow\n  inflation: true\n", 1)
	document, err := DecodeDocument(strings.NewReader(configured))

	if err != nil {
		t.Fatal(err)
	}

	if !document.Game.Inflation {
		t.Fatal("explicit inflation setting was not preserved")
	}
}

func TestDocumentTeamKindDefaultsAndValidation(t *testing.T) {
	document, err := DecodeDocument(strings.NewReader(example))

	if err != nil {
		t.Fatal(err)
	}

	if document.Teams[0].Kind != TeamKindPlayer {
		t.Fatalf("default team kind = %q, want %q", document.Teams[0].Kind, TeamKindPlayer)
	}

	npcOnly := strings.Replace(example, "name: Example", "name: Example\n    kind: npc", 1)
	npc := strings.Replace(npcOnly, "tasks:", "  - ip: 192.0.2.2\n    name: Second\ntasks:", 1)
	document, err = DecodeDocument(strings.NewReader(npc))

	if err != nil {
		t.Fatal(err)
	}

	if document.Teams[0].Kind != TeamKindNPC {
		t.Fatalf("explicit team kind = %q, want %q", document.Teams[0].Kind, TeamKindNPC)
	}

	twoNPCs := strings.Replace(npc, "name: Second", "name: Second\n    kind: npc", 1)

	if _, err := DecodeDocument(strings.NewReader(twoNPCs)); err == nil {
		t.Fatal("accepted more than one NPC team")
	}

	if _, err := DecodeDocument(strings.NewReader(npcOnly)); err == nil {
		t.Fatal("accepted a game with no player team")
	}

	invalid := strings.Replace(example, "name: Example", "name: Example\n    kind: observer", 1)

	if _, err := DecodeDocument(strings.NewReader(invalid)); err == nil {
		t.Fatal("accepted an invalid team kind")
	}
}

func TestDocumentExtraChecks(t *testing.T) {
	for _, value := range []string{"0", "2", "8"} {
		source := strings.Replace(example, "round_time: 60", "round_time: 60\n  extra_checks: "+value, 1)

		if _, err := DecodeDocument(strings.NewReader(source)); err != nil {
			t.Fatalf("rejected extra_checks %s: %v", value, err)
		}
	}

	for _, fields := range []string{
		"extra_checks: -1", "extra_checks: 9", "extra_checks: true",
		"extra_checks: 1.5", "extra_checks: '2'",
		"extra_checks: 2\n  mode: blitz",
	} {
		source := strings.Replace(example, "round_time: 60", "round_time: 60\n  "+fields, 1)

		if _, err := DecodeDocument(strings.NewReader(source)); err == nil {
			t.Fatalf("accepted invalid settings: %s", fields)
		}
	}

	source := strings.Replace(example, "round_time: 60", "round_time: 13\n  extra_checks: 2", 1)

	if _, err := DecodeDocument(strings.NewReader(source)); err == nil {
		t.Fatal("accepted a round without time for a complete CHECK")
	}
}

func TestLoadDocumentAddsContextAndPreservesFilesystemCause(t *testing.T) {
	filename := filepath.Join(t.TempDir(), "missing.yml")
	_, err := LoadDocument(filename)

	if !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("LoadDocument error = %v, want os.ErrNotExist", err)
	}

	if !strings.Contains(err.Error(), "config.LoadDocument - open configuration file") {
		t.Fatalf("LoadDocument error has no function context: %v", err)
	}
}

func TestDecodeDocumentRedactsMalformedConfiguration(t *testing.T) {
	const secret = "runtime-secret-value"

	input := "admin:\n  password: \"" + secret + "\n"
	_, err := DecodeDocument(strings.NewReader(input))

	if err == nil {
		t.Fatal("accepted malformed configuration")
	}

	if strings.Contains(err.Error(), secret) {
		t.Fatalf("configuration parse error exposed a secret: %v", err)
	}

	if !strings.Contains(err.Error(), "config.DecodeDocument - invalid YAML configuration") {
		t.Fatalf("configuration parse error has no function context: %v", err)
	}
}

func TestDocumentRejectsSilentCoercionAndMissingChecker(t *testing.T) {
	for _, replacement := range []string{"rounds: 1.5", "rounds: true", "rounds: '300'", "rounds: 0", "rounds: -1"} {
		if _, err := DecodeDocument(strings.NewReader(strings.Replace(example, "rounds: 300", replacement, 1))); err == nil {
			t.Fatalf("accepted %s", replacement)
		}
	}

	if _, err := DecodeDocument(strings.NewReader(strings.Replace(example, "checker: example/checker.py", "checker: ''", 1))); err == nil {
		t.Fatal("accepted empty checker path")
	}

	if _, err := DecodeDocument(strings.NewReader(example + "---\nextra: document\n")); err == nil {
		t.Fatal("accepted second document")
	}
}

func TestDocumentValidatesTaskFlagPrefixOnly(t *testing.T) {
	tests := []struct {
		name     string
		taskName string
		valid    bool
	}{
		{
			name:     "lowercase service",
			taskName: "alpha-service",
			valid:    true,
		},
		{
			name:     "digit prefix",
			taskName: "7zip",
			valid:    true,
		},
		{
			name:     "prefix only",
			taskName: "a service / 東京",
			valid:    true,
		},
		{
			name:     "unicode uppercase to ASCII",
			taskName: "ſervice",
			valid:    true,
		},
		{
			name:     "punctuation prefix",
			taskName: "_service",
		},
		{
			name:     "non-ASCII prefix",
			taskName: "éclair",
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			source := strings.Replace(example, "name: example", "name: "+test.taskName, 1)
			_, err := DecodeDocument(strings.NewReader(source))

			if test.valid && err != nil {
				t.Fatalf("rejected valid service name %q: %v", test.taskName, err)
			}

			if !test.valid && (err == nil || !strings.Contains(err.Error(), "ASCII letter or digit")) {
				t.Fatalf("invalid service name %q error = %v, want flag prefix validation", test.taskName, err)
			}
		})
	}
}

func TestDocumentTeamTokenTypes(t *testing.T) {
	for _, value := range []string{"null", "'0000000000000001'"} {
		input := strings.Replace(example, "name: Example", "name: Example\n    token: "+value, 1)
		d, err := DecodeDocument(strings.NewReader(input))

		if err != nil {
			t.Fatalf("rejected token %s: %v", value, err)
		}

		if value == "null" && d.Teams[0].Token != "" {
			t.Fatal("null token must be generated during initialization")
		}
	}

	for _, value := range []string{"1234567890123456", "true", "''", "'INVALID'"} {
		input := strings.Replace(example, "name: Example", "name: Example\n    token: "+value, 1)

		if _, err := DecodeDocument(strings.NewReader(input)); err == nil {
			t.Fatalf("accepted token %s", value)
		}
	}
}
