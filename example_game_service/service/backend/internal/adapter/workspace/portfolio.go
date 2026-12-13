package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"golang.org/x/sys/unix"
)

func OpenPortfolio(path string) (*os.File, error) {
	return lockDirectory(path, unix.LOCK_SH)
}

func Install(ctx context.Context, portfolioDir, stage string) error {
	dir, err := lockDirectory(portfolioDir, unix.LOCK_EX)

	if err != nil {
		return err
	}

	defer dir.Close()

	if err := ctx.Err(); err != nil {
		return err
	}

	fd := int(dir.Fd())
	name := filepath.Base(stage)

	var current unix.Stat_t

	err = unix.Fstatat(fd, "workspace", &current, unix.AT_SYMLINK_NOFOLLOW)

	switch {
	case errors.Is(err, unix.ENOENT):
		err = unix.Renameat(fd, name, fd, "workspace")
	case err != nil:
		return fmt.Errorf("inspect workspace: %w", err)
	case current.Mode&unix.S_IFMT != unix.S_IFDIR:
		return errors.New("existing workspace is not a directory")
	default:
		err = unix.Renameat2(fd, name, fd, "workspace", unix.RENAME_EXCHANGE)
	}

	if err != nil {
		return fmt.Errorf("install staged workspace: %w", err)
	}

	return nil
}

func lockDirectory(path string, mode int) (*os.File, error) {
	dir, err := os.OpenFile(path, os.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)

	if err != nil {
		return nil, err
	}

	for {
		err = unix.Flock(int(dir.Fd()), mode)

		if err != unix.EINTR {
			break
		}
	}

	if err != nil {
		dir.Close()
		return nil, fmt.Errorf("lock portfolio directory: %w", err)
	}

	return dir, nil
}
