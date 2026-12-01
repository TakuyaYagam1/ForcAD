package domain

import (
	"testing"
	"time"
)

func TestGameConfigSettingsVersionIncludesOnlyEditableSettings(t *testing.T) {
	config := GameConfig{
		FlagLifetime:     3,
		GameHardness:     10,
		Inflation:        true,
		VolgaAttacksMode: false,
		RoundTime:        60,
		ExtraChecks:      2,
		Rounds:           new(int32(300)),
		Mode:             "classic",
		Timezone:         "UTC",
		StartTime:        time.Date(2026, time.November, 17, 12, 0, 0, 0, time.UTC),
	}
	version := config.SettingsVersion()

	if version == "" {
		t.Fatal("SettingsVersion() returned an empty version")
	}

	runtimeChange := config
	runtimeChange.ID++
	runtimeChange.RealRound++
	runtimeChange.GameRunning = true

	if got := runtimeChange.SettingsVersion(); got != version {
		t.Fatalf("runtime-only settings version = %q, want %q", got, version)
	}

	sameInstant := config
	sameInstant.StartTime = config.StartTime.In(time.FixedZone("other", -5*60*60))

	if got := sameInstant.SettingsVersion(); got != version {
		t.Fatalf("equivalent start time version = %q, want %q", got, version)
	}

	for _, test := range []struct {
		name   string
		mutate func(*GameConfig)
	}{
		{
			name: "round limit",
			mutate: func(config *GameConfig) {
				config.Rounds = new(int32(360))
			},
		},
		{
			name: "flag lifetime",
			mutate: func(config *GameConfig) {
				config.FlagLifetime++
			},
		},
		{
			name: "game hardness",
			mutate: func(config *GameConfig) {
				config.GameHardness++
			},
		},
		{
			name: "inflation",
			mutate: func(config *GameConfig) {
				config.Inflation = !config.Inflation
			},
		},
		{
			name: "volga attacks mode",
			mutate: func(config *GameConfig) {
				config.VolgaAttacksMode = !config.VolgaAttacksMode
			},
		},
		{
			name: "round duration",
			mutate: func(config *GameConfig) {
				config.RoundTime++
			},
		},
		{
			name: "extra checks",
			mutate: func(config *GameConfig) {
				config.ExtraChecks++
			},
		},
		{
			name: "mode",
			mutate: func(config *GameConfig) {
				config.Mode = "blitz"
			},
		},
		{
			name: "timezone",
			mutate: func(config *GameConfig) {
				config.Timezone = "Europe/Moscow"
			},
		},
		{
			name: "start time",
			mutate: func(config *GameConfig) {
				config.StartTime = config.StartTime.Add(time.Minute)
			},
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			changed := config
			test.mutate(&changed)

			if got := changed.SettingsVersion(); got == version {
				t.Fatalf("changed settings version = %q, want a different version", got)
			}
		})
	}
}
