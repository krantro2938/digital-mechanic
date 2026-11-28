// Package config loads settings from the environment and an optional .env file.
package config

import (
	"bufio"
	"os"
	"strings"
	"time"
)

// Provider is one OpenAI-compatible chat endpoint.
type Provider struct {
	Name    string
	BaseURL string
	APIKey  string
	Model   string
}

type Config struct {
	Addr        string
	MockMLURL   string
	MockToirURL string
	HTTPTimeout time.Duration

	// LLM providers in priority order: primary first, backups after.
	Providers []Provider

	GeminiAPIKey string
	EmbedModel   string

	VehiclesPath   string
	ManualsDir     string
	ConfigDir      string
	IndexPath      string
	EmbeddingsPath string
	DataDir        string

	// ManualAccess is "full" (browse, search and download the manuals) or "cited"
	// (public stand: only pages the agent has cited, no whole-PDF download).
	ManualAccess string
}

// LoadDotEnv reads KEY=VALUE lines from path into the process environment
// without overriding variables that are already set.
func LoadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(strings.TrimPrefix(k, "export "))
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		if _, exists := os.LookupEnv(k); !exists {
			os.Setenv(k, v)
		}
	}
}

func get(keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(os.Getenv(k)); v != "" {
			return v
		}
	}
	return ""
}

func or(v, def string) string {
	if v == "" {
		return def
	}
	return v
}

func Load() Config {
	LoadDotEnv(".env")
	c := Config{
		Addr:           or(get("ADDR"), ":8000"),
		MockMLURL:      strings.TrimRight(or(get("MOCK_ML_URL"), "http://127.0.0.1:8001"), "/"),
		MockToirURL:    strings.TrimRight(or(get("MOCK_TOIR_URL"), "http://127.0.0.1:8002"), "/"),
		HTTPTimeout:    10 * time.Second,
		GeminiAPIKey:   get("GEMINI_API_KEY", "GOOGLE_API_KEY"),
		EmbedModel:     or(get("EMBED_MODEL"), "gemini-embedding-001"),
		VehiclesPath:   or(get("VEHICLES_PATH"), "mocks/neurodvs/data/vehicles.json"),
		ManualsDir:     or(get("MANUALS_DIR"), "materials/007_хакатон_ИИ"),
		ConfigDir:      or(get("CONFIG_DIR"), "config"),
		IndexPath:      or(get("INDEX_PATH"), "index/chunks.jsonl"),
		EmbeddingsPath: or(get("EMBEDDINGS_PATH"), "index/embeddings.bin"),
		DataDir:        or(get("DATA_DIR"), "data"),
		ManualAccess:   or(get("MANUAL_ACCESS"), "full"),
	}
	primary := Provider{
		Name:    "primary",
		BaseURL: get("LLM_BASE_URL", "OPENAI_API_URL", "OPENAI_BASE_URL"),
		APIKey:  get("LLM_API_KEY", "OPENAI_API_KEY"),
		Model:   get("LLM_MODEL", "OPENAI_MODEL"),
	}
	if primary.BaseURL != "" && primary.APIKey != "" && primary.Model != "" {
		c.Providers = append(c.Providers, primary)
	}
	backup := Provider{
		Name:    "backup",
		BaseURL: get("LLM_BACKUP_BASE_URL"),
		APIKey:  get("LLM_BACKUP_API_KEY"),
		Model:   get("LLM_BACKUP_MODEL"),
	}
	if backup.BaseURL != "" && backup.APIKey != "" && backup.Model != "" {
		c.Providers = append(c.Providers, backup)
	}
	for i := range c.Providers {
		c.Providers[i].BaseURL = strings.TrimRight(c.Providers[i].BaseURL, "/")
	}
	return c
}
