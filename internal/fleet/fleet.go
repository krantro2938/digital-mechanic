// Package fleet is the vehicle registry. Today it reads the customer's vehicles.json;
// in production it would be backed by the fleet management system.
package fleet

import (
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strings"
)

type Session struct {
	SessionID     string   `json:"session_id"`
	CheckedAt     string   `json:"checked_at"`
	VehicleID     string   `json:"vehicle_id"`
	Status        string   `json:"status"`
	AnomalyType   *string  `json:"anomaly_type"`
	AnomalyTitle  *string  `json:"anomaly_title"`
	AnomalyScore  *float64 `json:"anomaly_score"`
	Confidence    *float64 `json:"confidence"`
	SignalQuality string   `json:"signal_quality"`
	Description   string   `json:"description"`
	ModelVersion  string   `json:"model_version"`
}

type Vehicle struct {
	VehicleID   string    `json:"vehicle_id"`
	GarageNo    string    `json:"garage_no"`
	Make        string    `json:"make"`
	Model       *string   `json:"model"`
	VehicleType string    `json:"vehicle_type"`
	EngineModel string    `json:"engine_model"`
	Fuel        string    `json:"fuel"`
	Sessions    []Session `json:"sessions"`
}

// DisplayModel returns "МАЗ-5337" or just the make when the model is unknown.
func (v Vehicle) DisplayModel() string {
	if v.Model != nil && *v.Model != "" {
		return *v.Model
	}
	return v.Make
}

type Repository struct {
	vehicles []Vehicle
	byID     map[string]int
}

func Load(path string) (*Repository, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read vehicles: %w", err)
	}
	var doc struct {
		Vehicles []Vehicle `json:"vehicles"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("parse vehicles: %w", err)
	}
	r := &Repository{vehicles: doc.Vehicles, byID: map[string]int{}}
	for i, v := range doc.Vehicles {
		sort.SliceStable(r.vehicles[i].Sessions, func(a, b int) bool {
			return r.vehicles[i].Sessions[a].CheckedAt < r.vehicles[i].Sessions[b].CheckedAt
		})
		r.byID[v.VehicleID] = i
	}
	return r, nil
}

func (r *Repository) List() []Vehicle { return r.vehicles }

func (r *Repository) Get(id string) (Vehicle, bool) {
	i, ok := r.byID[NormalizePlate(id)]
	if !ok {
		return Vehicle{}, false
	}
	return r.vehicles[i], true
}

// SessionIndex returns the position of the session within the vehicle history, or -1.
func (v Vehicle) SessionIndex(sessionID string) int {
	for i, s := range v.Sessions {
		if s.SessionID == sessionID {
			return i
		}
	}
	return -1
}

func (v Vehicle) Latest() (Session, bool) {
	if len(v.Sessions) == 0 {
		return Session{}, false
	}
	return v.Sessions[len(v.Sessions)-1], true
}

var cyrToLat = map[rune]rune{
	'А': 'A', 'В': 'B', 'Е': 'E', 'К': 'K', 'М': 'M', 'Н': 'H', 'О': 'O', 'Р': 'P', 'С': 'C', 'Т': 'T', 'У': 'Y', 'Х': 'X',
}

// NormalizePlate maps a plate typed in Cyrillic or lower case to the Latin form used by the ML service.
func NormalizePlate(s string) string {
	s = strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(s), " ", ""))
	var b strings.Builder
	for _, r := range s {
		if l, ok := cyrToLat[r]; ok {
			r = l
		}
		b.WriteRune(r)
	}
	return b.String()
}
