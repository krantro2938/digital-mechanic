// Command server runs the «Цифровой механик» backend and web app.
package main

import (
	"log"
	"net/http"
	"time"

	"digitalmechanic/internal/agent"
	"digitalmechanic/internal/clients"
	"digitalmechanic/internal/config"
	"digitalmechanic/internal/domain"
	"digitalmechanic/internal/fleet"
	"digitalmechanic/internal/llm"
	"digitalmechanic/internal/rag"
	"digitalmechanic/internal/server"
	"digitalmechanic/internal/store"
	"digitalmechanic/web"
)

func main() {
	cfg := config.Load()
	fl, err := fleet.Load(cfg.VehiclesPath)
	if err != nil {
		log.Fatal(err)
	}
	idx, err := rag.Load(cfg.ConfigDir+"/manuals.json", cfg.IndexPath)
	if err != nil {
		log.Fatal(err)
	}
	if cfg.GeminiAPIKey != "" {
		if err := idx.AttachEmbeddings(cfg.EmbeddingsPath, rag.NewGemini(cfg.GeminiAPIKey, cfg.EmbedModel)); err != nil {
			log.Printf("dense search disabled (BM25 only): %v", err)
		}
	}
	kn, err := domain.LoadKnowledge(cfg.ConfigDir + "/faults.json")
	if err != nil {
		log.Fatal(err)
	}
	st, err := store.Open(cfg.DataDir)
	if err != nil {
		log.Fatal(err)
	}
	lc := llm.New(cfg.Providers)
	if err := lc.LogTo(cfg.DataDir + "/llm-calls.jsonl"); err != nil {
		log.Printf("llm call log disabled: %v", err)
	}
	if !lc.Configured() {
		log.Printf("WARNING: no LLM provider configured — set LLM_BASE_URL, LLM_API_KEY, LLM_MODEL")
	}
	ag := agent.New(lc, clients.New(cfg.MockMLURL, cfg.MockToirURL, cfg.HTTPTimeout), fl, idx, kn, st)
	if cfg.ManualAccess == "cited" {
		ag.Cited = agent.OpenCitedPages(cfg.DataDir + "/cited-pages.txt")
	}
	srv := server.New(cfg, ag, web.FS())
	log.Printf("Цифровой механик: http://localhost%s  (vehicles %d, chunks %d, dense %v, llm %v, ML %s, ТОиР %s)",
		cfg.Addr, len(fl.List()), idx.Size(), idx.HasDense(), lc.Providers(), cfg.MockMLURL, cfg.MockToirURL)
	hs := &http.Server{Addr: cfg.Addr, Handler: srv.Routes(), ReadHeaderTimeout: 10 * time.Second}
	log.Fatal(hs.ListenAndServe())
}
