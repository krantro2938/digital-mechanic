// Typed API client for the Go backend.

export type Level = "ok" | "warn" | "danger" | "neutral";
export type FleetStatus = "ready" | "attention" | "quarantine";

export interface VehicleSummary {
  vehicle_id: string;
  garage_no: string;
  make: string;
  model: string;
  vehicle_type: string;
  engine: string;
  fuel: string;
  fleet_status: FleetStatus;
  level: Level;
  sessions: string[];
  latest: {
    session_id: string;
    status: string;
    checked_at: string;
    fault: string | null;
    fault_title: string | null;
    score: number | null;
  };
}

export interface Session {
  session_id: string;
  checked_at: string;
  status: "normal" | "anomaly" | "check_failed";
  anomaly_type: string | null;
  anomaly_title: string | null;
  anomaly_score: number | null;
  confidence: number | null;
  signal_quality: "good" | "warning" | "bad";
  description: string;
  level: Level;
  urgency: string;
}

export interface Point {
  session_id: string;
  checked_at: string;
  status: string;
  score: number | null;
  fault: string | null;
}

export interface Assessment {
  level: Level;
  urgency: "" | "low" | "medium" | "high";
  risk_class?: string;
  risk_label: string;
  fleet_status: FleetStatus;
  trend: "" | "up" | "down" | "flat";
  trend_text: string;
  history: Point[];
  reasons: string[];
}

export interface TicketRequest {
  vehicle_id: string;
  session_id: string;
  anomaly_type: string;
  conclusion: string;
  urgency: "low" | "medium" | "high";
  operations: string[];
  spare_parts: string[];
  references: { manual: string; pdf_page: number }[];
}

export interface Ticket {
  ticket_id: string;
  created_at: string;
  request: TicketRequest;
}

export interface VehicleDetail {
  vehicle: VehicleSummary;
  sessions: Session[];
  assessment: Assessment;
  tickets: Ticket[];
}

export interface Verdict {
  vehicle_id: string;
  session_id: string;
  status: "normal" | "anomaly" | "check_failed";
  anomaly_type: string | null;
  anomaly_title: string | null;
  anomaly_score: number | null;
  confidence: number | null;
  signal_quality: "good" | "warning" | "bad";
  description: string;
  model_version: string;
  raw_description?: string;
  injection_removed?: string[];
  engine: string;
  applicable: boolean;
  applicability_note?: string;
  assessment: Assessment;
  headline: string;
  steps: string[];
  rerecord_hint?: string;
}

export interface Source {
  alias: string;
  chunk_id: string;
  doc_id: string;
  manual: string;
  short: string;
  page: number;
  section: string;
  text: string;
}

export interface Grounding {
  ok: boolean;
  unverified: string[] | null;
  foreign_models?: string[];
  checked: number;
  retried: boolean;
}

export interface FleetRow {
  vehicle_id: string;
  garage_no: string;
  model: string;
  engine: string;
  status: string;
  fleet_status: FleetStatus;
  level: Level;
  urgency: string;
  fault: string | null;
  fault_title: string | null;
  score: number | null;
  session_id: string;
  checked_at: string;
  trend: string;
  assessment: Assessment;
  priority: number;
}

export interface FleetResponse {
  counts: Record<FleetStatus, number>;
  by_engine: Record<string, Partial<Record<FleetStatus, number>>>;
  rows: { row: FleetRow; last_ticket: string | null }[];
  total: number;
}

export type ChatEvent =
  | { type: "user"; data: { text: string } }
  | { type: "status"; data: { text: string } }
  | { type: "tool"; data: { name: string; args: string; summary: string; ok: boolean; ms: number; forced?: boolean } }
  | { type: "verdict"; data: Verdict }
  | { type: "answer"; data: { text: string; sources: Source[]; grounding?: Grounding } }
  | {
      type: "ticket_draft";
      data: { draft_id: string; request: TicketRequest; sources: Source[]; fault_title: string | null; urgency_reasons: string[] };
    }
  | { type: "ticket_created"; data: { draft_id: string; ticket_id: string; status: string; request: TicketRequest } }
  | { type: "error"; data: { text: string } }
  | { type: "done"; data: Record<string, never> };

async function getJSON<T>(url: string): Promise<T> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json() as Promise<T>;
}

export interface Manual {
  doc_id: string;
  manual: string;
  short: string;
  title: string;
  doc_type: string;
  engines: string[];
  pages: number;
}

export interface Chunk {
  id: string;
  doc_id: string;
  page: number;
  section: string;
  text: string;
}

export const api = {
  tickets: () => getJSON<Ticket[]>("/api/tickets"),
  manuals: () => getJSON<Record<string, Manual>>("/api/manuals"),
  chunk: (id: string) => getJSON<Chunk>(`/api/chunks/${encodeURIComponent(id)}`),
  vehicles: () => getJSON<VehicleSummary[]>("/api/vehicles"),
  vehicle: (id: string) => getJSON<VehicleDetail>(`/api/vehicles/${encodeURIComponent(id)}`),
  fleet: () => getJSON<FleetResponse>("/api/fleet"),
  health: () => getJSON<{ services: Record<string, boolean>; llm: string[]; index_chunks: number; dense_search: boolean; endpoints?: Record<string, string>; manual_access?: string }>("/api/health"),
};

export interface ChatBody {
  conversation_id: string;
  vehicle_id: string;
  message?: string;
  action?: "diagnose" | "confirm_ticket" | "cancel_ticket";
  session_id?: string;
  draft_id?: string;
  edits?: {
    conclusion: string;
    urgency: TicketRequest["urgency"];
    operations: string[];
    spare_parts: string[];
    references: TicketRequest["references"];
  };
}

/** POST /api/chat and stream Server-Sent Events to onEvent. */
export async function streamChat(body: ChatBody, onEvent: (e: ChatEvent) => void, signal?: AbortSignal): Promise<void> {
  const r = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      for (const line of chunk.split("\n")) {
        if (line.startsWith("data: ")) {
          try {
            onEvent(JSON.parse(line.slice(6)) as ChatEvent);
          } catch {
            /* ignore malformed line */
          }
        }
      }
    }
  }
}

export const fmt = {
  pct: (x: number | null | undefined) => (x == null ? "—" : `${Math.round(x * 100)}%`),
  score: (x: number | null | undefined) => (x == null ? "—" : x.toFixed(2).replace(".", ",")),
  date: (iso: string) => {
    const d = new Date(iso);
    return isNaN(+d) ? iso : d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric" });
  },
  dateShort: (iso: string) => {
    const d = new Date(iso);
    return isNaN(+d) ? iso : d.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" });
  },
  urgency: (u: string) => ({ high: "высокий", medium: "средний", low: "низкий" })[u] ?? "—",
  signal: (s: string) => ({ good: "хорошая", warning: "с помехами", bad: "непригодна" })[s] ?? s,
  fleetStatus: (s: string) => ({ ready: "Готово к работе", attention: "Требует внимания", quarantine: "Карантин" })[s] ?? s,
};

export function uuid(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
}
