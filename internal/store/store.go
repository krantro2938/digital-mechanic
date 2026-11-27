// Package store persists what the external services don't keep for us:
// tickets created in ТОиР (the mock has no list endpoint) and the diagnosis log per vehicle.
// A JSON file is enough for the prototype; the interface maps 1:1 to a SQL table later.
package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"digitalmechanic/internal/clients"
)

type Ticket struct {
	TicketID  string                `json:"ticket_id"`
	CreatedAt time.Time             `json:"created_at"`
	Request   clients.TicketRequest `json:"request"`
}

type DiagnosisEvent struct {
	At        time.Time `json:"at"`
	VehicleID string    `json:"vehicle_id"`
	SessionID string    `json:"session_id"`
	Status    string    `json:"status"`
	Injection bool      `json:"injection_detected"`
}

type state struct {
	Tickets   []Ticket         `json:"tickets"`
	Diagnoses []DiagnosisEvent `json:"diagnoses"`
}

type Store struct {
	mu   sync.Mutex
	path string
	s    state
}

func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	st := &Store{path: filepath.Join(dir, "store.json")}
	if raw, err := os.ReadFile(st.path); err == nil {
		_ = json.Unmarshal(raw, &st.s)
	}
	return st, nil
}

func (s *Store) save() error {
	raw, err := json.MarshalIndent(s.s, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *Store) AddTicket(t Ticket) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.s.Tickets = append(s.s.Tickets, t)
	return s.save()
}

func (s *Store) LogDiagnosis(e DiagnosisEvent) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.s.Diagnoses = append(s.s.Diagnoses, e)
	_ = s.save()
}

// Tickets returns the vehicle's tickets, newest first ("" = all vehicles).
func (s *Store) Tickets(vehicleID string) []Ticket {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []Ticket{}
	for _, t := range s.s.Tickets {
		if vehicleID == "" || t.Request.VehicleID == vehicleID {
			out = append(out, t)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}
