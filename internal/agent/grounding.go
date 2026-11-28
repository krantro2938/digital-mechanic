package agent

import (
	"context"
	"fmt"
	"regexp"
	"sort"
	"strings"

	"digitalmechanic/internal/fleet"
	"digitalmechanic/internal/llm"
	"digitalmechanic/internal/rag"
)

var (
	markerRe   = regexp.MustCompile(`\[(S\d+(?:\s*[,;]\s*S\d+)*)\]`)
	aliasRe    = regexp.MustCompile(`S\d+`)
	listNumRe  = regexp.MustCompile(`(?m)^\s*\d+[.)]\s`)
	idLikeRe   = regexp.MustCompile(`(?i)\b(S-\d+|TKT-\d+|F\d{2}|D\d+|[A-ZА-Я]\d{3}[A-ZА-Я]{2}\d{2,3}|Г-\d+|\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4})\b`)
	modelNumRe = regexp.MustCompile(`(?i)(ЯМЗ|ЗМЗ|МАЗ|ПАЗ|УАЗ|Урал|КамАЗ)[-\s]?[\d.]+[А-ЯA-Z\d-]*`)
	// Clause numbers («п. 2.8.17», «2.8.17») and figure/table numbers are references, not values.
	designationRe = regexp.MustCompile(`\d{3}[.\-]\d[\d.\-]*\s*-?\s*Б?\s*(РЭ|РК)`)
	clauseRe      = regexp.MustCompile(`(?i)(п\.\s*|пункт\w*\s+|рис\.\s*|рисун\w*\s+|табл\w*\.?\s*|раздел\w*\s+)?\b\d+(\.\d+){2,}\b|(?i)(п\.|рис\.|табл\.|таблиц\w*|рисун\w*|раздел\w*|пункт\w*)\s*\d+[а-я]?`)
	rangeRe       = regexp.MustCompile(`(\d+(?:[.,]\d+)?)\s*(?:–|—|-|…|\.\.\.|до)\s*(\d+(?:[.,]\d+)?)`)
)

type Grounding struct {
	OK            bool     `json:"ok"`
	Unverified    []string `json:"unverified"`
	ForeignModels []string `json:"foreign_models,omitempty"`
	Checked       int      `json:"checked"`
	Retried       bool     `json:"retried"`
	// Softening is set when the answer offered a workaround to a safety prohibition.
	Softening bool `json:"softening,omitempty"`
}

var (
	// Phrases that turn a prohibition into "you may still drive".
	softeningRe = regexp.MustCompile(`(?i)если\s+(вы\s+)?(вс[её]\s+же\s+|всё-таки\s+)?(решите|решили|нужно|придётся|придется|необходимо)\s+(двигаться|ехать|продолжить|перегнать|проехать|доехать)|минимальн\p{L}*\s+ход|на\s+свой\s+(страх\s+и\s+)?риск|в\s+крайнем\s+случае|(можно|допустимо|допускается)\s+(осторожно|аккуратно|медленно|потихоньку)\s+(проехать|доехать|двигаться|перегнать)|под\s+постоянным\s+контролем`)
	// Calling a trip safe from an acoustic check is never justified.
	safeTripRe = regexp.MustCompile(`(?i)(перегон|выезд|поездк|движени)\p{L}*[^.]{0,40}(безопас|допустим)|(безопас|допустим)\p{L}*[^.]{0,40}(перегон|выезд|ехать|движени|эксплуатац)`)
	// "Not safe", "cannot call it safe", "no guarantee": the claim is negated.
	negatedRe = regexp.MustCompile(`(?i)(не|нельзя|ни)\s+(\p{L}+\s+){0,3}(безопас|допустим|гарант)|не\s+явля|не\s+мож|не\s+мог|не\s+счита|без\s+гарант`)
	// Warning signs the mechanic may report.
	redFlagRe = regexp.MustCompile(`(?i)аварийн\p{L}*\s+давлен|ламп\p{L}*[^.?]{0,30}(давлен|масл|температур)|сигнализатор\p{L}*|перегрев|стук|дым|теч[ьи]|тормоз\p{L}*[^.?]{0,20}(не\s|отказ)|руле\p{L}*[^.?]{0,20}(не\s|отказ)`)
	// Prohibitions in the manual.
	prohibitionRe = regexp.MustCompile(`(?i)не\s+допускается|недопустим|не\s+допустим|запрещается|запрещен|не\s+разрешается|нельзя|немедленно\s+останов`)
)

// softens reports whether the answer offers a workaround while the situation or the cited manual forbids it.
// claimsSafeTrip reports whether a sentence calls a trip safe / permissible without negating it.
func claimsSafeTrip(sent string) bool {
	return safeTripRe.MatchString(sent) && !prohibitionRe.MatchString(sent) && !negatedRe.MatchString(sent)
}

func (a *Agent) softens(conv *Conversation, answer string, sources []Source) bool {
	for _, line := range strings.Split(answer, "\n") {
		for _, sent := range splitSentences(line) {
			if claimsSafeTrip(sent) {
				return true
			}
		}
	}
	if !softeningRe.MatchString(answer) {
		return false
	}
	if redFlagRe.MatchString(conv.lastUser) || prohibitionRe.MatchString(answer) {
		return true
	}
	for _, s := range sources {
		if prohibitionRe.MatchString(a.sourceText(s)) {
			return true
		}
	}
	return false
}

// dropSoftening removes the sentences that offer a workaround (last resort after a failed rewrite).
func dropSoftening(answer string) string {
	var out []string
	for _, line := range strings.Split(answer, "\n") {
		var keep []string
		for _, sent := range splitSentences(line) {
			if !softeningRe.MatchString(sent) && !claimsSafeTrip(sent) {
				keep = append(keep, sent)
			}
		}
		if len(keep) > 0 || strings.TrimSpace(line) == "" {
			out = append(out, strings.Join(keep, " "))
		}
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

func splitSentences(line string) []string {
	var out []string
	start := 0
	r := []rune(line)
	for i := 0; i < len(r); i++ {
		if (r[i] == '.' || r[i] == '!' || r[i] == '?') && (i+1 == len(r) || r[i+1] == ' ') {
			out = append(out, strings.TrimSpace(string(r[start:i+1])))
			start = i + 1
		}
	}
	if rest := strings.TrimSpace(string(r[start:])); rest != "" {
		out = append(out, rest)
	}
	return out
}

// regimeMentionRe: the sentence names the special condition the cited values belong to.
var regimeMentionRe = regexp.MustCompile(`(?i)обкат|испытан|стенд|хранени|консерв|при\s+сборк|после\s+ремонт`)

// regimeSentences returns sentences that cite a run-in / bench / storage fragment without naming that condition.
func regimeSentences(answer string, conv *Conversation) []string {
	var out []string
	for _, line := range strings.Split(answer, "\n") {
		for _, sent := range splitSentences(line) {
			for _, m := range markerRe.FindAllStringSubmatch(sent, -1) {
				bound := false
				for _, al := range aliasRe.FindAllString(m[1], -1) {
					if s, ok := conv.Sources[al]; ok && rag.RegimeRe.MatchString(s.Section+" "+s.Text) {
						bound = true
					}
				}
				if bound && !regimeMentionRe.MatchString(sent) {
					out = append(out, sent)
					break
				}
			}
		}
	}
	return out
}

// dropSentences removes the given sentences from the answer.
func dropSentences(answer string, drop func(string) bool) (string, bool) {
	var out []string
	removed := false
	for _, line := range strings.Split(answer, "\n") {
		var keep []string
		for _, sent := range splitSentences(line) {
			if drop(sent) {
				removed = true
				continue
			}
			keep = append(keep, sent)
		}
		if len(keep) > 0 || strings.TrimSpace(line) == "" {
			prefix := ""
			if m := listPrefixRe.FindString(line); m != "" && len(keep) > 0 && !strings.HasPrefix(keep[0], strings.TrimSpace(m)) {
				prefix = m
			}
			out = append(out, prefix+strings.Join(keep, " "))
		}
	}
	return strings.TrimSpace(strings.Join(out, "\n")), removed
}

var listPrefixRe = regexp.MustCompile(`^\s*(\d+[.)]|[-*•])\s+`)

// hasUnverified reports whether a sentence contains one of the unconfirmed numbers or ranges.
func (a *Agent) hasUnverified(sent string, unverified []string) bool {
	if len(unverified) == 0 {
		return false
	}
	bad := map[string]bool{}
	for _, u := range unverified {
		bad[u] = true
	}
	text := markerRe.ReplaceAllString(sent, " ")
	for _, m := range rangeRe.FindAllStringSubmatch(text, -1) {
		if bad[rag.NormalizeNumber(m[1])+"–"+rag.NormalizeNumber(m[2])] {
			return true
		}
	}
	for _, n := range rag.Numbers(text) {
		if bad[n] {
			return true
		}
	}
	return false
}

var interimRe = regexp.MustCompile(`(?i)^\s*(ищу|сейчас\s+(найду|поищу|проверю)|подождите|минуту|одну\s+минуту)`)

// usableRewrite rejects a rewrite that is a placeholder or lost most of the answer.
func usableRewrite(orig, retry string) bool {
	if interimRe.MatchString(retry) {
		return false
	}
	return len([]rune(retry))*10 >= len([]rune(orig))*4
}

var checksHeadRe = regexp.MustCompile(`(?im)^\s*#{1,4}\s*(проверки|возможный ремонт|гипотезы)\s*:?\s*$`)

// uncitedSteps returns the numbered steps of «Проверки» / «Возможный ремонт» that carry no [S#] citation.
func uncitedSteps(answer string) []string {
	var out []string
	in := false
	for _, line := range strings.Split(answer, "\n") {
		t := strings.TrimSpace(line)
		if strings.HasPrefix(t, "#") {
			in = checksHeadRe.MatchString(line)
			continue
		}
		if !in || !(numberedRe.MatchString(t) || bulletRe.MatchString(t)) {
			continue
		}
		if !markerRe.MatchString(t) && !generalRe.MatchString(t) {
			out = append(out, bulletRe.ReplaceAllString(numberedRe.ReplaceAllString(t, ""), ""))
		}
	}
	return out
}

var numberedRe = regexp.MustCompile(`^\d+[.)]\s+`)

var bulletRe = regexp.MustCompile(`^[-*•]\s+`)

// generalRe: the step is explicitly labelled as general advice without a manual source.
var generalRe = regexp.MustCompile(`(?i)без\s+ссылки|общее\s+предположение`)

// verify checks that every number in the answer appears in a cited source (or in the
// diagnosis / vehicle context), and that every citation refers to a retrieved fragment.
func (a *Agent) verify(conv *Conversation, v fleet.Vehicle, answer string) (Grounding, []Source) {
	cited := map[string]bool{}
	for _, m := range markerRe.FindAllStringSubmatch(answer, -1) {
		for _, al := range aliasRe.FindAllString(m[1], -1) {
			cited[al] = true
		}
	}
	allowed := map[string]bool{}
	var sources []Source
	for al := range cited {
		if s, ok := conv.Sources[al]; ok {
			sources = append(sources, s)
			for _, n := range rag.Numbers(a.sourceText(s)) {
				allowed[n] = true
			}
		}
	}
	sort.Slice(sources, func(i, j int) bool { return aliasNum(sources[i].Alias) < aliasNum(sources[j].Alias) })
	// Context numbers the agent may legitimately mention.
	for _, n := range rag.Numbers(v.VehicleID + " " + v.GarageNo + " " + v.EngineModel + " " + v.DisplayModel()) {
		allowed[n] = true
	}
	if d := conv.Diagnosis; d != nil {
		for _, f := range []*float64{d.AnomalyScore, d.Confidence} {
			if f != nil {
				allowed[rag.NormalizeNumber(fmt.Sprintf("%.2f", *f))] = true
				allowed[rag.NormalizeNumber(fmt.Sprintf("%.0f", *f*100))] = true
			}
		}
		for _, p := range d.Assessment.History {
			if p.Score != nil {
				allowed[rag.NormalizeNumber(fmt.Sprintf("%.2f", *p.Score))] = true
			}
		}
	}
	for _, n := range []string{"0", "1", "2", "3", "4", "5", "20", "30"} { // counts, steps, "20–30 с" recording
		allowed[n] = true
	}

	text := markerRe.ReplaceAllString(answer, " ")
	text = designationRe.ReplaceAllString(text, " ")
	text = clauseRe.ReplaceAllString(text, " ")
	text = listNumRe.ReplaceAllString(text, " ")
	text = idLikeRe.ReplaceAllString(text, " ")
	text = modelNumRe.ReplaceAllString(text, " ")
	g := Grounding{OK: true}
	seen := map[string]bool{}
	for _, n := range rag.Numbers(text) {
		if seen[n] {
			continue
		}
		seen[n] = true
		g.Checked++
		if !allowed[n] {
			g.Unverified = append(g.Unverified, n)
		}
	}
	// Ranges must appear as a pair in one cited fragment (catches «90–120» rounded from «89–118»).
	for _, m := range rangeRe.FindAllStringSubmatch(text, -1) {
		lo, hi := rag.NormalizeNumber(m[1]), rag.NormalizeNumber(m[2])
		if !allowed[lo] || !allowed[hi] || (len(sources) > 0 && !a.pairInSources(lo, hi, sources)) {
			pair := lo + "–" + hi
			if !seen[pair] {
				seen[pair] = true
				g.Unverified = append(g.Unverified, pair)
			}
		}
	}
	g.ForeignModels = foreignModels(answer, v.EngineModel)
	g.OK = len(g.Unverified) == 0 && len(g.ForeignModels) == 0
	return g, sources
}

var engineMentionRe = regexp.MustCompile(`(?i)(ЯМЗ|ЗМЗ)[-\s]?(\d{3,5})(\.\d+)?`)

// foreignModels lists engine models other than the vehicle's own that the answer mentions
// (e.g. a ЯМЗ-238 value in an answer about ЯМЗ-236М2 — a norm from another engine is an error).
func foreignModels(answer, engine string) []string {
	own := engineMentionRe.FindStringSubmatch(engine)
	if own == nil {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	for _, m := range engineMentionRe.FindAllStringSubmatch(answer, -1) {
		if strings.EqualFold(m[1], own[1]) && strings.HasPrefix(m[2], own[2][:3]) && (m[2] == own[2] || len(m[2]) <= 3 && m[2] == own[2][:3]) {
			continue
		}
		key := strings.ToUpper(m[1]) + "-" + m[2]
		if !seen[key] {
			seen[key] = true
			out = append(out, key)
		}
	}
	return out
}

// pairInSources reports whether lo and hi occur close together in one fragment.
func (a *Agent) pairInSources(lo, hi string, sources []Source) bool {
	for _, s := range sources {
		nums := rag.Numbers(a.sourceText(s))
		for i, n := range nums {
			if n != lo {
				continue
			}
			for j := i + 1; j < len(nums) && j <= i+4; j++ {
				if nums[j] == hi {
					return true
				}
			}
		}
	}
	return false
}

// sourceText is the text a citation vouches for: the whole cited PDF page when the index is available.
func (a *Agent) sourceText(s Source) string {
	if a.Index != nil {
		if t := a.Index.PageText(s.DocID, s.Page); t != "" {
			return t
		}
	}
	return s.Text
}

var metaRe = regexp.MustCompile(`(?i)переписанн|исправленн\w* (вариант|ответ)|без чисел|автоматическ\w* проверк`)

// stripMeta drops a leading paragraph in which the model talks about rewriting its answer.
func stripMeta(s string) string {
	first, rest, ok := strings.Cut(s, "\n")
	if ok && len([]rune(first)) < 200 && metaRe.MatchString(first) {
		return strings.TrimSpace(rest)
	}
	return s
}

func aliasNum(a string) int {
	n := 0
	fmt.Sscanf(strings.TrimPrefix(a, "S"), "%d", &n)
	return n
}

// ground verifies the draft answer; on failure it asks the model once to fix it.
func (a *Agent) ground(ctx context.Context, conv *Conversation, v fleet.Vehicle, msgs []llm.Message, answer string, emit Emit) string {
	answer = strings.TrimSpace(answer)
	if answer == "" {
		answer = "Не удалось сформулировать ответ. Уточните вопрос."
	}
	g, sources := a.verify(conv, v, answer)
	g.Softening = a.softens(conv, answer, sources)
	uncited := uncitedSteps(answer)
	regime := regimeSentences(answer, conv)
	if !g.OK || g.Softening || len(uncited) > 0 || len(regime) > 0 {
		var issues []string
		if len(uncited) > 0 {
			issues = append(issues, fmt.Sprintf("в разделах «Гипотезы»/«Проверки»/«Возможный ремонт» есть пункты без ссылки [S#] (%s) — поставь ссылку на уже найденный в этом диалоге фрагмент [S#], если он подтверждает пункт; если такого фрагмента нет, для гипотезы допиши «(общее предположение, без ссылки на руководство)», а шаг проверки или ремонта перенеси в «Ограничения» с пометкой «без ссылки на руководство». Новый поиск не нужен, остальной ответ сохрани", strings.Join(uncited, "; ")))
		}
		if len(regime) > 0 {
			issues = append(issues, fmt.Sprintf("значения в предложениях (%s) взяты из раздела об обкатке, стендовых испытаниях или хранении двигателя — они не являются нормой для машины в эксплуатации: либо прямо назови это условие («при обкатке/испытаниях двигателя»), либо не используй их как проверку", strings.Join(regime, "; ")))
		}
		if g.Softening {
			issues = append(issues, "ответ предлагает обойти запрет или называет выезд безопасным, хотя механик сообщил тревожный признак или руководство это запрещает — начни с запрета из руководства со ссылкой [S#] и убери любые варианты «если решите ехать», «минимальным ходом», «на свой риск»")
		}
		if len(g.Unverified) > 0 {
			issues = append(issues, fmt.Sprintf("числа %s не найдены в цитируемых фрагментах руководства — оставь только числа, которые дословно есть во фрагментах, со ссылками [S#], а если значения нет — так и напиши", strings.Join(g.Unverified, ", ")))
		}
		if len(g.ForeignModels) > 0 {
			issues = append(issues, fmt.Sprintf("в ответе упомянуты другие модели двигателей (%s) — убери их и их значения, оставь только данные для %s", strings.Join(g.ForeignModels, ", "), v.EngineModel))
		}
		fix := append(append([]llm.Message{}, msgs...),
			llm.Message{Role: "assistant", Content: answer},
			llm.Message{Role: "user", Content: "[Автоматическая проверка] Перепиши ответ полностью: " + strings.Join(issues, "; ") + ". Выдай только итоговый ответ механику, без вступлений и без упоминания этой проверки."})
		emit(Event{Type: "status", Data: map[string]string{"text": "Сверяю цифры с руководством…"}})
		if resp, err := a.LLM.Chat(ctx, llm.Request{Messages: fix, MaxTokens: 2400, Tag: "grounding_rewrite"}); err == nil && len(resp.Message.ToolCalls) == 0 && strings.TrimSpace(resp.Message.Content) != "" {
			retry := stripMeta(strings.TrimSpace(resp.Message.Content))
			if !usableRewrite(answer, retry) { // e.g. "Ищу в руководстве…" instead of an answer
				retry = answer
			}
			g2, s2 := a.verify(conv, v, retry)
			g2.Softening = a.softens(conv, retry, s2)
			fewerIssues := len(g2.Unverified)+len(g2.ForeignModels) <= len(g.Unverified)+len(g.ForeignModels)
			if (g.Softening && !g2.Softening) || (fewerIssues && (!g2.Softening || g.Softening)) {
				answer, g, sources = retry, g2, s2
			}
		}
		if g.Softening { // the rewrite did not remove the workaround: cut those sentences deterministically
			answer = dropSoftening(answer)
			g.Softening = false
		}
		// Still a run-in / bench value presented as a service check: remove that sentence.
		if left := regimeSentences(answer, conv); len(left) > 0 {
			drop := map[string]bool{}
			for _, s := range left {
				drop[s] = true
			}
			answer, _ = dropSentences(answer, func(s string) bool { return drop[s] })
		}
		// Numbers that are still unconfirmed are not shown as if they were norms.
		if len(g.Unverified) > 0 {
			if trimmed, removed := dropSentences(answer, func(s string) bool { return a.hasUnverified(s, g.Unverified) }); removed && strings.TrimSpace(trimmed) != "" {
				answer = trimmed + "\n\nЧасть значений не подтвердилась цитируемыми страницами и убрана из ответа — сверьтесь со страницей руководства."
				g, sources = a.verify(conv, v, answer)
				g.Unverified = nil
				g.OK = len(g.ForeignModels) == 0
			}
		}
		g.Retried = true
	}
	if sources == nil {
		sources = []Source{}
	}
	emit(Event{Type: "answer", Data: map[string]any{"text": answer, "sources": sources, "grounding": g}})
	return answer
}
