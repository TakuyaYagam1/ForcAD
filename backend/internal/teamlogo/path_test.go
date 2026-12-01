package teamlogo

import "testing"

func TestLogoURLs(t *testing.T) {
	for _, value := range []string{"", "/team-logos/example.svg", "https://example.org/logo.png"} {
		if !ValidPath(value) {
			t.Fatalf("rejected %q", value)
		}
	}

	for _, value := range []string{"//example.org/logo", "javascript:alert(1)", "https://user:password@example.org/logo", "/team-logos/%252e%252e/secret", "/x/%0aheader", "/x\\y"} {
		if ValidPath(value) {
			t.Fatalf("accepted %q", value)
		}
	}
}
