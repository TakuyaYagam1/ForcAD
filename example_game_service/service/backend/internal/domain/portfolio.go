package domain

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

var (
	ErrInvalidPortfolioName      = errors.New("domain: invalid portfolio name")
	ErrInvalidHolderMessage      = errors.New("domain: invalid holder message")
	ErrPortfolioNotFound         = errors.New("domain: portfolio not found")
	ErrPortfolioPermissionDenied = errors.New("domain: portfolio permission denied")
	ErrInvalidPortfolioPackage   = errors.New("domain: invalid portfolio package")
	ErrInvalidPortfolioSample    = errors.New("domain: invalid portfolio sample")
	ErrPreviewUnavailable        = errors.New("domain: portfolio preview unavailable")
)

const (
	portfolioNameMaxRunes   = 128
	holderMessageMaxRunes   = 4096
	MaxPortfolioSampleBytes = 64 << 10
)

const portfolioCursorPrefix = "por1."

type PortfolioID uuid.UUID

func (id PortfolioID) String() string {
	return uuid.UUID(id).String()
}

func ParsePortfolioID(value string) (PortfolioID, error) {
	id, err := uuid.Parse(value)

	if err != nil {
		return PortfolioID{}, err
	}

	return PortfolioID(id), nil
}

func EncodePortfolioCursor(id PortfolioID) string {
	value := uuid.UUID(id)
	return portfolioCursorPrefix + base64.RawURLEncoding.EncodeToString(value[:])
}

func ParsePortfolioCursor(value string) (PortfolioID, error) {
	id, err := parseCursor(value, portfolioCursorPrefix)

	if err != nil {
		return PortfolioID{}, err
	}

	return PortfolioID(id), nil
}

type PortfolioName string

func NormalizePortfolioName(value string) (PortfolioName, error) {
	value = strings.TrimSpace(value)

	if value == "" || !utf8.ValidString(value) || utf8.RuneCountInString(value) > portfolioNameMaxRunes {
		return "", ErrInvalidPortfolioName
	}

	for _, character := range value {
		if unicode.IsControl(character) {
			return "", ErrInvalidPortfolioName
		}
	}

	return PortfolioName(value), nil
}

type HolderMessage string

func ParseHolderMessage(value string) (HolderMessage, error) {
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > holderMessageMaxRunes {
		return "", ErrInvalidHolderMessage
	}

	return HolderMessage(value), nil
}

func ValidPortfolioSample(data []byte) bool {
	if len(data) > MaxPortfolioSampleBytes {
		return false
	}

	data = bytes.TrimLeft(data, " \t\r\n")
	return len(data) > 0 && data[0] == '{' && utf8.Valid(data) && json.Valid(data)
}

type Portfolio struct {
	ID          PortfolioID
	OwnerUserID UserID
	Name        PortfolioName
	CreatedAt   time.Time
}
