// Command embed builds dense vectors for index/chunks.jsonl with the Gemini embeddings API.
// It is throttled for the free tier and resumable: progress is appended to
// <EMBEDDINGS_PATH>.partial.jsonl, so a rerun continues where it stopped.
// Output: index/embeddings.bin (int32 dim + float32 vectors) and index/embeddings.bin.ids.json.
package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"log"
	"os"
	"time"

	"digitalmechanic/internal/config"
	"digitalmechanic/internal/rag"
)

type rec struct {
	ID string    `json:"id"`
	V  []float32 `json:"v"`
}

func main() {
	batch := flag.Int("batch", 40, "chunks per request")
	pause := flag.Duration("pause", 20*time.Second, "pause between requests (free tier ≈ 30k tokens/min)")
	flag.Parse()

	cfg := config.Load()
	if cfg.GeminiAPIKey == "" {
		log.Fatal("GEMINI_API_KEY is not set")
	}
	chunks := readChunks(cfg.IndexPath)
	partial := cfg.EmbeddingsPath + ".partial.jsonl"
	done := map[string][]float32{}
	if f, err := os.Open(partial); err == nil {
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 1<<20), 1<<22)
		for sc.Scan() {
			var r rec
			if json.Unmarshal(sc.Bytes(), &r) == nil {
				done[r.ID] = r.V
			}
		}
		f.Close()
	}
	var todo []rag.Chunk
	for _, c := range chunks {
		if _, ok := done[c.ID]; !ok {
			todo = append(todo, c)
		}
	}
	log.Printf("%d chunks, %d already embedded, %d to go", len(chunks), len(done), len(todo))

	out, err := os.OpenFile(partial, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		log.Fatal(err)
	}
	g := rag.NewGemini(cfg.GeminiAPIKey, cfg.EmbedModel)
	ctx := context.Background()
	for start := 0; start < len(todo); start += *batch {
		end := min(start+*batch, len(todo))
		texts := make([]string, 0, end-start)
		for _, c := range todo[start:end] {
			texts = append(texts, c.Section+"\n"+c.Text)
		}
		var vecs [][]float32
		for attempt := 0; ; attempt++ {
			vecs, err = g.Embed(ctx, texts, "RETRIEVAL_DOCUMENT")
			if err == nil {
				break
			}
			var he *rag.HTTPError
			if attempt < 10 && (!errors.As(err, &he) || he.Status == 429 || he.Status >= 500) {
				wait := time.Duration(30*(attempt+1)) * time.Second
				log.Printf("batch at %d: HTTP error, retry in %s", start, wait)
				time.Sleep(wait)
				continue
			}
			log.Fatalf("giving up (rerun to resume): %v", err)
		}
		for i, c := range todo[start:end] {
			b, _ := json.Marshal(rec{ID: c.ID, V: vecs[i]})
			out.Write(append(b, '\n'))
			done[c.ID] = vecs[i]
		}
		log.Printf("embedded %d/%d", len(done), len(chunks))
		if end < len(todo) {
			time.Sleep(*pause)
		}
	}
	out.Close()

	f, err := os.Create(cfg.EmbeddingsPath)
	if err != nil {
		log.Fatal(err)
	}
	w := bufio.NewWriter(f)
	ids := make([]string, 0, len(chunks))
	var dim int32
	for _, c := range chunks {
		dim = int32(len(done[c.ID]))
		break
	}
	binary.Write(w, binary.LittleEndian, dim)
	for _, c := range chunks {
		binary.Write(w, binary.LittleEndian, done[c.ID])
		ids = append(ids, c.ID)
	}
	w.Flush()
	f.Close()
	idsJSON, _ := json.Marshal(ids)
	if err := os.WriteFile(cfg.EmbeddingsPath+".ids.json", idsJSON, 0o644); err != nil {
		log.Fatal(err)
	}
	log.Printf("wrote %d vectors (dim %d) to %s", len(ids), dim, cfg.EmbeddingsPath)
}

func readChunks(path string) []rag.Chunk {
	f, err := os.Open(path)
	if err != nil {
		log.Fatal(err)
	}
	defer f.Close()
	var chunks []rag.Chunk
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<22)
	for sc.Scan() {
		var c rag.Chunk
		if err := json.Unmarshal(sc.Bytes(), &c); err != nil {
			log.Fatal(err)
		}
		chunks = append(chunks, c)
	}
	return chunks
}
