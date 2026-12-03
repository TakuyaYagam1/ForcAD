//go:build !linux

package checker

import (
	"os/exec"
	"path/filepath"
	"runtime"
)

func canExecute(path string) bool {
	if runtime.GOOS == "windows" {
		// The caller checks regular files and searches with the checker's PATHEXT.
		return true
	}

	// Look up this candidate, not another file on the process PATH.
	absolute, err := filepath.Abs(path)

	if err != nil {
		return false
	}

	_, err = exec.LookPath(absolute)
	return err == nil
}
