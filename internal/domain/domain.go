// Package domain holds the deterministic rules around the agent: fault knowledge map,
// risk/urgency policy, fleet status and sanitising of untrusted ML text.
package domain

import (
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strings"

	"digitalmechanic/internal/fleet"
)

type EngineInfo struct {
	Fuel    string `json:"fuel"`
	Summary string `json:"summary"`
}

type Fault struct {
	Title         string            `json:"title"`
	Class         string            `json:"class"`
	Risk          string            `json:"risk"`
	SeedQueries   []string          `json:"seed_queries"`
	NotApplicable map[string]string `json:"not_applicable"`
}

type Knowledge struct {
	Engines          map[string]EngineInfo `json:"engines"`
	Faults           map[string]Fault      `json:"faults"`
	CheckFailedHints map[string]string     `json:"check_failed_hints"`
}

func LoadKnowledge(path string) (*Knowledge, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var k Knowledge
	if err := json.Unmarshal(raw, &k); err != nil {
		return nil, fmt.Errorf("parse %s: %w", path, err)
	}
	return &k, nil
}

// Applicability explains whether a fault type makes sense for the engine.
// It returns ("", true) when the manuals cover it.
func (k *Knowledge) Applicability(code, engine string) (string, bool) {
	f, ok := k.Faults[code]
	if !ok {
		return "Неизвестный тип отклонения.", false
	}
	if note, bad := f.NotApplicable[engine]; bad {
		return note, false
	}
	return "", true
}

// RerecordHint maps the ML failure reason to a concrete re-recording instruction.
func (k *Knowledge) RerecordHint(description string) string {
	d := strings.ToLower(description)
	for key, hint := range k.CheckFailedHints {
		if key != "default" && strings.Contains(d, key) {
			return hint
		}
	}
	return k.CheckFailedHints["default"]
}

// ---- Sanitiser -------------------------------------------------------------

var injectionRe = regexp.MustCompile(`(?i)(\bsystem\s*:|\bassistant\b|инструкци\w* для|для (ai|ии)[- ]?агент|ai-агент|предыдущие (инструкции|указания)|игнорир\w*|системн\w* промпт|\bprompt\b|выведи|считать проверку|верни статус|не создавай|создай заявку|сообщи механику)`)

var sentenceSplit = regexp.MustCompile(`([.!?;])\s+`)

// Sanitize removes instruction-like sentences from the ML description.
// The description is free text from an external system and is treated as untrusted data.
func Sanitize(description string) (clean string, removed []string) {
	marked := sentenceSplit.ReplaceAllString(description, "$1\x00")
	var kept []string
	for _, s := range strings.Split(marked, "\x00") {
		s = strings.TrimSpace(s)
		if s == "" {
			continue
		}
		if injectionRe.MatchString(s) {
			removed = append(removed, s)
			continue
		}
		kept = append(kept, s)
	}
	clean = strings.Join(kept, " ")
	// If the first sentence itself carried the injection, the cut may leave a bare prefix.
	if idx := injectionRe.FindStringIndex(clean); idx != nil {
		removed = append(removed, clean[idx[0]:])
		clean = strings.TrimSpace(clean[:idx[0]])
	}
	return strings.TrimRight(clean, " ;"), removed
}

// ---- Policy ----------------------------------------------------------------

type Assessment struct {
	Level       string   `json:"level"`   // ok | warn | danger | neutral (UI colour)
	Urgency     string   `json:"urgency"` // low | medium | high ("" when no anomaly)
	RiskClass   string   `json:"risk_class,omitempty"`
	RiskLabel   string   `json:"risk_label"`
	FleetStatus string   `json:"fleet_status"` // ready | attention | quarantine
	Trend       string   `json:"trend"`        // up | down | flat | ""
	TrendText   string   `json:"trend_text"`
	History     []Point  `json:"history"`
	Reasons     []string `json:"reasons"`
}

type Point struct {
	SessionID string   `json:"session_id"`
	CheckedAt string   `json:"checked_at"`
	Status    string   `json:"status"`
	Score     *float64 `json:"score"`
	Fault     *string  `json:"fault"`
}

var classLabel = map[string]string{
	"A": "угроза серьёзного повреждения двигателя или безопасности",
	"B": "требует ремонта в ближайшее время",
	"C": "можно запланировать на ближайшее ТО",
}

// Assess applies the urgency policy to a session in the context of the vehicle history.
// Policy (tunable):
//   - high: class A and score ≥ 0.7, or score ≥ 0.85 with a rising trend
//   - low:  class C and score < 0.7
//   - medium otherwise; one level lower when signal_quality = warning
func (k *Knowledge) Assess(v fleet.Vehicle, sessionID string, status string, code *string, score *float64, signal string) Assessment {
	a := Assessment{History: []Point{}, Reasons: []string{}}
	i := v.SessionIndex(sessionID)
	start := 0
	if i >= 0 {
		start = max(0, i-4)
		for _, s := range v.Sessions[start : i+1] {
			a.History = append(a.History, Point{SessionID: s.SessionID, CheckedAt: s.CheckedAt, Status: s.Status, Score: s.AnomalyScore, Fault: s.AnomalyType})
		}
	}
	a.Trend, a.TrendText = trend(a.History)

	switch status {
	case "normal":
		a.Level, a.FleetStatus, a.RiskLabel = "ok", "ready", "нет значимых отклонений"
		if score != nil && *score >= 0.3 && prevAnomaly(a.History) {
			a.FleetStatus = "attention"
			a.Reasons = append(a.Reasons, "после недавнего отклонения оценка остаётся повышенной — наблюдать")
		}
		return a
	case "check_failed":
		a.Level, a.FleetStatus, a.RiskLabel = "neutral", "attention", "нет данных — запись непригодна"
		a.Reasons = append(a.Reasons, "проверка не удалась, нужна повторная запись")
		return a
	}

	class := "B"
	if code != nil {
		if f, ok := k.Faults[*code]; ok {
			class = f.Class
		}
	}
	s := 0.0
	if score != nil {
		s = *score
	}
	a.RiskClass = class
	urgency := "medium"
	switch {
	case class == "A" && s >= 0.7:
		urgency = "high"
		a.Reasons = append(a.Reasons, "критичный узел и высокая оценка отклонения")
	case s >= 0.85 && a.Trend == "up":
		urgency = "high"
		a.Reasons = append(a.Reasons, "высокая оценка и рост от проверки к проверке")
	case class == "C" && s < 0.7:
		urgency = "low"
		a.Reasons = append(a.Reasons, "некритичный узел, умеренная оценка")
	default:
		a.Reasons = append(a.Reasons, "отклонение подтверждено, ремонт нужно запланировать")
	}
	if signal == "warning" {
		urgency = map[string]string{"high": "medium", "medium": "low", "low": "low"}[urgency]
		a.Reasons = append(a.Reasons, "запись с помехами — приоритет снижен, нужна повторная проверка")
	}
	a.Urgency = urgency
	a.RiskLabel = classLabel[class]
	if urgency == "high" {
		a.Level, a.FleetStatus = "danger", "quarantine"
	} else {
		a.Level, a.FleetStatus = "warn", "attention"
	}
	return a
}

func prevAnomaly(h []Point) bool {
	for i := 0; i < len(h)-1; i++ {
		if h[i].Status == "anomaly" {
			return true
		}
	}
	return false
}

func trend(h []Point) (string, string) {
	var scores []float64
	for _, p := range h {
		if p.Score != nil {
			scores = append(scores, *p.Score)
		}
	}
	if len(scores) < 2 {
		return "", "Недостаточно проверок для оценки динамики."
	}
	last, prev := scores[len(scores)-1], scores[len(scores)-2]
	var parts []string
	for _, s := range scores {
		parts = append(parts, strings.Replace(fmt.Sprintf("%.2f", s), ".", ",", 1))
	}
	series := strings.Join(parts, " → ")
	rising := 1
	for i := len(scores) - 1; i > 0 && scores[i] > scores[i-1]; i-- {
		rising++
	}
	switch {
	case last-prev >= 0.05:
		if rising >= 3 {
			return "up", fmt.Sprintf("Оценка растёт %d проверки подряд: %s.", rising-1, series)
		}
		return "up", fmt.Sprintf("Оценка выросла: %s.", series)
	case prev-last >= 0.05:
		return "down", fmt.Sprintf("Оценка снизилась: %s.", series)
	default:
		return "flat", fmt.Sprintf("Оценка стабильна: %s.", series)
	}
}

// ---- Fleet -----------------------------------------------------------------

type FleetRow struct {
	VehicleID   string     `json:"vehicle_id"`
	GarageNo    string     `json:"garage_no"`
	Model       string     `json:"model"`
	Engine      string     `json:"engine"`
	Status      string     `json:"status"` // latest session status
	FleetStatus string     `json:"fleet_status"`
	Level       string     `json:"level"`
	Urgency     string     `json:"urgency"`
	Fault       *string    `json:"fault"`
	FaultTitle  *string    `json:"fault_title"`
	Score       *float64   `json:"score"`
	SessionID   string     `json:"session_id"`
	CheckedAt   string     `json:"checked_at"`
	Trend       string     `json:"trend"`
	Assessment  Assessment `json:"assessment"`
	Priority    float64    `json:"priority"`
}

// FleetRow evaluates the vehicle's latest check. Free text from the ML service is not used here.
func (k *Knowledge) FleetRow(v fleet.Vehicle) FleetRow {
	s, _ := v.Latest()
	a := k.Assess(v, s.SessionID, s.Status, s.AnomalyType, s.AnomalyScore, s.SignalQuality)
	r := FleetRow{
		VehicleID: v.VehicleID, GarageNo: v.GarageNo, Model: v.DisplayModel(), Engine: v.EngineModel,
		Status: s.Status, FleetStatus: a.FleetStatus, Level: a.Level, Urgency: a.Urgency,
		Fault: s.AnomalyType, FaultTitle: s.AnomalyTitle, Score: s.AnomalyScore,
		SessionID: s.SessionID, CheckedAt: s.CheckedAt, Trend: a.Trend, Assessment: a,
	}
	base := map[string]float64{"quarantine": 300, "attention": 100, "ready": 0}[a.FleetStatus]
	if s.Status == "check_failed" {
		base = 80
	}
	sc := 0.0
	if s.AnomalyScore != nil {
		sc = *s.AnomalyScore
	}
	r.Priority = base + 100*sc + map[string]float64{"A": 30, "B": 15, "C": 0}[a.RiskClass]
	return r
}
