package webpage

import (
	"net/http"
	"testing"
)

func TestRedirectRequiresHTTPS(t *testing.T) {
	for _, tc := range []struct {
		target string
		allow  bool
	}{
		{"https://example.org/path", true},
		{"https://example.org:443/path", true},
		{"http://example.org/path", false},
		{"http://example.org:443/path", false},
		{"https://example.org:80/path", false},
		{"https://user:pw@example.org/path", false},
	} {
		r, err := http.NewRequest(http.MethodGet, tc.target, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := checkRedirect(r, nil); (err == nil) != tc.allow {
			t.Errorf("redirect %s: %v", tc.target, err)
		}
	}
}
