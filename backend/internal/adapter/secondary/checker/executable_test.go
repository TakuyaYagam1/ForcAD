package checker

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCheckExecutableResolvesConfiguredSearchPath(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "practice-checker")

	if err := os.WriteFile(path, []byte("not executed"), 0o755); err != nil {
		t.Fatal(err)
	}

	resolved, err := CheckExecutable("practice-checker", directory)

	if err != nil {
		t.Fatal(err)
	}

	if resolved != path {
		t.Fatalf("resolved executable = %q, want %q", resolved, path)
	}
}

func TestCheckExecutableRejectsMissingAndNonExecutableFiles(t *testing.T) {
	directory := t.TempDir()
	nonExecutable := filepath.Join(directory, "not-executable")

	if err := os.WriteFile(nonExecutable, []byte("not executed"), 0o644); err != nil {
		t.Fatal(err)
	}

	for _, path := range []string{filepath.Join(directory, "missing"), nonExecutable} {
		if _, err := CheckExecutable(path, ""); err == nil || !strings.Contains(err.Error(), "checker") {
			t.Fatalf("CheckExecutable(%q) error = %v, want checker path error", path, err)
		}
	}
}
