package domain

import (
	"errors"
	"unicode"
	"unicode/utf8"
)

var errInvalidFlagPrefix = errors.New("task name must start with an ASCII letter or digit")

// FlagPrefix returns the first rune's uppercase ASCII flag prefix.
func FlagPrefix(taskName string) (rune, error) {
	if taskName == "" {
		return 0, errInvalidFlagPrefix
	}

	r, _ := utf8.DecodeRuneInString(taskName)
	prefix := unicode.ToUpper(r)
	isLetter := prefix >= 'A' && prefix <= 'Z'
	isDigit := prefix >= '0' && prefix <= '9'

	if !isLetter && !isDigit {
		return 0, errInvalidFlagPrefix
	}

	return prefix, nil
}
