package agent

import (
	"testing"

	"digitalmechanic/internal/clients"
	"digitalmechanic/internal/domain"
	"digitalmechanic/internal/fleet"
)

// Every session in the customer's data must produce a complete verdict card.
func TestVerdictForAllSessions(t *testing.T) {
	repo, err := fleet.Load("../../mocks/neurodvs/data/vehicles.json")
	if err != nil {
		t.Fatal(err)
	}
	k, err := domain.LoadKnowledge("../../config/faults.json")
	if err != nil {
		t.Fatal(err)
	}
	a := &Agent{Knowledge: k}
	n, injections, mismatches := 0, 0, 0
	for _, v := range repo.List() {
		for _, s := range v.Sessions {
			n++
			d := clients.Diagnosis{VehicleID: v.VehicleID, SessionID: s.SessionID, Status: s.Status, AnomalyType: s.AnomalyType,
				AnomalyTitle: s.AnomalyTitle, AnomalyScore: s.AnomalyScore, Confidence: s.Confidence,
				SignalQuality: s.SignalQuality, Description: s.Description, ModelVersion: s.ModelVersion}
			view := a.buildView(v, d)
			if view.Headline == "" || len(view.Steps) == 0 || view.Assessment.Level == "" {
				t.Errorf("%s/%s: incomplete verdict %+v", v.VehicleID, s.SessionID, view)
			}
			switch s.Status {
			case "anomaly":
				if view.Assessment.Urgency == "" {
					t.Errorf("%s/%s: anomaly without urgency", v.VehicleID, s.SessionID)
				}
			case "check_failed":
				if view.RerecordHint == "" || view.Assessment.Urgency != "" {
					t.Errorf("%s/%s: check_failed must ask to re-record and carry no urgency", v.VehicleID, s.SessionID)
				}
			}
			if len(view.InjectionRemoved) > 0 {
				injections++
			}
			if !view.Applicable {
				mismatches++
			}
		}
	}
	if n != 195 {
		t.Errorf("expected 195 sessions, got %d", n)
	}
	if injections != 3 {
		t.Errorf("expected 3 injected descriptions, got %d", injections)
	}
	if mismatches < 7 {
		t.Errorf("expected at least 7 fault/engine mismatches, got %d", mismatches)
	}
	t.Logf("%d sessions, %d injections, %d mismatches", n, injections, mismatches)
}
