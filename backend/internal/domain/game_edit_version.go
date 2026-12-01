package domain

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
)

const (
	teamEditVersionPrefix = "team-v1:"
	taskEditVersionPrefix = "task-v1:"
)

// EditVersion fingerprints the persisted team fields exposed to an administrator.
// An empty kind uses the same player default as the team list query.
func (t Team) EditVersion() string {
	kind := t.Kind

	if kind == "" {
		kind = TeamKindPlayer
	}

	var scratch [256]byte

	data := scratch[:0]
	data = append(data, t.ID[:]...)
	data = appendFingerprintString(data, t.Name)
	data = appendFingerprintString(data, t.IP)
	data = appendFingerprintString(data, t.Token)
	data = appendFingerprintString(data, kind)
	data = appendFingerprintBool(data, t.Highlighted)
	data = appendFingerprintBool(data, t.Active)
	data = appendFingerprintString(data, t.LogoPath)

	return editVersion(teamEditVersionPrefix, data)
}

// EditVersion fingerprints the persisted task fields exposed to an administrator.
// The domain task must have the same NULL defaults as the task list query.
func (t Task) EditVersion() string {
	var scratch [256]byte

	data := scratch[:0]
	data = append(data, t.ID[:]...)
	data = appendFingerprintString(data, t.Name)
	data = appendFingerprintString(data, t.Checker)
	data = appendFingerprintString(data, t.EnvPath)
	data = binary.AppendVarint(data, int64(t.Gets))
	data = binary.AppendVarint(data, int64(t.Puts))
	data = binary.AppendVarint(data, int64(t.Places))
	data = binary.AppendVarint(data, int64(t.CheckerTimeout))
	data = appendFingerprintString(data, t.CheckerType)
	data = binary.AppendVarint(data, int64(t.GetPeriod))
	data = binary.AppendVarint(data, int64(t.DefaultScore))
	data = appendFingerprintBool(data, t.Active)

	return editVersion(taskEditVersionPrefix, data)
}

func editVersion(prefix string, data []byte) string {
	digest := sha256.Sum256(data)

	var version [len(teamEditVersionPrefix) + 2*sha256.Size]byte

	copy(version[:], prefix)
	hex.Encode(version[len(prefix):], digest[:])
	return string(version[:])
}
