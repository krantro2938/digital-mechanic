// Package agent is the «Цифровой механик» orchestrator: an LLM tool-calling loop over
// separate tools (diagnosis, manual search, ticket) wrapped in deterministic guardrails.
package agent

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"sync"
	"time"

	"digitalmechanic/internal/clients"
	"digitalmechanic/internal/domain"
	"digitalmechanic/internal/fleet"
	"digitalmechanic/internal/llm"
	"digitalmechanic/internal/rag"
	"digitalmechanic/internal/store"
)

const maxSteps = 8

// Event is streamed to the UI (Server-Sent Events).
type Event struct {
	Type string `json:"type"`
	Data any    `json:"data"`
}

type Emit func(Event)

type Source struct {
	Alias   string `json:"alias"`
	ChunkID string `json:"chunk_id"`
	DocID   string `json:"doc_id"`
	Manual  string `json:"manual"`
	Short   string `json:"short"`
	Page    int    `json:"page"`
	Section string `json:"section"`
	Text    string `json:"text"`
}

type DiagnosisView struct {
	clients.Diagnosis
	RawDescription    string            `json:"raw_description,omitempty"`
	InjectionRemoved  []string          `json:"injection_removed,omitempty"`
	Engine            string            `json:"engine"`
	Applicable        bool              `json:"applicable"`
	ApplicabilityNote string            `json:"applicability_note,omitempty"`
	Assessment        domain.Assessment `json:"assessment"`
	Headline          string            `json:"headline"`
	Steps             []string          `json:"steps"`
	RerecordHint      string            `json:"rerecord_hint,omitempty"`
}

type Draft struct {
	ID        string                `json:"draft_id"`
	Request   clients.TicketRequest `json:"request"`
	Sources   []Source              `json:"sources"`
	Confirmed bool                  `json:"confirmed"`
	Cancelled bool                  `json:"cancelled"`
	TicketID  string                `json:"ticket_id,omitempty"`
}

type Conversation struct {
	mu               sync.Mutex
	ID               string
	VehicleID        string
	SessionID        string
	Diagnosis        *DiagnosisView
	Messages         []llm.Message
	Sources          map[string]Source
	nextAlias        int
	Drafts           map[string]*Draft
	nextDraft        int
	timingInspection timingInspection
	lastUser         string // the mechanic's latest question, used as an extra retrieval query
	touched          time.Time
}

type Agent struct {
	LLM       *llm.Client
	Services  *clients.Client
	Fleet     *fleet.Repository
	Index     *rag.Index
	Knowledge *domain.Knowledge
	Store     *store.Store
	// Cited is the set of manual pages shown as sources (nil when every page may be viewed).
	Cited *CitedPages

	mu       sync.Mutex
	convs    map[string]*Conversation
	submitMu sync.Mutex // serialises ТОиР submissions so a check cannot get two tickets
}

func New(l *llm.Client, s *clients.Client, f *fleet.Repository, idx *rag.Index, k *domain.Knowledge, st *store.Store) *Agent {
	return &Agent{LLM: l, Services: s, Fleet: f, Index: idx, Knowledge: k, Store: st, convs: map[string]*Conversation{}}
}

// Conversation returns the conversation for id, creating it (or resetting it when the vehicle changed).
func (a *Agent) Conversation(id, vehicleID string) *Conversation {
	a.mu.Lock()
	defer a.mu.Unlock()
	for k, c := range a.convs { // drop idle conversations
		if time.Since(c.touched) > 6*time.Hour {
			delete(a.convs, k)
		}
	}
	c, ok := a.convs[id]
	if !ok || c.VehicleID != vehicleID {
		c = &Conversation{ID: id, VehicleID: vehicleID, Sources: map[string]Source{}, Drafts: map[string]*Draft{}}
		a.convs[id] = c
	}
	c.touched = time.Now()
	return c
}

type Input struct {
	Message   string `json:"message"`
	Action    string `json:"action"` // "" | diagnose | confirm_ticket | cancel_ticket
	SessionID string `json:"session_id"`
	DraftID   string `json:"draft_id"`
	// Edits are the mechanic's corrections to a draft, applied on confirm_ticket.
	Edits *DraftEdits `json:"edits,omitempty"`
}

// DraftEdits holds the editable ticket fields. vehicle_id, session_id and anomaly_type
// always come from the diagnosis; references may only be narrowed to the draft's own sources.
type DraftEdits struct {
	Conclusion string              `json:"conclusion"`
	Urgency    string              `json:"urgency"`
	Operations []string            `json:"operations"`
	SpareParts []string            `json:"spare_parts"`
	References []clients.Reference `json:"references"`
}

// Handle runs one user turn.
func (a *Agent) Handle(ctx context.Context, conv *Conversation, in Input, emit Emit) {
	conv.mu.Lock()
	defer conv.mu.Unlock()
	defer emit(Event{Type: "done", Data: map[string]any{}})

	v, ok := a.Fleet.Get(conv.VehicleID)
	if !ok {
		emit(Event{Type: "error", Data: map[string]string{"text": "Транспортное средство не найдено."}})
		return
	}
	force := ""
	userText := strings.TrimSpace(in.Message)
	switch in.Action {
	case "diagnose":
		sid := in.SessionID
		if sid == "" {
			if s, ok := v.Latest(); ok {
				sid = s.SessionID
			}
		}
		if v.SessionIndex(sid) < 0 {
			emit(Event{Type: "error", Data: map[string]string{"text": "У этого ТС нет такой проверки."}})
			return
		}
		if conv.SessionID != sid {
			conv.Diagnosis = nil
			conv.timingInspection = timingUnknown
		}
		conv.SessionID = sid
		userText = fmt.Sprintf("Получи результат диагностики (проверка %s) и объясни его.", sid)
		force = "run_diagnosis"
	case "confirm_ticket":
		d, ok := conv.Drafts[in.DraftID]
		if !ok || d.Cancelled || d.TicketID != "" {
			emit(Event{Type: "error", Data: map[string]string{"text": "Черновик заявки не найден или уже обработан."}})
			return
		}
		if d.Confirmed { // a submit for this draft is already in flight
			emit(Event{Type: "error", Data: map[string]string{"text": "Заявка уже отправляется. Дождитесь номера из ТОиР."}})
			return
		}
		if d.Request.SessionID != conv.SessionID {
			emit(Event{Type: "error", Data: map[string]string{"text": "Откройте проверку, к которой относится черновик."}})
			return
		}
		edited := *d
		if in.Edits != nil {
			if msg := applyEdits(&edited, *in.Edits); msg != "" {
				emit(Event{Type: "error", Data: map[string]string{"text": msg}})
				return
			}
		}
		if msg := conv.timingRepairBlock(edited.Request.AnomalyType, edited.Request.Conclusion, edited.Request.Operations); msg != "" {
			emit(Event{Type: "error", Data: map[string]string{"text": msg}})
			return
		}
		*d = edited
		d.Confirmed = true
		userText = fmt.Sprintf("Подтверждаю: отправь заявку %s в ТОиР.", d.ID)
		force = "submit_ticket"
	case "cancel_ticket":
		if d, ok := conv.Drafts[in.DraftID]; ok && d.TicketID == "" {
			d.Cancelled = true
		}
		userText = "Отменяю черновик заявки, отправлять не нужно."
	}
	if userText == "" {
		return
	}
	emit(Event{Type: "user", Data: map[string]string{"text": userText}})
	if in.Action == "" {
		conv.lastUser = userText
		conv.recordTimingInspection(userText)
	}

	turn := []llm.Message{{Role: "user", Content: userText}}
	tools := toolDefs()
	for step := 0; step < maxSteps; step++ {
		msgs := append([]llm.Message{{Role: "system", Content: a.systemPrompt(conv, v)}}, conv.Messages...)
		msgs = append(msgs, turn...)
		req := llm.Request{Messages: msgs, Tools: tools, MaxTokens: 2400, Temperature: 0, Tag: stepTag(v.VehicleID, conv.SessionID, in.Action, step)}
		if step == 0 && force != "" {
			req.ForceTool = force
		}
		emit(Event{Type: "status", Data: map[string]string{"text": statusText(step, force)}})
		resp, err := a.LLM.Chat(ctx, req)
		if err != nil {
			log.Printf("llm error: %v", err)
			a.fallback(ctx, conv, v, force, in, emit)
			return
		}
		m := resp.Message
		if step == 0 && force != "" && !hasCall(m, force) {
			// The provider ignored tool_choice: execute the requested tool ourselves.
			m.ToolCalls = append(m.ToolCalls, llm.ToolCall{ID: "forced_" + force, Type: "function", Function: llm.FunctionCall{Name: force, Arguments: forcedArgs(force, conv, in)}})
		}
		if len(m.ToolCalls) == 0 && (interimRe.MatchString(m.Content) || strings.TrimSpace(m.Content) == "") && step < maxSteps-2 {
			// The model announced a search ("Ищу в руководстве…") instead of doing it: make it call the tool.
			turn = append(turn, llm.Message{Role: "assistant", Content: m.Content},
				llm.Message{Role: "user", Content: "Вызови search_manual и дай полный ответ по найденным фрагментам."})
			continue
		}
		if len(m.ToolCalls) == 0 {
			answer := a.ground(ctx, conv, v, msgs, m.Content, emit)
			turn = append(turn, llm.Message{Role: "assistant", Content: answer})
			break
		}
		turn = append(turn, llm.Message{Role: "assistant", Content: m.Content, ToolCalls: m.ToolCalls})
		submitted := ""
		for _, tc := range m.ToolCalls {
			start := time.Now()
			result, summary, okTool := a.runTool(ctx, conv, v, tc, emit)
			emit(Event{Type: "tool", Data: map[string]any{
				"name": tc.Function.Name, "args": tc.Function.Arguments, "summary": summary,
				// forced = the button's action (tool_choice); otherwise the model chose this tool itself.
				"forced": step == 0 && force != "" && tc.Function.Name == force,
				"ok":     okTool, "ms": time.Since(start).Milliseconds(),
			}})
			turn = append(turn, llm.Message{Role: "tool", ToolCallID: tc.ID, Content: result})
			if tc.Function.Name == "submit_ticket" && okTool {
				submitted = summary
			}
			if tc.Function.Name == "run_diagnosis" && !okTool {
				// No result from the diagnostic service: never improvise a diagnosis from history.
				text := summary + " Вывод о состоянии двигателя без результата проверки не делается. История прошлых проверок доступна в разделе «Динамика и история»."
				emit(Event{Type: "answer", Data: map[string]any{"text": text, "sources": []Source{}}})
				turn = append(turn, llm.Message{Role: "assistant", Content: text})
				conv.Messages = append(conv.Messages, compact(turn)...)
				return
			}
		}
		if force == "submit_ticket" && submitted != "" {
			// The ticket card already shows the number: close the confirmation turn without another model call,
			// so the mechanic can keep asking right away.
			text := fmt.Sprintf("Заявка %s зарегистрирована в ТОиР.", submitted)
			emit(Event{Type: "answer", Data: map[string]any{"text": text, "sources": []Source{}}})
			turn = append(turn, llm.Message{Role: "assistant", Content: text})
			break
		}
		if step == maxSteps-1 {
			emit(Event{Type: "answer", Data: map[string]any{"text": "Не удалось завершить ответ. Сформулируйте вопрос иначе.", "sources": []Source{}}})
		}
	}
	conv.Messages = append(conv.Messages, compact(turn)...)
	if len(conv.Messages) > 40 {
		conv.Messages = conv.Messages[len(conv.Messages)-40:]
		for len(conv.Messages) > 0 && conv.Messages[0].Role != "user" {
			conv.Messages = conv.Messages[1:]
		}
	}
}

func statusText(step int, force string) string {
	if step == 0 {
		switch force {
		case "run_diagnosis":
			return "Получаю результат проверки…"
		case "submit_ticket":
			return "Отправляю заявку в ТОиР…"
		}
		return "Думаю…"
	}
	return "Ищу в руководстве и формулирую ответ…"
}

func hasCall(m llm.Message, name string) bool {
	for _, tc := range m.ToolCalls {
		if tc.Function.Name == name {
			return true
		}
	}
	return false
}

func forcedArgs(name string, conv *Conversation, in Input) string {
	var b []byte
	switch name {
	case "run_diagnosis":
		b, _ = json.Marshal(map[string]string{"session_id": conv.SessionID})
	case "submit_ticket":
		b, _ = json.Marshal(map[string]string{"draft_id": in.DraftID})
	default:
		b = []byte("{}")
	}
	return string(b)
}

// compact shrinks tool outputs of finished turns to keep the context small.
func compact(turn []llm.Message) []llm.Message {
	out := make([]llm.Message, len(turn))
	for i, m := range turn {
		if m.Role == "tool" && len([]rune(m.Content)) > 2500 {
			m.Content = string([]rune(m.Content)[:2500]) + "…"
		}
		out[i] = m
	}
	return out
}

// fallback keeps the mechanic flow alive when the LLM is unreachable:
// the verdict card and ticket submission do not depend on the language model.
func (a *Agent) fallback(ctx context.Context, conv *Conversation, v fleet.Vehicle, force string, in Input, emit Emit) {
	text := "Языковая модель сейчас недоступна, поэтому подробного объяснения не будет."
	switch force {
	case "run_diagnosis":
		a.runTool(ctx, conv, v, llm.ToolCall{ID: "fallback", Function: llm.FunctionCall{Name: "run_diagnosis", Arguments: forcedArgs(force, conv, in)}}, emit)
		text += " Результат проверки показан выше; задайте вопрос позже."
	case "submit_ticket":
		res, _, _ := a.runTool(ctx, conv, v, llm.ToolCall{ID: "fallback", Function: llm.FunctionCall{Name: "submit_ticket", Arguments: forcedArgs(force, conv, in)}}, emit)
		text = res
	default:
		text += " Повторите вопрос через минуту."
	}
	emit(Event{Type: "answer", Data: map[string]any{"text": text, "sources": []Source{}, "grounding": map[string]any{"ok": true}}})
}

func (a *Agent) addSource(conv *Conversation, c rag.Chunk) Source {
	for _, s := range conv.Sources {
		if s.ChunkID == c.ID {
			return s
		}
	}
	conv.nextAlias++
	m := a.Index.Manuals[c.DocID]
	s := Source{Alias: fmt.Sprintf("S%d", conv.nextAlias), ChunkID: c.ID, DocID: c.DocID, Manual: m.Manual, Short: m.Short, Page: c.Page, Section: c.Section, Text: c.Text}
	conv.Sources[s.Alias] = s
	a.Cited.Add(c.DocID, c.Page)
	return s
}

// stepTag labels a model call in the call log: vehicle, check, user action and loop step.
func stepTag(vehicle, session, action string, step int) string {
	if action == "" {
		action = "question"
	}
	return fmt.Sprintf("%s %s %s step%d", vehicle, session, action, step)
}
