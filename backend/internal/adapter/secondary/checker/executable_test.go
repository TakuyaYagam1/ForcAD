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

	for _, path := range []string{directory, filepath.Join(directory, "missing"), nonExecutable} {
		if _, err := CheckExecutable(path, ""); err == nil || !strings.Contains(err.Error(), "checker") {
			t.Fatalf("CheckExecutable(%q) error = %v, want checker path error", path, err)
		}
	}
}

func TestCheckExecutableSkipsFilesTheWorkerCannotExecute(t *testing.T) {
	if os.Geteuid() <= 0 {
		t.Skip("requires an unprivileged Unix user")
	}

	first, second := t.TempDir(), t.TempDir()

	const name = "practice-checker"

	denied := filepath.Join(first, name)
	allowed := filepath.Join(second, name)

	if err := os.WriteFile(denied, nil, 0o600); err != nil {
		t.Fatal(err)
	}

	// Execute permission for others does not grant it to the file's owner.
	if err := os.Chmod(denied, 0o641); err != nil {
		t.Fatal(err)
	}

	if err := os.WriteFile(allowed, nil, 0o700); err != nil {
		t.Fatal(err)
	}

	if _, err := CheckExecutable(denied, ""); err == nil {
		t.Error("readiness accepted a checker the worker cannot execute")
	}

	resolved, err := CheckExecutable(name, first+string(os.PathListSeparator)+second)

	if err != nil || resolved != allowed {
		t.Fatalf("PATH search returned %q, %v; want %q", resolved, err, allowed)
	}
}
