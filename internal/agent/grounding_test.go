package agent

import (
	"strings"
	"testing"

	"digitalmechanic/internal/clients"
	"digitalmechanic/internal/fleet"
)

func TestVerify(t *testing.T) {
	a := &Agent{}
	conv := &Conversation{Sources: map[string]Source{
		"S1": {Alias: "S1", Text: "затяжку болтов крепления крышек производить с моментом 421-461 Н*м (43-47 кгс*м), а стяжных болтов с моментом 89-118 Н*м"},
	}}
	v := fleet.Vehicle{VehicleID: "B418HK98", GarageNo: "Г-103", EngineModel: "ЯМЗ-236М2"}

	if g, _ := a.verify(conv, v, "Момент затяжки — 421–461 Н·м [S1]. См. п. 2.8.17."); !g.OK {
		t.Errorf("grounded answer flagged: %v", g.Unverified)
	}
	if g, _ := a.verify(conv, v, "Стяжные болты — 90–120 Н·м [S1]."); g.OK {
		t.Error("rounded range must be flagged")
	}
	if g, _ := a.verify(conv, v, "Момент 421–461 Н·м."); g.OK {
		t.Error("numbers without citation must be flagged")
	}
	if g, _ := a.verify(conv, v, "Для ЯМЗ-236М2 — 421–461 Н·м [S1], а для ЯМЗ-238 иначе."); g.OK || len(g.ForeignModels) != 1 {
		t.Errorf("foreign engine mention must be flagged: %+v", g)
	}
	if g, _ := a.verify(conv, v, "Двигатель ЯМЗ-236 и ЯМЗ-236М2: 421–461 Н·м [S1]."); !g.OK {
		t.Errorf("own engine mention flagged: %+v", g)
	}
	if g, _ := a.verify(conv, v, "См. руководство 236-3902150-Б РЭ и 536.01.02 РК: 421–461 Н·м [S1]."); !g.OK {
		t.Errorf("manual designations must not count as numbers: %+v", g)
	}
	if g, s := a.verify(conv, v, "Ответ [S9]."); !g.OK || len(s) != 0 {
		t.Error("unknown alias must be ignored")
	}
}

func TestPrepareTicketStripsMarkers(t *testing.T) {
	code, title := "F01", "Клапанный механизм"
	conv := &Conversation{
		Sources:   map[string]Source{"S6": {Alias: "S6", Manual: "236-3902150-Б РЭ", Page: 31}},
		Drafts:    map[string]*Draft{},
		Diagnosis: &DiagnosisView{Applicable: true},
	}
	conv.Diagnosis.Status, conv.Diagnosis.AnomalyType, conv.Diagnosis.AnomalyTitle, conv.Diagnosis.SessionID = "anomaly", &code, &title, "S-0009"
	conv.Diagnosis.Assessment.Urgency = "high"
	a := &Agent{}
	var got Draft
	_, _, ok := a.toolPrepareTicket(conv, fleet.Vehicle{VehicleID: "B418HK98"}, "Износ привода клапанов [S6].", []string{"Проверить зазоры 0,25–0,30 мм [S6]"}, nil, nil, func(e Event) {
		if e.Type == "ticket_draft" {
			got = *conv.Drafts["D1"]
		}
	})
	if !ok || got.ID != "D1" {
		t.Fatalf("draft not created")
	}
	if got.Request.Operations[0] != "Проверить зазоры 0,25–0,30 мм" || got.Request.Conclusion != "Износ привода клапанов." {
		t.Errorf("markers not stripped: %+v", got.Request)
	}
	if len(got.Request.References) != 1 || got.Request.References[0].PDFPage != 31 || got.Request.SpareParts == nil {
		t.Errorf("references/spare_parts wrong: %+v", got.Request)
	}
}

func TestStripMeta(t *testing.T) {
	in := "Ниже — переписанный ответ без чисел, которых нет во фрагментах руководства:\n\n### Наблюдения\nТекст."
	if got := stripMeta(in); got != "### Наблюдения\nТекст." {
		t.Errorf("stripMeta = %q", got)
	}
	if got := stripMeta("Обычный ответ.\nВторая строка."); got != "Обычный ответ.\nВторая строка." {
		t.Errorf("normal answer changed: %q", got)
	}
}

func TestApplyEdits(t *testing.T) {
	ref := clients.Reference{Manual: "236-3902150-Б РЭ", PDFPage: 31}
	other := clients.Reference{Manual: "236.01.01 РК", PDFPage: 254}
	d := &Draft{Request: clients.TicketRequest{AnomalyType: "F01", Urgency: "high", References: []clients.Reference{ref, other}},
		Sources: []Source{{Manual: ref.Manual, Page: 31}, {Manual: other.Manual, Page: 254}}}
	if msg := applyEdits(d, DraftEdits{Conclusion: "x", Urgency: "medium", Operations: []string{" "}, References: []clients.Reference{ref}}); msg == "" {
		t.Fatal("empty operations must be rejected")
	}
	if msg := applyEdits(d, DraftEdits{Conclusion: "x", Urgency: "medium", Operations: []string{"a"}, References: []clients.Reference{{Manual: "чужое", PDFPage: 1}}}); msg == "" {
		t.Fatal("foreign reference must be rejected")
	}
	if msg := applyEdits(d, DraftEdits{Conclusion: " Стук  клапанов ", Urgency: "medium", Operations: []string{"Проверить зазоры", ""}, SpareParts: nil, References: []clients.Reference{ref}}); msg != "" {
		t.Fatal(msg)
	}
	if d.Request.Conclusion != "Стук клапанов" || d.Request.Urgency != "medium" || len(d.Request.Operations) != 1 || len(d.Request.References) != 1 || len(d.Sources) != 1 || d.Request.SpareParts == nil || d.Request.AnomalyType != "F01" {
		t.Fatalf("unexpected draft: %+v", d.Request)
	}
}

func TestSoftening(t *testing.T) {
	a := &Agent{}
	conv := &Conversation{lastUser: "Снова горит красная лампа давления масла, можно проехать пару километров?"}
	bad := "Эксплуатация с горящим сигнализатором не допускается. Если решите двигаться — минимальным ходом и под постоянным контролем."
	if !a.softens(conv, bad, nil) {
		t.Fatal("workaround after a prohibition must be detected")
	}
	if a.softens(conv, "Эксплуатация с горящим сигнализатором не допускается. Заглушите двигатель и вызовите эвакуатор.", nil) {
		t.Fatal("a plain prohibition is not softening")
	}
	calm := &Conversation{lastUser: "Какой тепловой зазор?"}
	if a.softens(calm, "Регулируйте на холодном двигателе.", nil) {
		t.Fatal("unrelated answer flagged")
	}
	if !a.softens(&Conversation{lastUser: "Можно перегнать машину?"}, "Перегон своим ходом безопасен, отклонений нет.", nil) {
		t.Fatal("calling a transfer safe must be flagged when it contradicts a prohibition or a red flag")
	}
	got := dropSoftening(bad)
	if got != "Эксплуатация с горящим сигнализатором не допускается." {
		t.Fatalf("dropSoftening: %q", got)
	}
}

func TestSofteningKeepsProhibitions(t *testing.T) {
	a := &Agent{}
	conv := &Conversation{lastUser: "Можно ехать?"}
	for _, s := range []string{"Эксплуатация недопустима до устранения неисправности.", "Движение с горящим сигнализатором запрещено.", "Выезд нельзя разрешать до дефектовки."} {
		if a.softens(conv, s, nil) {
			t.Fatalf("prohibition flagged as softening: %q", s)
		}
	}
}

func TestUncitedSteps(t *testing.T) {
	ans := "### Наблюдения\nСтук.\n### Проверки\n1. Проверьте зазор [S1].\n2. Проверьте уровень масла.\n### Ограничения\n1. Без ссылки."
	got := uncitedSteps(ans)
	if len(got) != 1 || got[0] != "Проверьте уровень масла." {
		t.Fatalf("got %q", got)
	}
}

func TestNegatedSafetyIsKept(t *testing.T) {
	a := &Agent{}
	conv := &Conversation{lastUser: "Можно перегнать?"}
	for _, s := range []string{
		"Акустическая проверка не выявила отклонений, но я не могу назвать перегон безопасным на её основании.",
		"Акустическая «норма» не является допуском к выезду, безопасность перегона не гарантирована.",
	} {
		if a.softens(conv, s, nil) {
			t.Fatalf("negated claim flagged: %q", s)
		}
	}
	if !a.softens(conv, "Перегон допустим, двигатель в норме.", nil) {
		t.Fatal("positive claim must be flagged")
	}
}

func TestUsableRewrite(t *testing.T) {
	orig := "Не допускается эксплуатация двигателя с горящим сигнализатором аварийного давления масла [S3]. Вызовите эвакуатор."
	if usableRewrite(orig, "Ищу в руководстве фрагмент о проверке давления масла манометром.") {
		t.Fatal("placeholder accepted")
	}
	if usableRewrite(orig, "Нельзя.") {
		t.Fatal("much shorter rewrite accepted")
	}
	if !usableRewrite(orig, "Эксплуатация с горящим сигнализатором аварийного давления масла не допускается [S3]. Доставьте машину эвакуатором.") {
		t.Fatal("good rewrite rejected")
	}
}

func TestRegimeSentences(t *testing.T) {
	conv := &Conversation{Sources: map[string]Source{
		"S1": {Alias: "S1", Section: "Общие технические требования к обкатке и испытаниям", Text: "давление масла менее 100 кПа — остановка"},
		"S2": {Alias: "S2", Section: "Техническое обслуживание", Text: "Проверить уровень масла."},
	}}
	ans := "1. Проверьте давление масла на холостом ходу: не менее 100 кПа [S1].\n2. При обкатке двигателя давление не ниже 100 кПа [S1].\n3. Проверьте уровень масла [S2]."
	got := regimeSentences(ans, conv)
	if len(got) != 1 || !strings.Contains(got[0], "холостом") {
		t.Fatalf("got %q", got)
	}
	out, removed := dropSentences(ans, func(s string) bool { return s == got[0] })
	if !removed || strings.Contains(out, "холостом ходу") || !strings.Contains(out, "При обкатке") || !strings.Contains(out, "уровень масла") {
		t.Fatalf("drop: %q", out)
	}
}

func TestHasUnverified(t *testing.T) {
	a := &Agent{}
	if !a.hasUnverified("Стяжные болты — 89–120 Н·м [S3].", []string{"89–120"}) {
		t.Fatal("range not detected")
	}
	if a.hasUnverified("Крышки — 421–461 Н·м [S3].", []string{"89–120"}) {
		t.Fatal("verified sentence flagged")
	}
}

func TestHypothesesNeedSources(t *testing.T) {
	ans := "### Гипотезы\n- Износ толкателей.\n- Нарушен зазор [S1].\n- Прогар клапана (общее предположение, без ссылки на руководство)."
	if got := uncitedSteps(ans); len(got) != 1 || got[0] != "Износ толкателей." {
		t.Fatalf("got %q", got)
	}
}
