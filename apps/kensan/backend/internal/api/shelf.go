package api

import (
	"net/http"
	"net/url"
	"path"
	"sort"
	"strings"
)

type shelfEntry struct {
	Title  string `json:"title"`
	Target string `json:"target"`
	Kind   string `json:"kind"`
	Detail string `json:"detail"`
	Search string `json:"search,omitempty"`
}

func (s *Server) handleShelf(w http.ResponseWriter, _ *http.Request) {
	docs, err := s.ws.Scan()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "作品棚を読み取れません")
		return
	}
	items := []shelfEntry{}
	known := map[string]bool{}
	for _, doc := range docs {
		known[doc.Path] = true
	}
	for _, doc := range docs {
		parts := strings.Split(doc.Path, "/")
		item := shelfEntry{Title: doc.Meta.Title, Detail: strings.Join(doc.Meta.Tags, " · ")}
		switch {
		case len(parts) == 3 && parts[0] == "projects" && parts[2] == "README.md" && doc.Meta.Type == "project":
			target, _ := doc.Meta.Extra["site"].(string)
			u, err := url.Parse(target)
			if !known[target] && (err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http")) {
				continue
			}
			item.Kind = "サイト"
			item.Target = target
			if item.Title == "" {
				item.Title = parts[1]
			}
		case len(parts) == 2 && parts[0] == "books" && doc.Meta.Type == "book" && doc.Meta.Status == "finished":
			_, body, err := s.ws.Read(doc.Path)
			if err != nil {
				continue
			}
			item.Kind = "書評"
			item.Target = doc.Path
			item.Search = string(body)
			if item.Title == "" {
				item.Title = strings.TrimSuffix(parts[1], path.Ext(parts[1]))
			}
			if author, ok := doc.Meta.Extra["author"].(string); ok {
				item.Detail = strings.Trim(strings.Join([]string{author, item.Detail}, " · "), " ·")
			}
		default:
			continue
		}
		items = append(items, item)
	}
	sort.SliceStable(items, func(i, j int) bool { return items[i].Kind == "サイト" && items[j].Kind != "サイト" })
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}
