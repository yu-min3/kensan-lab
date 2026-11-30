package api

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestShelfCatalog(t *testing.T) {
	ts, root := newTestServer(t)
	for path, content := range map[string]string{
		"projects/demo/README.md": "---\ntype: project\nsite: https://example.org/work/\n---\nPrivate project notes",
		"books/one.md":            "---\ntype: book\nstatus: finished\nauthor: Example\n---\nSearchable review",
		"books/two.md":            "---\ntype: book\nstatus: reading\n---\nUnfinished",
	} {
		abs := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(abs), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(abs, []byte(content), 0644); err != nil {
			t.Fatal(err)
		}
	}
	var catalog struct{ Items []shelfEntry }
	if code := getJSON(t, ts.URL+"/api/v1/shelf", &catalog); code != 200 || len(catalog.Items) != 2 {
		t.Fatalf("%d %+v", code, catalog)
	}
	if catalog.Items[0].Target != "https://example.org/work/" || catalog.Items[0].Search != "" || !strings.Contains(catalog.Items[1].Search, "Searchable review") {
		t.Fatalf("%+v", catalog)
	}
}
