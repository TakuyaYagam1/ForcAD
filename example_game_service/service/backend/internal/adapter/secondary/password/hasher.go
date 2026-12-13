package password

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"fmt"
	"io"
	"strconv"
	"strings"

	"github.com/TakuyaYagam1/skills/internal/domain"
	"golang.org/x/crypto/argon2"
)

const (
	memoryKiB   uint32 = 19_456
	iterations  uint32 = 2
	parallelism uint8  = 1
	saltSize           = 16
	keySize            = 32
)

type Hasher struct{}

func New() *Hasher {
	return &Hasher{}
}

func (*Hasher) Hash(value string) (domain.PasswordHash, error) {
	salt := make([]byte, saltSize)

	if _, err := io.ReadFull(rand.Reader, salt); err != nil {
		return "", fmt.Errorf("generate password salt: %w", err)
	}

	derived := argon2.IDKey([]byte(value), salt, iterations, memoryKiB, parallelism, keySize)
	encoded := fmt.Sprintf("$argon2id$v=19$m=%d,t=%d,p=%d$%s$%s",
		memoryKiB,
		iterations,
		parallelism,
		base64.RawStdEncoding.EncodeToString(salt),
		base64.RawStdEncoding.EncodeToString(derived),
	)
	return domain.PasswordHash(encoded), nil
}

func (*Hasher) Verify(encoded domain.PasswordHash, value string) error {
	salt, expected, err := parseHash(string(encoded))

	if err != nil {
		return domain.ErrInvalidPasswordHash
	}

	actual := argon2.IDKey([]byte(value), salt, iterations, memoryKiB, parallelism, keySize)

	if subtle.ConstantTimeCompare(actual, expected) != 1 {
		return domain.ErrInvalidCredentials
	}

	return nil
}

func parseHash(encoded string) ([]byte, []byte, error) {
	if len(encoded) == 0 || len(encoded) > 255 {
		return nil, nil, domain.ErrInvalidPasswordHash
	}

	parts := strings.Split(encoded, "$")

	if len(parts) != 6 || parts[0] != "" || parts[1] != "argon2id" || parts[2] != "v=19" {
		return nil, nil, domain.ErrInvalidPasswordHash
	}

	parameters := strings.Split(parts[3], ",")

	if len(parameters) != 3 {
		return nil, nil, domain.ErrInvalidPasswordHash
	}

	memory, err := strconv.ParseUint(strings.TrimPrefix(parameters[0], "m="), 10, 32)

	if err != nil || !strings.HasPrefix(parameters[0], "m=") || memory != uint64(memoryKiB) {
		return nil, nil, domain.ErrInvalidPasswordHash
	}

	work, err := strconv.ParseUint(strings.TrimPrefix(parameters[1], "t="), 10, 32)

	if err != nil || !strings.HasPrefix(parameters[1], "t=") || work != uint64(iterations) {
		return nil, nil, domain.ErrInvalidPasswordHash
	}

	lanes, err := strconv.ParseUint(strings.TrimPrefix(parameters[2], "p="), 10, 8)

	if err != nil || !strings.HasPrefix(parameters[2], "p=") || lanes != uint64(parallelism) {
		return nil, nil, domain.ErrInvalidPasswordHash
	}

	salt, err := base64.RawStdEncoding.DecodeString(parts[4])

	if err != nil || len(salt) != saltSize {
		return nil, nil, domain.ErrInvalidPasswordHash
	}

	expected, err := base64.RawStdEncoding.DecodeString(parts[5])

	if err != nil || len(expected) != keySize {
		return nil, nil, domain.ErrInvalidPasswordHash
	}

	return salt, expected, nil
}
