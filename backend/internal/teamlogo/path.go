package teamlogo

import (
	"fmt"
	"net/url"
	"strings"
)

const maxLogoLength = 255

// ValidPath reports whether value is an allowed team logo address.
func ValidPath(value string) bool {
	if value == "" {
		return true
	}

	if len(value) > maxLogoLength || unsafePathCharacters(value) {
		return false
	}

	u, err := url.Parse(value)

	if err != nil || !validLogoOrigin(u) {
		return false
	}

	decoded, err := unescapeLogoPath(u.EscapedPath())

	if err != nil || unsafePathCharacters(decoded) || strings.HasPrefix(decoded, "//") {
		return false
	}

	for _, part := range strings.Split(decoded, "/") {
		if part == ".." {
			return false
		}
	}

	return true
}

func validLogoOrigin(u *url.URL) bool {
	if u.User != nil {
		return false
	}

	if u.Scheme != "" {
		return (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != ""
	}

	return u.Host == "" && strings.HasPrefix(u.Path, "/")
}

func unescapeLogoPath(value string) (string, error) {
	const location = "teamlogo.unescapeLogoPath"

	for {
		next, err := url.PathUnescape(value)

		if err != nil {
			return "", fmt.Errorf("%s - decode URL path: %w", location, err)
		}

		if next == value {
			return value, nil
		}

		value = next
	}
}

func unsafePathCharacters(value string) bool {
	if strings.Contains(value, "\\") {
		return true
	}

	for _, c := range value {
		if c < 32 || c == 127 {
			return true
		}
	}

	return false
}
