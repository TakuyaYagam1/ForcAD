package checker

import (
	"strings"
	"testing"
	"uuid"

	"github.com/TakuyaYagam1/ForcAD/internal/domain"
)

func TestGenerateFlagUsesSharedPrefixRule(t *testing.T) {
	tests := []struct {
		name   string
		prefix byte
	}{
		{
			name:   "alpha-service",
			prefix: 'A',
		},
		{
			name:   "7zip",
			prefix: '7',
		},
		{
			name:   "ſervice",
			prefix: 'S',
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			flag, err := generateFlag(uuid.Nil(), domain.Task{
				Name:   test.name,
				Places: 1,
			}, 1, 1)

			if err != nil {
				t.Fatal(err)
			}

			if len(flag.Value) != 32 || flag.Value[0] != test.prefix || flag.Value[31] != '=' {
				t.Fatalf("generated flag %q does not match expected prefix format", flag.Value)
			}
		})
	}
}

func TestGenerateFlagRejectsUnusablePrefix(t *testing.T) {
	for _, name := range []string{"_service", "éclair"} {
		_, err := generateFlag(uuid.Nil(), domain.Task{
			Name:   name,
			Places: 1,
		}, 1, 1)

		if err == nil || !strings.Contains(err.Error(), "ASCII letter or digit") {
			t.Fatalf("generateFlag(%q) error = %v, want invalid prefix", name, err)
		}
	}
}
