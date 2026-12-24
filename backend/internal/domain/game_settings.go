package domain

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"math"
	"time"
)

type GameSettingsUpdate struct {
	Generation                   int64
	SettingsVersion              string
	Rounds                       *int32
	FlagLifetime                 int32
	GameHardness                 float64
	Inflation                    bool
	VolgaAttacksMode             bool
	RoundTime                    int32
	ExtraChecks                  int32
	PublicScoreboardFreezeRounds int32
	Mode                         string
	Timezone                     string
	StartTime                    time.Time
}

const gameSettingsVersionPrefix = "v1:"

// SettingsVersion fingerprints only editable configuration so round progress
// does not invalidate an open settings draft.
func (c GameConfig) SettingsVersion() string {
	// Field order is part of v1: signed varints, exact float bits and length-prefixed strings.
	var scratch [128]byte

	data := scratch[:0]

	if c.Rounds == nil {
		data = append(data, 0)
	} else {
		data = append(data, 1)
		data = binary.AppendVarint(data, int64(*c.Rounds))
	}

	data = binary.AppendVarint(data, int64(c.FlagLifetime))
	data = binary.LittleEndian.AppendUint64(data, math.Float64bits(c.GameHardness))
	data = appendFingerprintBool(data, c.Inflation)
	data = appendFingerprintBool(data, c.VolgaAttacksMode)
	data = binary.AppendVarint(data, int64(c.RoundTime))
	data = binary.AppendVarint(data, int64(c.ExtraChecks))
	data = binary.AppendVarint(data, int64(c.PublicScoreboardFreezeRounds))
	data = appendFingerprintString(data, c.Mode)
	data = appendFingerprintString(data, c.Timezone)
	data = binary.AppendVarint(data, c.StartTime.Unix())
	data = binary.AppendVarint(data, int64(c.StartTime.Nanosecond()))

	digest := sha256.Sum256(data)

	var version [len(gameSettingsVersionPrefix) + 2*sha256.Size]byte

	copy(version[:], gameSettingsVersionPrefix)
	hex.Encode(version[len(gameSettingsVersionPrefix):], digest[:])
	return string(version[:])
}

func appendFingerprintBool(data []byte, value bool) []byte {
	if value {
		return append(data, 1)
	}

	return append(data, 0)
}

func appendFingerprintString(data []byte, value string) []byte {
	data = binary.LittleEndian.AppendUint64(data, uint64(len(value)))
	return append(data, value...)
}
