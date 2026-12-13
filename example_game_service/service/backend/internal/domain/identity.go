package domain

import (
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

var (
	ErrInvalidUsername  = errors.New("domain: invalid username")
	ErrInvalidPassword  = errors.New("domain: invalid password")
	ErrUserNotFound     = errors.New("domain: user not found")
	ErrUsernameConflict = errors.New("domain: username conflict")
)

type UserID uuid.UUID

func (id UserID) String() string {
	return uuid.UUID(id).String()
}

func ParseUserID(value string) (UserID, error) {
	id, err := uuid.Parse(value)

	if err != nil {
		return UserID{}, err
	}

	return UserID(id), nil
}

type Username string

func NormalizeUsername(value string) (Username, error) {
	value = strings.TrimSpace(value)

	if len(value) < 3 || len(value) > 64 {
		return "", ErrInvalidUsername
	}

	normalized := []byte(value)

	for index, character := range normalized {
		if character >= 'A' && character <= 'Z' {
			normalized[index] = character + ('a' - 'A')
			character = normalized[index]
		}

		valid := character >= 'a' && character <= 'z' || character >= '0' && character <= '9'

		if index > 0 {
			valid = valid || character == '.' || character == '_' || character == '-'
		}

		if !valid {
			return "", ErrInvalidUsername
		}
	}

	return Username(normalized), nil
}

func ValidatePassword(value string) error {
	if len(value) < 12 || len(value) > 128 || !utf8.ValidString(value) || strings.TrimSpace(value) == "" {
		return ErrInvalidPassword
	}

	for _, character := range value {
		if unicode.IsControl(character) {
			return ErrInvalidPassword
		}
	}

	return nil
}

type PasswordHash string

type User struct {
	ID           UserID
	Username     Username
	PasswordHash PasswordHash
	CreatedAt    time.Time
}
