package domain

import (
	"testing"
	"time"
)

func TestAutoPublicBoardFreezeThreshold(t *testing.T) {
	rounds := int32(10)
	life := Lifecycle{
		Config: GameConfig{
			GameRunning:                  true,
			Rounds:                       &rounds,
			PublicScoreboardFreezeRounds: 3,
			RealRound:                    8,
		},
		Session: Session{
			FinalStart: new(time.Time),
		},
	}

	if !life.AutoPublicBoardFreeze() {
		t.Fatal("round 8 should enter the three-round freeze window")
	}

	life.Config.RealRound = 7

	if life.AutoPublicBoardFreeze() {
		t.Fatal("round 7 should remain live")
	}

	life.Config.RealRound = 8
	life.Session.PublicBoardManualUnfreeze = true

	if !life.AutoPublicBoardFreeze() {
		t.Fatal("manual unfreeze should not suppress automatic freeze at the threshold")
	}

	life.Session.PublicBoardManualUnfreeze = false
	life.Session.FinalStart = nil
	life.Session.PracticeStart = new(time.Time)

	if life.AutoPublicBoardFreeze() {
		t.Fatal("practice rounds must not auto-freeze the public scoreboard")
	}
}
