package previewworker

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"time"

	"github.com/TakuyaYagam1/skills/internal/domain"
	"github.com/google/uuid"
)

const (
	requestMagic      = "PVW1"
	requestHeaderSize = 8
	portfolioIDSize   = 16
)

type Client struct {
	socketPath string
	timeout    time.Duration
}

func NewClient(socketPath string, timeout time.Duration) (*Client, error) {
	if socketPath == "" {
		return nil, errors.New("preview worker socket path is required")
	}

	if timeout <= 0 {
		return nil, errors.New("preview worker timeout must be positive")
	}

	return &Client{
		socketPath: socketPath,
		timeout:    timeout,
	}, nil
}

func (c *Client) Preview(ctx context.Context, id domain.PortfolioID) (json.RawMessage, error) {
	if uuid.UUID(id) == uuid.Nil {
		return nil, fmt.Errorf("%w: portfolio ID is nil", domain.ErrPreviewUnavailable)
	}

	requestCtx, cancel := context.WithTimeout(ctx, c.timeout)

	defer cancel()

	connection, err := (&net.Dialer{
		Timeout: c.timeout,
	}).DialContext(requestCtx, "unix", c.socketPath)

	if err != nil {
		return nil, previewError(requestCtx, err)
	}

	defer connection.Close()

	unixConnection, ok := connection.(*net.UnixConn)

	if !ok {
		return nil, fmt.Errorf("%w: socket is not Unix-domain", domain.ErrPreviewUnavailable)
	}

	if deadline, ok := requestCtx.Deadline(); ok {
		if err := unixConnection.SetDeadline(deadline); err != nil {
			return nil, previewError(requestCtx, err)
		}
	}

	stopClose := context.AfterFunc(requestCtx, func() {
		_ = unixConnection.Close()
	})

	defer stopClose()

	var request [requestHeaderSize + portfolioIDSize]byte

	copy(request[:4], requestMagic)
	binary.BigEndian.PutUint32(request[4:requestHeaderSize], portfolioIDSize)
	idBytes := uuid.UUID(id)
	copy(request[requestHeaderSize:], idBytes[:])

	if err := writeFull(unixConnection, request[:]); err != nil {
		return nil, previewError(requestCtx, err)
	}

	if err := unixConnection.CloseWrite(); err != nil {
		return nil, previewError(requestCtx, err)
	}

	var responseHeader [4]byte

	if _, err := io.ReadFull(unixConnection, responseHeader[:]); err != nil {
		return nil, previewError(requestCtx, err)
	}

	responseLength := binary.BigEndian.Uint32(responseHeader[:])

	if responseLength == 0 || responseLength > domain.MaxPortfolioSampleBytes {
		return nil, fmt.Errorf("%w: invalid response length %d", domain.ErrPreviewUnavailable, responseLength)
	}

	response := make([]byte, int(responseLength))

	if _, err := io.ReadFull(unixConnection, response); err != nil {
		return nil, previewError(requestCtx, err)
	}

	var extra [1]byte

	if count, err := unixConnection.Read(extra[:]); count != 0 || !errors.Is(err, io.EOF) {
		if requestCtx.Err() != nil {
			return nil, previewError(requestCtx, err)
		}

		return nil, fmt.Errorf("%w: response contains trailing data", domain.ErrPreviewUnavailable)
	}

	if !domain.ValidPortfolioSample(response) {
		return nil, fmt.Errorf("%w: response is not a JSON object", domain.ErrPreviewUnavailable)
	}

	return json.RawMessage(response), nil
}

func previewError(ctx context.Context, err error) error {
	if contextErr := ctx.Err(); contextErr != nil {
		return fmt.Errorf("%w: %w", domain.ErrPreviewUnavailable, contextErr)
	}

	return fmt.Errorf("%w: %v", domain.ErrPreviewUnavailable, err)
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
