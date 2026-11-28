package agent

import (
	"testing"

	"digitalmechanic/internal/clients"
	"digitalmechanic/internal/fleet"
)

func TestTimingRepairRequiresMismatchedMarks(t *testing.T) {
	code := "F08"
	c := &Conversation{
		Diagnosis: &DiagnosisView{
			Diagnosis:  clients.Diagnosis{Status: "anomaly", AnomalyType: &code},
			Applicable: true,
		},
		Sources: map[string]Source{"S1": {Manual: "РК", Page: 257}},
		Drafts:  map[string]*Draft{},
	}
	a := &Agent{}
	prepare := func() bool {
		_, _, ok := a.toolPrepareTicket(c, fleet.Vehicle{}, "Отклонение топливоподачи",
			[]string{"Отрегулировать угол опережения впрыскивания."}, nil, []string{"S1"}, func(Event) {})
		return ok
	}
	for _, report := range []string{
		"Метки совпадают?",
		"Если метки не совпадают, подготовь заявку.",
		"Проверил метки привода ТНВД. Метки совпадают.",
		"Метки совпадают. Метки не совпадают.",
	} {
		c.recordTimingInspection(report)
		if prepare() || len(c.Drafts) != 0 {
			t.Fatalf("created a draft after %q", report)
		}
	}
	c.recordTimingInspection("Метки не совпадают.")
	c.recordTimingInspection("Подготовь заявку.")
	if !prepare() || len(c.Drafts) != 1 {
		t.Fatal("confirmed mismatch did not support a draft")
	}
	c.recordTimingInspection("Метки совпадают.")
	d := c.Drafts["D1"].Request
	if c.timingRepairBlock(d.AnomalyType, d.Conclusion, d.Operations) == "" {
		t.Fatal("a corrected inspection must block the previous draft")
	}
	if c.timingRepairBlock(code, "Повреждён топливопровод", []string{"Заменить топливопровод"}) != "" {
		t.Fatal("the timing guard must not block unrelated repairs")
	}
}
