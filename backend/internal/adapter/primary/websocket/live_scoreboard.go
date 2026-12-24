package websocket

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"sync"
	"time"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
	"github.com/redis/go-redis/v9"
	wskit "github.com/wahrwelt-kit/go-wskit"
)

const (
	liveScoreboardChannel           = "forcad:live_scoreboard"
	liveScoreboardLatestKey         = "forcad:live_scoreboard:latest"
	liveScoreboardRevisionKey       = "forcad:live_scoreboard:revision"
	liveScoreboardLatestRevisionKey = "forcad:live_scoreboard:latest_revision"
	liveScoreboardFingerprintKey    = "forcad:live_scoreboard:fingerprint"
	liveScoreboardSampleKey         = "forcad:live_scoreboard:sample"
	liveScoreboardPublishedAtKey    = "forcad:live_scoreboard:published_at_ms"
	liveScoreboardMaxRevision       = 1<<53 - 1
)

const liveScoreboardUnchangedScript = `
local has_frame = redis.call('EXISTS', KEYS[1])
local fingerprint = redis.call('GET', KEYS[2])
if has_frame == 1 and fingerprint == ARGV[1] then
  return 0
end
return 1
`

const liveScoreboardPublishScript = `
local has_frame = redis.call('EXISTS', KEYS[1])
local fingerprint = redis.call('GET', KEYS[3])
if has_frame == 1 and fingerprint == ARGV[2] then
  return 0
end
local latest_revision = tonumber(redis.call('GET', KEYS[2]) or '0')
local revision = tonumber(ARGV[3])
local allocated_revision = tonumber(redis.call('GET', KEYS[5]) or '0')
if latest_revision >= revision or allocated_revision > revision then
  return -1
end
local clock = redis.call('TIME')
local now_ms = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local published_at = tonumber(redis.call('GET', KEYS[4]) or '0')
if published_at > 0 and now_ms - published_at < 1000 then
  return 2
end
redis.call('SET', KEYS[1], ARGV[1])
redis.call('SET', KEYS[2], ARGV[3])
redis.call('SET', KEYS[3], ARGV[2])
redis.call('SET', KEYS[4], now_ms)
redis.call('PUBLISH', ARGV[4], ARGV[1])
return 1
`

// NewEvent writes type first and the frame writes its revision before the matrix.
const liveScoreboardEventPrefix = `{"type":"live_scoreboard",`

const liveScoreboardHeaderLimit = 256

const liveScoreboardRevisionMarker = `,"revision":`

type liveScoreboardState struct {
	mu             sync.Mutex
	latest         []byte
	revision       int64
	fingerprint    [sha256.Size]byte
	hasFingerprint bool
	pending        bool
	lastAttemptAt  time.Time
}

// ResetLiveScoreboard clears all shared and process-local live scoreboard state.
func (e *Events) ResetLiveScoreboard(ctx context.Context) error {
	const location = "websocket.Events.ResetLiveScoreboard"

	e.live.mu.Lock()
	e.live.latest = nil
	e.live.revision = 0
	e.live.fingerprint = [sha256.Size]byte{}
	e.live.hasFingerprint = false
	e.live.pending = false
	e.live.lastAttemptAt = time.Time{}
	e.live.mu.Unlock()

	if e.client == nil {
		return nil
	}

	bounded, cancel := context.WithTimeout(ctx, 2*time.Second)

	defer cancel()

	if err := e.client.Del(
		bounded,
		liveScoreboardLatestKey,
		liveScoreboardRevisionKey,
		liveScoreboardLatestRevisionKey,
		liveScoreboardFingerprintKey,
		liveScoreboardSampleKey,
		liveScoreboardPublishedAtKey,
	).Err(); err != nil {
		return fmt.Errorf("%s - delete shared live scoreboard state: %w", location, err)
	}

	return nil
}

// TryLiveScoreboardSample acquires the per-second sample permit across replicas.
func (e *Events) TryLiveScoreboardSample(ctx context.Context) (bool, error) {
	const location = "websocket.Events.TryLiveScoreboardSample"

	if e.client == nil {
		return true, nil
	}

	allowed, err := e.client.SetNX(ctx, liveScoreboardSampleKey, "1", time.Second).Result()

	if err != nil {
		return false, fmt.Errorf("%s - acquire sample permit: %w", location, err)
	}

	return allowed, nil
}

// PublishLiveScoreboard sends a changed public frame with an adapter-stamped revision.
func (e *Events) PublishLiveScoreboard(ctx context.Context, frame domain.LiveScoreboardFrame) error {
	const location = "websocket.Events.PublishLiveScoreboard"

	if frame.Generation < 0 || frame.Generation > liveScoreboardMaxRevision {
		return fmt.Errorf("%s - generation is outside the safe integer range", location)
	}

	if frame.Round <= 0 {
		return fmt.Errorf("%s - round must be positive", location)
	}

	if frame.Revision != 0 {
		return fmt.Errorf("%s - input revision must be zero", location)
	}

	fingerprintData, err := json.Marshal(frame)

	if err != nil {
		return fmt.Errorf("%s - encode source frame: %w", location, err)
	}

	fingerprint := sha256.Sum256(fingerprintData)

	if e.client == nil {
		return e.publishLocalLiveScoreboard(ctx, frame, fingerprint)
	}

	return e.publishSharedLiveScoreboard(ctx, frame, fingerprint[:])
}

func (e *Events) publishSharedLiveScoreboard(ctx context.Context, frame domain.LiveScoreboardFrame, fingerprint []byte) error {
	const location = "websocket.Events.publishSharedLiveScoreboard"

	bounded, cancel := context.WithTimeout(ctx, 2*time.Second)

	defer cancel()

	fingerprintText := hex.EncodeToString(fingerprint)
	changed, err := e.client.Eval(
		bounded,
		liveScoreboardUnchangedScript,
		[]string{liveScoreboardLatestKey, liveScoreboardFingerprintKey},
		fingerprintText,
	).Int()

	if err != nil {
		return fmt.Errorf("%s - check shared frame fingerprint: %w", location, err)
	}

	if changed == 0 {
		return nil
	}

	revision, err := e.nextLiveScoreboardRevision(bounded)

	if err != nil {
		return fmt.Errorf("%s - allocate revision: %w", location, err)
	}

	frame.Revision = revision
	data, err := encodeLiveScoreboard(frame)

	if err != nil {
		return fmt.Errorf("%s - encode event: %w", location, err)
	}

	published, err := e.client.Eval(
		bounded,
		liveScoreboardPublishScript,
		[]string{
			liveScoreboardLatestKey,
			liveScoreboardLatestRevisionKey,
			liveScoreboardFingerprintKey,
			liveScoreboardPublishedAtKey,
			liveScoreboardRevisionKey,
		},
		data,
		fingerprintText,
		strconv.FormatInt(revision, 10),
		liveScoreboardChannel,
	).Int()

	if err != nil {
		return fmt.Errorf("%s - publish shared frame: %w", location, err)
	}

	switch published {
	case -1, 0, 1, 2:
		return nil
	default:
		return fmt.Errorf("%s - unexpected publish result %d", location, published)
	}
}

func (e *Events) publishLocalLiveScoreboard(ctx context.Context, frame domain.LiveScoreboardFrame, fingerprint [sha256.Size]byte) error {
	const location = "websocket.Events.PublishLiveScoreboard"

	if err := ctx.Err(); err != nil {
		return fmt.Errorf("%s - publish local frame: %w", location, err)
	}

	state := &e.live
	state.mu.Lock()

	if state.hasFingerprint && state.fingerprint == fingerprint && !state.pending {
		state.mu.Unlock()
		return nil
	}

	if !state.lastAttemptAt.IsZero() && time.Since(state.lastAttemptAt) < time.Second {
		state.mu.Unlock()
		return nil
	}

	revision, err := nextLocalLiveScoreboardRevision(state.revision, time.Now().UnixMicro())

	if err != nil {
		state.mu.Unlock()
		return fmt.Errorf("%s - allocate local revision: %w", location, err)
	}

	frame.Revision = revision
	data, err := encodeLiveScoreboard(frame)

	if err != nil {
		state.mu.Unlock()
		return fmt.Errorf("%s - encode event: %w", location, err)
	}

	state.latest = data
	state.revision = revision
	state.fingerprint = fingerprint
	state.hasFingerprint = true
	state.pending = true
	state.lastAttemptAt = time.Now()
	state.mu.Unlock()

	if err := e.hub.Broadcast(data); err != nil {
		return fmt.Errorf("%s - broadcast event locally: %w", location, err)
	}

	state.mu.Lock()

	if state.revision == revision {
		state.pending = false
	}

	state.mu.Unlock()
	return nil
}

func (e *Events) nextLiveScoreboardRevision(ctx context.Context) (int64, error) {
	const location = "websocket.Events.nextLiveScoreboardRevision"

	seed := time.Now().UnixMicro()

	if seed <= 0 || seed > liveScoreboardMaxRevision {
		return 0, fmt.Errorf("%s - Unix microsecond seed %d is outside the safe integer range", location, seed)
	}

	if err := e.client.SetNX(ctx, liveScoreboardRevisionKey, seed, 0).Err(); err != nil {
		return 0, fmt.Errorf("%s - seed revision counter: %w", location, err)
	}

	revision, err := e.client.Incr(ctx, liveScoreboardRevisionKey).Result()

	if err != nil {
		return 0, fmt.Errorf("%s - increment revision counter: %w", location, err)
	}

	if revision <= 0 || revision > liveScoreboardMaxRevision {
		return 0, fmt.Errorf("%s - revision %d is outside the safe integer range", location, revision)
	}

	return revision, nil
}

func nextLocalLiveScoreboardRevision(previous, now int64) (int64, error) {
	const location = "websocket.nextLocalLiveScoreboardRevision"

	if now <= 0 || now > liveScoreboardMaxRevision {
		return 0, fmt.Errorf("%s - Unix microsecond value %d is outside the safe integer range", location, now)
	}

	if now > previous {
		return now, nil
	}

	if previous >= liveScoreboardMaxRevision {
		return 0, fmt.Errorf("%s - revision %d is outside the safe integer range", location, previous)
	}

	return previous + 1, nil
}

func encodeLiveScoreboard(frame domain.LiveScoreboardFrame) ([]byte, error) {
	payload := struct {
		Data domain.LiveScoreboardFrame `json:"data"`
	}{
		Data: frame,
	}
	return json.Marshal(wskit.NewEvent("live_scoreboard", payload))
}

func liveScoreboardRevision(data []byte) (int64, bool) {
	if !bytes.HasPrefix(data, []byte(liveScoreboardEventPrefix)) {
		return 0, false
	}

	header := data[:min(len(data), liveScoreboardHeaderLimit)]
	position := bytes.Index(header, []byte(liveScoreboardRevisionMarker))

	if position < 0 {
		return 0, false
	}

	position += len(liveScoreboardRevisionMarker)
	start := position

	var revision int64

	for position < len(header) && header[position] >= '0' && header[position] <= '9' {
		digit := int64(header[position] - '0')

		if revision > (liveScoreboardMaxRevision-digit)/10 {
			return 0, false
		}

		revision = revision*10 + digit
		position++
	}

	if position == start || position >= len(header) || header[position] != ',' || revision == 0 {
		return 0, false
	}

	return revision, true
}

func (e *Events) acceptLiveScoreboard(data []byte) bool {
	revision, ok := liveScoreboardRevision(data)

	if !ok {
		return false
	}

	state := &e.live
	state.mu.Lock()

	if revision <= state.revision {
		state.mu.Unlock()
		return false
	}

	state.latest = data
	state.revision = revision
	state.mu.Unlock()

	if err := e.hub.Broadcast(data); err != nil {
		e.logger.Warn("live scoreboard broadcast unavailable", "error", err)
	}

	return true
}

func (e *Events) sendLatestLiveScoreboard(client *eventClient) {
	state := &e.live
	state.mu.Lock()

	if len(state.latest) > 0 {
		client.Send(state.latest)
	}

	state.mu.Unlock()
}

func (e *Events) rehydrateLiveScoreboard(ctx context.Context) error {
	const location = "websocket.Events.rehydrateLiveScoreboard"

	bounded, cancel := context.WithTimeout(ctx, 2*time.Second)

	defer cancel()

	data, err := e.client.Get(bounded, liveScoreboardLatestKey).Bytes()

	if err != nil {
		if errors.Is(err, redis.Nil) {
			return nil
		}

		return fmt.Errorf("%s - read cached live scoreboard: %w", location, err)
	}

	e.acceptLiveScoreboard(data)
	return nil
}
