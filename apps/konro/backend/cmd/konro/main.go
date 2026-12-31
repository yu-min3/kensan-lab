// konro server: recipe API + SPA. See apps/konro/README.md.
package main

import (
	"context"
	"log"
	"net/http"
	"os"

	"github.com/yu-min3/kensan-lab/apps/konro/backend/internal/agentclient"
	"github.com/yu-min3/kensan-lab/apps/konro/backend/internal/api"
)

func main() {
	dataDir := envOr("KONRO_DATA_DIR", os.Getenv("HOME")+"/konro-data")
	staticDir := os.Getenv("KONRO_STATIC_DIR") // empty = API only (vite dev serves the UI)
	addr := envOr("KONRO_ADDR", ":8090")

	agent, err := agentclient.FromEnvironment(context.Background())
	if err != nil {
		log.Fatal(err)
	}
	option := api.WithAgent(agent)
	switch os.Getenv("KONRO_AI_BACKEND") {
	case "responses":
		if agent != nil {
			log.Fatal("configure only one AI backend")
		}
		option = api.WithWorker(agentclient.NewWorker(agentclient.NewResponses().Run))
	case "":
	default:
		log.Fatal("unknown AI backend")
	}
	log.Printf("konro: data=%s static=%s addr=%s", dataDir, staticDir, addr)
	if err := http.ListenAndServe(addr, api.New(dataDir, staticDir, option)); err != nil {
		log.Fatal(err)
	}
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
