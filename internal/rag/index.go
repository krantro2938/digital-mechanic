// Package rag indexes the repair manuals and retrieves passages with hybrid search:
// BM25 over Russian-stemmed tokens plus optional dense embeddings (Gemini), fused with RRF.
// The engine filter is applied before ranking, so another engine's manual can never be returned.
package rag

import (
	"bufio"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"os"
	"regexp"
	"sort"
	"strings"
)

type Manual struct {
	DocID   string   `json:"doc_id"`
	File    string   `json:"file"`
	Manual  string   `json:"manual"`
	Short   string   `json:"short"`
	Title   string   `json:"title"`
	DocType string   `json:"doc_type"`
	Engines []string `json:"engines"`
	Pages   int      `json:"pages"`
	Note    string   `json:"note"`
}

type Chunk struct {
	ID      string `json:"id"`
	DocID   string `json:"doc_id"`
	Page    int    `json:"page"`
	Section string `json:"section"`
	Text    string `json:"text"`
}

type Hit struct {
	Chunk Chunk
	Score float64
}

type Index struct {
	Manuals  map[string]Manual
	order    []string
	chunks   []Chunk
	tokens   [][]string
	tf       []map[string]int
	df       map[string]int
	avgLen   float64
	pages    map[string]string // "doc:page" → text of all chunks on that page
	vectors  [][]float32       // aligned with chunks; nil when embeddings are unavailable
	embedder Embedder
}

// Embedder turns a query into a unit vector compatible with the stored document vectors.
type Embedder interface {
	EmbedQuery(ctx context.Context, text string) ([]float32, error)
}

func LoadManuals(path string) ([]Manual, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var ms []Manual
	return ms, json.Unmarshal(raw, &ms)
}

func Load(manualsPath, chunksPath string) (*Index, error) {
	ms, err := LoadManuals(manualsPath)
	if err != nil {
		return nil, fmt.Errorf("manuals config: %w", err)
	}
	idx := &Index{Manuals: map[string]Manual{}, df: map[string]int{}, pages: map[string]string{}}
	for _, m := range ms {
		idx.Manuals[m.DocID] = m
		idx.order = append(idx.order, m.DocID)
	}
	f, err := os.Open(chunksPath)
	if err != nil {
		return nil, fmt.Errorf("chunks: %w (run `make index`)", err)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<22)
	total := 0
	for sc.Scan() {
		var c Chunk
		if err := json.Unmarshal(sc.Bytes(), &c); err != nil {
			return nil, err
		}
		toks := Tokenize(c.Section + " " + c.Section + " " + c.Text) // section counted twice: light title boost
		tf := map[string]int{}
		for _, t := range toks {
			tf[t]++
		}
		for t := range tf {
			idx.df[t]++
		}
		key := fmt.Sprintf("%s:%d", c.DocID, c.Page)
		idx.pages[key] += c.Text + "\n"
		idx.chunks = append(idx.chunks, c)
		idx.tokens = append(idx.tokens, toks)
		idx.tf = append(idx.tf, tf)
		total += len(toks)
	}
	if len(idx.chunks) == 0 {
		return nil, fmt.Errorf("no chunks in %s", chunksPath)
	}
	idx.avgLen = float64(total) / float64(len(idx.chunks))
	return idx, sc.Err()
}

// AttachEmbeddings loads index/embeddings.bin (+ .ids.json) produced by cmd/embed.
func (idx *Index) AttachEmbeddings(path string, e Embedder) error {
	ids, err := os.ReadFile(path + ".ids.json")
	if err != nil {
		return err
	}
	var order []string
	if err := json.Unmarshal(ids, &order); err != nil {
		return err
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	var dim int32
	if err := binary.Read(f, binary.LittleEndian, &dim); err != nil {
		return err
	}
	byID := map[string][]float32{}
	r := bufio.NewReader(f)
	for _, id := range order {
		v := make([]float32, dim)
		if err := binary.Read(r, binary.LittleEndian, v); err != nil {
			return err
		}
		byID[id] = v
	}
	vecs := make([][]float32, len(idx.chunks))
	missing := 0
	for i, c := range idx.chunks {
		if v, ok := byID[c.ID]; ok {
			vecs[i] = v
		} else {
			missing++
		}
	}
	if missing > len(idx.chunks)/10 {
		return fmt.Errorf("embeddings are stale: %d of %d chunks missing (run `make embed`)", missing, len(idx.chunks))
	}
	idx.vectors = vecs
	idx.embedder = e
	return nil
}

// PageText returns the text of a whole PDF page (citations are page-level).
func (idx *Index) PageText(docID string, page int) string {
	return idx.pages[fmt.Sprintf("%s:%d", docID, page)]
}

func (idx *Index) HasDense() bool { return idx.vectors != nil && idx.embedder != nil }
func (idx *Index) Size() int      { return len(idx.chunks) }

// DocsForEngine returns doc_ids whose manuals cover the engine model.
func (idx *Index) DocsForEngine(engine string) []string {
	var out []string
	for _, id := range idx.order {
		for _, e := range idx.Manuals[id].Engines {
			if e == engine {
				out = append(out, id)
			}
		}
	}
	return out
}

func (idx *Index) Chunk(id string) (Chunk, bool) {
	for _, c := range idx.chunks {
		if c.ID == id {
			return c, true
		}
	}
	return Chunk{}, false
}

var numericQuery = regexp.MustCompile(`(?i)момент|зазор|давлен|температур|сколько|какой|какая|какое|каков|норм|величин|размер|объем|объём|емкост|ёмкост|прогиб|натяжен|расход|частот|оборот|диаметр|допуск|предел`)

func (idx *Index) bm25(query []string, allowed map[string]bool) map[int]float64 {
	const k1, b = 1.4, 0.75
	n := float64(len(idx.chunks))
	scores := map[int]float64{}
	seen := map[string]bool{}
	for _, q := range query {
		if seen[q] {
			continue
		}
		seen[q] = true
		df := float64(idx.df[q])
		if df == 0 {
			continue
		}
		idf := math.Log(1 + (n-df+0.5)/(df+0.5))
		for i, tf := range idx.tf {
			if !allowed[idx.chunks[i].DocID] {
				continue
			}
			f := float64(tf[q])
			if f == 0 {
				continue
			}
			dl := float64(len(idx.tokens[i]))
			scores[i] += idf * f * (k1 + 1) / (f + k1*(1-b+b*dl/idx.avgLen))
		}
	}
	return scores
}

// RegimeRe marks fragments that apply only to engine run-in, bench testing or long-term storage,
// not to a vehicle in service. Exported so the answer checker uses the same definition.
var RegimeRe = regexp.MustCompile(`(?i)обкатк|испытани[яейю]\s+двигател|обкатке\s+и\s+испытани|стенд|аварийн\p{L}*\s+защит|длительн\p{L}*\s+хранени|консерваци|расконсерв`)

var unitRe = regexp.MustCompile(`(?i)\d[\d,.\s…-]*\s*(н\s*[·*.⋅]?\s*м|кгс|мм|кпа|мпа|°|л\b|об/мин|bar|бар)`)

// Search returns the top-k chunks from the allowed documents.
func (idx *Index) Search(ctx context.Context, query string, docIDs []string, k int) []Hit {
	allowed := map[string]bool{}
	for _, d := range docIDs {
		allowed[d] = true
	}
	qt := Tokenize(query)
	bm := idx.bm25(qt, allowed)

	rank := func(scores map[int]float64) []int {
		ids := make([]int, 0, len(scores))
		for i := range scores {
			ids = append(ids, i)
		}
		sort.Slice(ids, func(a, b int) bool { return scores[ids[a]] > scores[ids[b]] })
		if len(ids) > 60 {
			ids = ids[:60]
		}
		return ids
	}
	lists := [][]int{rank(bm)}

	if idx.HasDense() {
		if qv, err := idx.embedder.EmbedQuery(ctx, query); err == nil {
			dense := map[int]float64{}
			for i, v := range idx.vectors {
				if v == nil || !allowed[idx.chunks[i].DocID] {
					continue
				}
				dense[i] = dot(qv, v)
			}
			lists = append(lists, rank(dense))
		} else {
			log.Printf("dense query embedding failed, BM25 only: %v", err)
		}
	}

	// Reciprocal rank fusion.
	fused := map[int]float64{}
	for _, l := range lists {
		for r, i := range l {
			fused[i] += 1 / (60 + float64(r+1))
		}
	}
	wantsNumber := numericQuery.MatchString(query)
	wantsRegime := RegimeRe.MatchString(query)
	for i := range fused {
		c := idx.chunks[i]
		if wantsNumber && unitRe.MatchString(c.Text) {
			fused[i] *= 1.15
		}
		// Run-in / bench / storage values are not service norms: rank them lower unless asked for.
		if !wantsRegime && RegimeRe.MatchString(c.Section+" "+c.Text) {
			fused[i] *= 0.5
		}
	}
	order := rank(fused)
	if len(order) > k {
		order = order[:k]
	}
	hits := make([]Hit, 0, len(order))
	for _, i := range order {
		hits = append(hits, Hit{Chunk: idx.chunks[i], Score: fused[i]})
	}
	return hits
}

func dot(a, b []float32) float64 {
	var s float64
	for i := range a {
		if i < len(b) {
			s += float64(a[i]) * float64(b[i])
		}
	}
	return s
}

// Cite renders the short human citation used in chips and tickets.
func (idx *Index) Cite(c Chunk) string {
	m := idx.Manuals[c.DocID]
	return fmt.Sprintf("%s, стр. %d", m.Short, c.Page)
}

func (idx *Index) ManualName(docID string) string { return idx.Manuals[docID].Manual }

func ContainsFold(s, sub string) bool {
	return strings.Contains(strings.ToLower(s), strings.ToLower(sub))
}

// PageHit is one page of a manual that matches a text search.
type PageHit struct {
	Page    int    `json:"page"`
	Section string `json:"section"`
	Snippet string `json:"snippet"`
	Matches int    `json:"matches"`
}

// SearchDoc finds pages of one manual containing the query: exact (case-insensitive) phrase first,
// then pages that contain every stemmed query word. Results are in page order.
func (idx *Index) SearchDoc(docID, query string, limit int) []PageHit {
	q := strings.ToLower(strings.TrimSpace(query))
	if q == "" {
		return nil
	}
	type page struct {
		text, section string
	}
	pages := map[int]*page{}
	var order []int
	for _, c := range idx.chunks {
		if c.DocID != docID {
			continue
		}
		p, ok := pages[c.Page]
		if !ok {
			p = &page{section: c.Section}
			pages[c.Page] = p
			order = append(order, c.Page)
		}
		p.text += c.Text + " "
	}
	sort.Ints(order)
	words := Tokenize(q)
	snippet := func(text string, at, n int) string {
		r := []rune(text)
		// at is a rune offset
		from, to := at-70, at+n+110
		if from < 0 {
			from = 0
		}
		if to > len(r) {
			to = len(r)
		}
		s := strings.TrimSpace(string(r[from:to]))
		if from > 0 {
			s = "…" + s
		}
		if to < len(r) {
			s += "…"
		}
		return s
	}
	var out []PageHit
	for _, n := range order {
		p := pages[n]
		low := strings.ToLower(p.text)
		if i := strings.Index(low, q); i >= 0 {
			out = append(out, PageHit{Page: n, Section: p.section, Snippet: snippet(p.text, len([]rune(low[:i])), len([]rune(q))), Matches: strings.Count(low, q)})
		} else if len(words) > 1 {
			toks := map[string]bool{}
			for _, t := range Tokenize(p.text) {
				toks[t] = true
			}
			all := true
			for _, w := range words {
				if !toks[w] {
					all = false
					break
				}
			}
			if all {
				out = append(out, PageHit{Page: n, Section: p.section, Snippet: snippet(p.text, 0, 0), Matches: 1})
			}
		}
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out
}
