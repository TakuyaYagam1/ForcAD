package v1

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sync/atomic"
	"time"
)

const requestIDHeader = "X-Request-ID"

type requestIDKey struct{}

var requestIDFallbackCounter atomic.Uint64

func requestIDFromContext(ctx context.Context) string {
	requestID, _ := ctx.Value(requestIDKey{}).(string)
	return requestID
}

func withRequestID(ctx context.Context, requestID string) context.Context {
	return context.WithValue(ctx, requestIDKey{}, requestID)
}

func validRequestID(requestID string) bool {
	if len(requestID) == 0 || len(requestID) > 64 {
		return false
	}

	for _, character := range requestID {
		if (character >= 'a' && character <= 'z') ||
			(character >= 'A' && character <= 'Z') ||
			(character >= '0' && character <= '9') ||
			character == '-' || character == '_' || character == '.' {
			continue
		}

		return false
	}

	return true
}

func newRequestID() string {
	var id [16]byte

	if _, err := rand.Read(id[:]); err == nil {
		return hex.EncodeToString(id[:])
	}

	return fmt.Sprintf("%016x%016x", uint64(time.Now().UnixNano()), requestIDFallbackCounter.Add(1))
}
