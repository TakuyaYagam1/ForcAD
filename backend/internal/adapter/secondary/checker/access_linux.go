//go:build linux

package checker

import "golang.org/x/sys/unix"

func canExecute(path string) bool {
	return unix.Faccessat(unix.AT_FDCWD, path, unix.X_OK, unix.AT_EACCESS) == nil
}
