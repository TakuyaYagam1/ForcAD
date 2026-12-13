package previewworker

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/TakuyaYagam1/skills/internal/adapter/workspace"
	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/google/uuid"
)

const (
	SocketName        = "preview.sock"
	requestMagic      = "PVW1"
	requestHeaderSize = 8
	portfolioIDSize   = 16
)

type Handler struct {
	root    string
	timeout time.Duration
}

func NewHandler(root string, timeout time.Duration) (*Handler, error) {
	if root == "" {
		return nil, errors.New("portfolio root is required")
	}

	if timeout <= 0 {
		return nil, errors.New("preview worker timeout must be positive")
	}

	absoluteRoot, err := filepath.Abs(root)

	if err != nil {
		return nil, fmt.Errorf("resolve portfolio root: %w", err)
	}

	return &Handler{
		root:    absoluteRoot,
		timeout: timeout,
	}, nil
}

func Listen(socketPath string) (net.Listener, error) {
	if socketPath == "" {
		return nil, errors.New("preview worker socket path is required")
	}

	if err := os.MkdirAll(filepath.Dir(socketPath), 0o700); err != nil {
		return nil, fmt.Errorf("create preview socket directory: %w", err)
	}

	if err := removeStaleSocket(socketPath); err != nil {
		return nil, err
	}

	listener, err := net.Listen("unix", socketPath)

	if err != nil {
		return nil, fmt.Errorf("listen on preview socket: %w", err)
	}

	unixListener := listener.(*net.UnixListener)
	unixListener.SetUnlinkOnClose(true)

	if err := os.Chmod(socketPath, 0o600); err != nil {
		_ = listener.Close()
		return nil, fmt.Errorf("restrict preview socket permissions: %w", err)
	}

	return listener, nil
}

func (h *Handler) Serve(ctx context.Context, listener net.Listener) error {
	stopClose := context.AfterFunc(ctx, func() {
		_ = listener.Close()
	})

	defer stopClose()

	for {
		connection, err := listener.Accept()

		if err != nil {
			if ctx.Err() != nil {
				return nil
			}

			return fmt.Errorf("accept preview request: %w", err)
		}

		h.serveConnection(connection)
	}
}

func (h *Handler) serveConnection(connection net.Conn) {
	defer connection.Close()

	if err := connection.SetDeadline(time.Now().Add(h.timeout)); err != nil {
		writeResponse(connection, nil)
		return
	}

	var frame [requestHeaderSize + portfolioIDSize]byte

	if _, err := io.ReadFull(connection, frame[:]); err != nil {
		writeResponse(connection, nil)
		return
	}

	if string(frame[:4]) != requestMagic || binary.BigEndian.Uint32(frame[4:requestHeaderSize]) != portfolioIDSize {
		writeResponse(connection, nil)
		return
	}

	var idBytes uuid.UUID

	copy(idBytes[:], frame[requestHeaderSize:])

	if idBytes == uuid.Nil {
		writeResponse(connection, nil)
		return
	}

	var extra [1]byte

	if count, err := connection.Read(extra[:]); count != 0 || !errors.Is(err, io.EOF) {
		writeResponse(connection, nil)
		return
	}

	preview, err := h.preview(domain.PortfolioID(idBytes))

	if err != nil {
		writeResponse(connection, nil)
		return
	}

	writeResponse(connection, preview)
}

func (h *Handler) preview(id domain.PortfolioID) (json.RawMessage, error) {
	portfolio, err := workspace.OpenPortfolio(filepath.Join(h.root, id.String()))

	if err != nil {
		return nil, fmt.Errorf("open portfolio: %w", err)
	}

	defer portfolio.Close()

	file, err := openSample(portfolio)

	if err != nil {
		return nil, fmt.Errorf("open sample: %w", err)
	}

	defer file.Close()

	// V2: Inspect the opened inode before reading, including on volumes from earlier builds.
	var stat syscall.Stat_t

	if err := syscall.Fstat(int(file.Fd()), &stat); err != nil {
		return nil, fmt.Errorf("inspect sample: %w", err)
	}

	if stat.Mode&syscall.S_IFMT != syscall.S_IFREG || stat.Nlink != 1 || stat.Size > domain.MaxPortfolioSampleBytes {
		return nil, domain.ErrInvalidPortfolioSample
	}

	data, err := io.ReadAll(io.LimitReader(file, domain.MaxPortfolioSampleBytes+1))

	if err != nil {
		return nil, fmt.Errorf("read sample: %w", err)
	}

	if !domain.ValidPortfolioSample(data) {
		return nil, domain.ErrInvalidPortfolioSample
	}

	return json.RawMessage(data), nil
}

func openSample(portfolio *os.File) (*os.File, error) {
	const dirFlags = syscall.O_RDONLY | syscall.O_DIRECTORY | syscall.O_NOFOLLOW | syscall.O_CLOEXEC

	dir, err := syscall.Openat(int(portfolio.Fd()), "workspace", dirFlags, 0)

	if err != nil {
		return nil, err
	}

	defer syscall.Close(dir)

	fd, err := syscall.Openat(dir, "sample.json", syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_NOCTTY|syscall.O_CLOEXEC, 0)

	if err != nil {
		return nil, err
	}

	return os.NewFile(uintptr(fd), "sample.json"), nil
}

func writeResponse(connection net.Conn, body []byte) {
	if len(body) > domain.MaxPortfolioSampleBytes {
		body = nil
	}

	var header [4]byte

	binary.BigEndian.PutUint32(header[:], uint32(len(body)))

	if writeFull(connection, header[:]) != nil || len(body) == 0 {
		return
	}

	_ = writeFull(connection, body)
}

func writeFull(writer io.Writer, data []byte) error {
	for len(data) > 0 {
		written, err := writer.Write(data)

		if written > 0 {
			data = data[written:]
		}

		if err != nil {
			return err
		}

		if written == 0 {
			return io.ErrShortWrite
		}
	}

	return nil
}

func removeStaleSocket(socketPath string) error {
	info, err := os.Lstat(socketPath)

	if errors.Is(err, os.ErrNotExist) {
		return nil
	}

	if err != nil {
		return fmt.Errorf("inspect preview socket: %w", err)
	}

	if info.Mode()&os.ModeSocket == 0 {
		return fmt.Errorf("preview socket path %q is not a socket", socketPath)
	}

	connection, err := net.DialTimeout("unix", socketPath, 100*time.Millisecond)

	if err == nil {
		_ = connection.Close()
		return errors.New("preview worker socket is already active")
	}

	if !errors.Is(err, syscall.ECONNREFUSED) && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("check existing preview socket: %w", err)
	}

	if err := os.Remove(socketPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("remove stale preview socket: %w", err)
	}

	return nil
}
