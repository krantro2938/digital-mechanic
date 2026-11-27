import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { streamChat, uuid, type ChatBody, type ChatEvent, type Grounding, type Source, type Verdict } from "./api";
import type { ToolStep } from "./components/Extras";
import type { DraftEdits, DraftState } from "./components/Ticket";

export type TurnKind = "diagnose" | "ask" | "ticket" | "confirm" | "cancel";

export interface Reply {
  text: string;
  sources: Source[];
  grounding?: Grounding;
  tools: ToolStep[];
}

export interface QA {
  id: string;
  q: string;
  a?: Reply;
  error?: string;
}

interface State {
  vehicleId?: string;
  sessionId?: string;
  verdict: Verdict | null;
  analysis: Reply | null;
  qa: QA[];
  draft: DraftState | null;
  ticketNote: string | null;
  diagError: string | null;
  busy: TurnKind | null;
  /** Chat order of the turns: "diag", "qa:<id>", "ticket". */
  order: string[];
  /** Sessions opened in this browser session, newest first (sidebar history). */
  recent: { vehicleId: string; sessionId: string }[];
}

interface Actions {
  open: (vehicleId: string, sessionId: string) => void;
  diagnose: () => void;
  ask: (text: string) => void;
  prepareTicket: () => void;
  setDraftPhase: (phase: DraftState["phase"]) => void;
  confirmDraft: (edits: DraftEdits) => void;
  cancelDraft: () => void;
  /** Forget this session's conversation and start a new one. */
  reset: () => void;
}

const empty: Omit<State, "vehicleId" | "sessionId" | "recent"> = {
  verdict: null,
  analysis: null,
  qa: [],
  draft: null,
  ticketNote: null,
  diagError: null,
  busy: null,
  order: [],
};

// Conversations are kept in localStorage per vehicle + check, so a page refresh does not lose them.
const KEY = (v: string, s: string) => `chat:${v}:${s}`;
const INDEX = "chat:index";
const RECENT = "chat:recent";
const KEEP = 20;

type Saved = Omit<State, "vehicleId" | "sessionId" | "recent" | "busy"> & { convId: string; savedAt: number };

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or unavailable: the chat simply is not persisted */
  }
}

function remove(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

/** A saved chat as it should look after a reload: nothing can still be in flight. */
function revive(saved: Saved): Omit<State, "vehicleId" | "sessionId" | "recent"> {
  const interrupted = "Ответ прервался при обновлении страницы. Спросите ещё раз.";
  return {
    verdict: saved.verdict,
    analysis: saved.analysis,
    qa: saved.qa.map((q) => (q.a || q.error ? q : { ...q, error: interrupted })),
    draft: saved.draft && (saved.draft.phase === "sending" || saved.draft.phase === "confirm") ? { ...saved.draft, phase: "draft" } : saved.draft,
    ticketNote: saved.ticketNote,
    diagError: saved.diagError ?? (saved.order.includes("diag") && !saved.verdict ? interrupted : null),
    busy: null,
    order: saved.order,
  };
}

const Ctx = createContext<(State & Actions) | null>(null);

/**
 * Holds the mechanic's current diagnostic session (conversation, verdict, answers, ticket draft)
 * above the router, so opening a manual page or the vehicle page and coming back keeps everything.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [s, setS] = useState<State>(() => ({ ...empty, recent: read<State["recent"]>(RECENT) ?? [] }));
  const conv = useRef(uuid());
  const turn = useRef<TurnKind>("ask");
  const tools = useRef<ToolStep[]>([]);
  const draftInTurn = useRef(false);
  const cur = useRef(s);
  cur.current = s;
  const patch = (p: Partial<State> | ((x: State) => Partial<State>)) => setS((x) => ({ ...x, ...(typeof p === "function" ? p(x) : p) }));

  const handle = useCallback(
    (e: ChatEvent) => {
      const kind = turn.current;
      switch (e.type) {
        case "tool":
          tools.current = [...tools.current, e.data];
          break;
        case "verdict":
          patch({ verdict: e.data });
          break;
        case "answer": {
          const reply: Reply = { text: e.data.text, sources: e.data.sources ?? [], grounding: e.data.grounding, tools: tools.current };
          tools.current = [];
          if (kind === "diagnose") patch({ analysis: reply });
          else if (kind === "ask") patch((x) => ({ qa: x.qa.map((q, i) => (i === x.qa.length - 1 && !q.a ? { ...q, a: reply } : q)) }));
          // A ticket turn's text matters only when the agent did not produce a draft (it explains why not).
          else if (kind === "ticket" && !draftInTurn.current) patch({ ticketNote: reply.text });
          break;
        }
        case "ticket_draft":
          draftInTurn.current = true;
          // A draft asked for in plain text still opens in the chat.
          if (kind !== "ticket") patch((x) => ({ order: x.order.includes("ticket") || x.order.includes("ticket-chat") ? x.order : [...x.order, "ticket-chat"] }));
          patch({ ticketNote: null, draft: { ...e.data, urgency_reasons: e.data.urgency_reasons ?? [], policy_urgency: e.data.request.urgency, phase: "draft" } });
          break;
        case "ticket_created":
          patch((x) => ({
            ticketNote: null,
            draft: x.draft && x.draft.draft_id === e.data.draft_id ? { ...x.draft, request: e.data.request, phase: "created", ticket_id: e.data.ticket_id } : x.draft,
          }));
          qc.invalidateQueries();
          break;
        case "error":
          if (kind === "diagnose") patch({ diagError: e.data.text });
          else if (kind === "ask") patch((x) => ({ qa: x.qa.map((q, i) => (i === x.qa.length - 1 && !q.a ? { ...q, error: e.data.text } : q)) }));
          else patch((x) => ({ ticketNote: e.data.text, draft: x.draft && x.draft.phase === "sending" ? { ...x.draft, phase: "draft" } : x.draft }));
          break;
      }
    },
    [qc],
  );

  const send = async (kind: TurnKind, body: Omit<ChatBody, "conversation_id" | "vehicle_id">) => {
    const { vehicleId, busy } = cur.current;
    if (!vehicleId || busy) return;
    turn.current = kind;
    tools.current = [];
    draftInTurn.current = false;
    const id = conv.current;
    patch({ busy: kind });
    try {
      await streamChat({ conversation_id: id, vehicle_id: vehicleId, ...body }, (e) => conv.current === id && handle(e));
    } catch {
      if (conv.current === id) handle({ type: "error", data: { text: "Нет связи с сервером. Проверьте подключение и повторите." } });
    } finally {
      if (conv.current === id) patch({ busy: null });
    }
  };

  // Persist the open conversation (only once something was asked).
  useEffect(() => {
    if (!s.vehicleId || !s.sessionId || s.order.length === 0) return;
    const key = KEY(s.vehicleId, s.sessionId);
    const saved: Saved = {
      convId: conv.current,
      savedAt: Date.now(),
      verdict: s.verdict,
      analysis: s.analysis,
      qa: s.qa,
      draft: s.draft,
      ticketNote: s.ticketNote,
      diagError: s.diagError,
      order: s.order,
    };
    write(key, saved);
    const index = [key, ...(read<string[]>(INDEX) ?? []).filter((k) => k !== key)];
    index.slice(KEEP).forEach(remove);
    write(INDEX, index.slice(0, KEEP));
  }, [s.vehicleId, s.sessionId, s.verdict, s.analysis, s.qa, s.draft, s.ticketNote, s.diagError, s.order]);

  useEffect(() => write(RECENT, s.recent), [s.recent]);

  const actions: Actions = {
    open: (vehicleId, sessionId) => {
      if (cur.current.vehicleId === vehicleId && cur.current.sessionId === sessionId) return;
      const saved = read<Saved>(KEY(vehicleId, sessionId));
      conv.current = saved?.convId ?? uuid();
      setS((x) => ({
        ...(saved ? revive(saved) : empty),
        vehicleId,
        sessionId,
        recent: [{ vehicleId, sessionId }, ...x.recent.filter((r) => r.vehicleId !== vehicleId || r.sessionId !== sessionId)].slice(0, 6),
      }));
    },
    reset: () => {
      const { vehicleId, sessionId, busy } = cur.current;
      if (!vehicleId || !sessionId || busy) return;
      remove(KEY(vehicleId, sessionId));
      conv.current = uuid();
      setS((x) => ({ ...empty, vehicleId, sessionId, recent: x.recent }));
    },
    diagnose: () => {
      patch((x) => ({ diagError: null, order: x.order.includes("diag") ? x.order : [...x.order, "diag"] }));
      send("diagnose", { action: "diagnose", session_id: cur.current.sessionId });
    },
    ask: (text) => {
      const t = text.trim();
      if (!t || cur.current.busy) return;
      const id = uuid();
      patch((x) => ({ qa: [...x.qa, { id, q: t }], order: [...x.order, `qa:${id}`] }));
      send("ask", { message: t });
    },
    prepareTicket: () => {
      patch((x) => ({ ticketNote: null, order: x.order.includes("ticket") ? x.order : [...x.order, "ticket"] }));
      send("ticket", { message: "Подготовь заявку на дефектовку по этой проверке." });
    },
    setDraftPhase: (phase) => patch((x) => ({ draft: x.draft ? { ...x.draft, phase } : null })),
    confirmDraft: (edits) => {
      const d = cur.current.draft;
      if (!d || d.phase !== "confirm") return;
      patch({ draft: { ...d, phase: "sending" } });
      send("confirm", { action: "confirm_ticket", draft_id: d.draft_id, edits });
    },
    cancelDraft: () => {
      const d = cur.current.draft;
      if (!d) return;
      patch({ draft: { ...d, phase: "cancelled" } });
      send("cancel", { action: "cancel_ticket", draft_id: d.draft_id });
    },
  };

  return <Ctx.Provider value={{ ...s, ...actions }}>{children}</Ctx.Provider>;
}

export function useSession() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}
