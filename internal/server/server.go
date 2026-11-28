// Package server exposes the REST + SSE API and serves the built web app.
package server

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"digitalmechanic/internal/agent"
	"digitalmechanic/internal/config"
	"digitalmechanic/internal/domain"
	"digitalmechanic/internal/fleet"
	"digitalmechanic/internal/rag"
)

type Server struct {
	cfg       config.Config
	agent     *agent.Agent
	web       fs.FS
	pages     sync.Mutex
	pageLocks map[string]*sync.Mutex
	renders   chan struct{} // limits concurrent pdftoppm processes
	instance  string        // changes on every start; the browser drops saved chats from an older instance
}

func New(cfg config.Config, a *agent.Agent, web fs.FS) *Server {
	return &Server{cfg: cfg, agent: a, web: web, renders: make(chan struct{}, 4), instance: strconv.FormatInt(time.Now().UnixNano(), 36)}
}

func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", s.health)
	mux.HandleFunc("GET /api/instance", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, 200, map[string]string{"instance": s.instance})
	})
	mux.HandleFunc("GET /api/vehicles", s.vehicles)
	mux.HandleFunc("GET /api/vehicles/{id}", s.vehicle)
	mux.HandleFunc("GET /api/fleet", s.fleet)
	mux.HandleFunc("GET /api/tickets", s.tickets)
	mux.HandleFunc("GET /api/manuals", s.manuals)
	mux.HandleFunc("GET /api/chunks/{id}", s.chunk)
	mux.HandleFunc("GET /api/manuals/{doc}/search", s.searchDoc)
	mux.HandleFunc("POST /api/chat", s.chat)
	mux.HandleFunc("GET /api/pages/{doc}/{page}", s.page)
	mux.HandleFunc("GET /manuals/{doc}", s.pdf)
	mux.Handle("/", s.spa())
	return logRequests(mux)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
	defer cancel()
	writeJSON(w, 200, map[string]any{
		"services":     s.agent.Services.Health(ctx),
		"llm":          s.agent.LLM.Providers(),
		"index_chunks": s.agent.Index.Size(),
		"dense_search": s.agent.Index.HasDense(),
		// Where the services are, as configured in .env (MOCK_ML_URL, MOCK_TOIR_URL).
		"endpoints": map[string]string{"ml": s.cfg.MockMLURL, "toir": s.cfg.MockToirURL},
		// "cited": only pages the agent has cited can be viewed (public stand).
		"manual_access": s.cfg.ManualAccess,
	})
}

type vehicleSummary struct {
	VehicleID   string   `json:"vehicle_id"`
	GarageNo    string   `json:"garage_no"`
	Make        string   `json:"make"`
	Model       string   `json:"model"`
	VehicleType string   `json:"vehicle_type"`
	Engine      string   `json:"engine"`
	Fuel        string   `json:"fuel"`
	Latest      any      `json:"latest"`
	FleetStatus string   `json:"fleet_status"`
	Level       string   `json:"level"`
	Sessions    []string `json:"sessions"`
}

func (s *Server) summary(v fleet.Vehicle) vehicleSummary {
	row := s.agent.Knowledge.FleetRow(v)
	var ids []string
	for _, x := range v.Sessions {
		ids = append(ids, x.SessionID)
	}
	return vehicleSummary{
		VehicleID: v.VehicleID, GarageNo: v.GarageNo, Make: v.Make, Model: v.DisplayModel(), VehicleType: v.VehicleType,
		Engine: v.EngineModel, Fuel: v.Fuel, FleetStatus: row.FleetStatus, Level: row.Level, Sessions: ids,
		Latest: map[string]any{"session_id": row.SessionID, "status": row.Status, "checked_at": row.CheckedAt, "fault": row.Fault, "fault_title": row.FaultTitle, "score": row.Score},
	}
}

func (s *Server) vehicles(w http.ResponseWriter, r *http.Request) {
	out := []vehicleSummary{}
	for _, v := range s.agent.Fleet.List() {
		out = append(out, s.summary(v))
	}
	writeJSON(w, 200, out)
}

func (s *Server) vehicle(w http.ResponseWriter, r *http.Request) {
	v, ok := s.agent.Fleet.Get(r.PathValue("id"))
	if !ok {
		writeJSON(w, 404, map[string]string{"error": "vehicle not found"})
		return
	}
	type sess struct {
		fleet.Session
		Level   string `json:"level"`
		Urgency string `json:"urgency"`
	}
	sessions := []sess{}
	for _, x := range v.Sessions {
		a := s.agent.Knowledge.Assess(v, x.SessionID, x.Status, x.AnomalyType, x.AnomalyScore, x.SignalQuality)
		x.Description, _ = domain.Sanitize(x.Description)
		sessions = append(sessions, sess{Session: x, Level: a.Level, Urgency: a.Urgency})
	}
	latest, _ := v.Latest()
	writeJSON(w, 200, map[string]any{
		"vehicle":    s.summary(v),
		"sessions":   sessions,
		"assessment": s.agent.Knowledge.Assess(v, latest.SessionID, latest.Status, latest.AnomalyType, latest.AnomalyScore, latest.SignalQuality),
		"tickets":    s.agent.Store.Tickets(v.VehicleID),
	})
}

func (s *Server) fleet(w http.ResponseWriter, r *http.Request) {
	counts := map[string]int{"ready": 0, "attention": 0, "quarantine": 0}
	byEngine := map[string]map[string]int{}
	var rows []any
	type ranked struct {
		p   float64
		row any
	}
	var rs []ranked
	for _, v := range s.agent.Fleet.List() {
		row := s.agent.Knowledge.FleetRow(v)
		counts[row.FleetStatus]++
		if byEngine[row.Engine] == nil {
			byEngine[row.Engine] = map[string]int{}
		}
		byEngine[row.Engine][row.FleetStatus]++
		tickets := s.agent.Store.Tickets(v.VehicleID)
		var lastTicket any
		if len(tickets) > 0 {
			lastTicket = tickets[0].TicketID
		}
		rs = append(rs, ranked{row.Priority, map[string]any{"row": row, "last_ticket": lastTicket}})
	}
	sort.SliceStable(rs, func(i, j int) bool { return rs[i].p > rs[j].p })
	for _, x := range rs {
		rows = append(rows, x.row)
	}
	writeJSON(w, 200, map[string]any{"counts": counts, "by_engine": byEngine, "rows": rows, "total": len(rows)})
}

func (s *Server) tickets(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.agent.Store.Tickets(fleet.NormalizePlate(r.URL.Query().Get("vehicle_id"))))
}

// searchDoc is full-text search inside one manual (the manual viewer's search box).
func (s *Server) searchDoc(w http.ResponseWriter, r *http.Request) {
	doc := r.PathValue("doc")
	if _, ok := s.agent.Index.Manuals[doc]; !ok || s.citedOnly() {
		http.NotFound(w, r)
		return
	}
	hits := s.agent.Index.SearchDoc(doc, r.URL.Query().Get("q"), 200)
	if hits == nil {
		hits = []rag.PageHit{}
	}
	writeJSON(w, 200, hits)
}

// chunk returns one indexed manual fragment (for the source page view).
func (s *Server) chunk(w http.ResponseWriter, r *http.Request) {
	c, ok := s.agent.Index.Chunk(r.PathValue("id"))
	if !ok || (s.citedOnly() && !s.agent.Cited.Has(c.DocID, c.Page)) {
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	writeJSON(w, 200, c)
}

func (s *Server) manuals(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.agent.Index.Manuals)
}

type chatRequest struct {
	ConversationID string `json:"conversation_id"`
	VehicleID      string `json:"vehicle_id"`
	agent.Input
}

func (s *Server) chat(w http.ResponseWriter, r *http.Request) {
	var req chatRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&req); err != nil {
		writeJSON(w, 400, map[string]string{"error": "bad request"})
		return
	}
	req.VehicleID = fleet.NormalizePlate(req.VehicleID)
	if _, ok := s.agent.Fleet.Get(req.VehicleID); !ok || req.ConversationID == "" {
		writeJSON(w, 404, map[string]string{"error": "unknown vehicle or missing conversation_id"})
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, 500, map[string]string{"error": "streaming unsupported"})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	var wmu sync.Mutex
	emit := func(e agent.Event) {
		b, err := json.Marshal(e)
		if err != nil {
			return
		}
		wmu.Lock()
		defer wmu.Unlock()
		fmt.Fprintf(w, "data: %s\n\n", b)
		flusher.Flush()
	}
	ctx, cancel := context.WithTimeout(r.Context(), 3*time.Minute)
	defer cancel()
	conv := s.agent.Conversation(req.ConversationID, req.VehicleID)
	defer func() {
		if rec := recover(); rec != nil {
			log.Printf("panic in chat: %v", rec)
			emit(agent.Event{Type: "error", Data: map[string]string{"text": "Внутренняя ошибка. Повторите запрос."}})
			emit(agent.Event{Type: "done", Data: map[string]any{}})
		}
	}()
	s.agent.Handle(ctx, conv, req.Input, emit)
}

// page renders one PDF page to PNG (cached) for the citation viewer.
func (s *Server) page(w http.ResponseWriter, r *http.Request) {
	doc := r.PathValue("doc")
	m, ok := s.agent.Index.Manuals[doc]
	n, err := strconv.Atoi(strings.TrimSuffix(r.PathValue("page"), ".png"))
	if !ok || err != nil || n < 1 || n > m.Pages || (s.citedOnly() && !s.agent.Cited.Has(doc, n)) {
		http.NotFound(w, r)
		return
	}
	thumb := r.URL.Query().Get("size") == "thumb"
	cacheDir := filepath.Join(s.cfg.DataDir, "pages")
	base := filepath.Join(cacheDir, fmt.Sprintf("%s_%04d", doc, n))
	if thumb {
		base += "_t"
	} else if _, err := os.Stat(base + ".png"); err == nil { // rendered by an older version
		w.Header().Set("Cache-Control", "public, max-age=86400")
		http.ServeFile(w, r, base+".png")
		return
	}
	out := base + ".jpg"
	if _, err := os.Stat(out); err != nil {
		mu := s.pageLock(base)
		mu.Lock()
		if _, err := os.Stat(out); err != nil {
			s.renders <- struct{}{} // at most a few pdftoppm processes at once
			_ = os.MkdirAll(cacheDir, 0o755)
			args := []string{"-jpeg", "-jpegopt", "quality=82", "-f", strconv.Itoa(n), "-l", strconv.Itoa(n), "-singlefile"}
			if thumb {
				args = append(args, "-scale-to", "200")
			} else {
				args = append(args, "-r", "110")
			}
			src := filepath.Join(s.cfg.ManualsDir, m.File)
			b, err := exec.CommandContext(r.Context(), "pdftoppm", append(args, src, base)...).CombinedOutput()
			<-s.renders
			if err != nil {
				mu.Unlock()
				log.Printf("pdftoppm %s p%d: %v %s", doc, n, err, b)
				http.Error(w, "page render unavailable", http.StatusServiceUnavailable)
				return
			}
		}
		mu.Unlock()
	}
	w.Header().Set("Cache-Control", "public, max-age=86400")
	http.ServeFile(w, r, out)
}

// pageLock returns the mutex for one rendered file, so different pages render in parallel.
func (s *Server) pageLock(key string) *sync.Mutex {
	s.pages.Lock()
	defer s.pages.Unlock()
	if s.pageLocks == nil {
		s.pageLocks = map[string]*sync.Mutex{}
	}
	mu, ok := s.pageLocks[key]
	if !ok {
		mu = &sync.Mutex{}
		s.pageLocks[key] = mu
	}
	return mu
}

func (s *Server) pdf(w http.ResponseWriter, r *http.Request) {
	m, ok := s.agent.Index.Manuals[r.PathValue("doc")]
	if !ok || s.citedOnly() {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/pdf")
	http.ServeFile(w, r, filepath.Join(s.cfg.ManualsDir, m.File))
}

func (s *Server) spa() http.Handler {
	files := http.FileServer(http.FS(s.web))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, "/")
		if p != "" {
			if _, err := fs.Stat(s.web, p); err == nil {
				if strings.HasPrefix(p, "assets/") {
					w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
				}
				files.ServeHTTP(w, r)
				return
			}
		}
		// Client-side routes fall back to index.html.
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFileFS(w, r, s.web, "index.html")
	})
}

func logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		next.ServeHTTP(w, r)
		if strings.HasPrefix(r.URL.Path, "/api/") {
			log.Printf("%s %s %s", r.Method, r.URL.Path, time.Since(start).Round(time.Millisecond))
		}
	})
}

// citedOnly reports whether the manuals are limited to cited pages (MANUAL_ACCESS=cited).
func (s *Server) citedOnly() bool { return s.cfg.ManualAccess == "cited" }
