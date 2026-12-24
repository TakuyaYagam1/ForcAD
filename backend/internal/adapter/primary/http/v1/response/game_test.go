package response

import (
	"testing"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestRuntimeStatusExposesPublicBoardFreezeState(t *testing.T) {
	status := RuntimeStatus(domain.RuntimeStatus{
		PublicBoardFrozen:         true,
		PublicBoardManualUnfreeze: true,
	})

	if !status.PublicBoardFrozen || !status.PublicBoardManualUnfreeze {
		t.Fatalf("freeze state = (%t, %t), want both true", status.PublicBoardFrozen, status.PublicBoardManualUnfreeze)
	}
}
