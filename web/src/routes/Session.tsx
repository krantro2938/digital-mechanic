import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { ArrowDown, ArrowUp, BookOpen, ChevronDown, ClipboardPlus, History, Search, SquarePen, Stethoscope } from "lucide-react";
import { latin } from "@/routes/Vehicles";
import type { VehicleSummary } from "@/api";
import { api, fmt, type VehicleDetail } from "@/api";
import { AnswerView, CheckList, GroundingNote, hasContent, parseAnswer, Prose } from "@/components/Answer";
import { Alert, Busy, Disclosure, Hint, levelVar, Logo, Meta, sessionStatusText, StatusDot, Trend } from "@/components/common";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { ToolTrace } from "@/components/Extras";
import { TicketDraft } from "@/components/Ticket";
import { Conclusion } from "@/components/Verdict";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSession, type Reply } from "@/session";

const RED_FLAG = /аварийн\S*\s+давлен|ламп\S*[^.?]{0,30}(давлен|масл|температур)|сигнализатор|перегрев|стук|дым|теч[ьи]|тормоз|руле/i;
const STOP = /не\s+допуска|нельзя|немедленно\s+останов|запрещ|прекрат/i;

const SUGGESTIONS: Record<string, string[]> = {
  anomaly: ["Можно ли своим ходом перегнать машину на базу?", "Почему это опасно?", "Какие нормативы и допуски?"],
  normal: ["Что проверить на ближайшем ТО?", "Какой момент затяжки крышек коренных подшипников?"],
  check_failed: ["Как правильно сделать запись?", "Почему запись отбракована?"],
  none: ["Какой тепловой зазор в клапанах?", "Какой момент затяжки крышек коренных подшипников?"],
};

function UserBubble({ children }: { children: ReactNode }) {
  return (
    <div className="appear flex justify-end">
      <div className="max-w-[85%] rounded-3xl rounded-br-lg bg-secondary px-4 py-2.5 backdrop-blur-xl">{children}</div>
    </div>
  );
}

function Assistant({ children }: { children: ReactNode }) {
  return (
    <div className="appear grid grid-cols-[28px_minmax(0,1fr)] gap-3">
      <span className="mt-0.5">
        <Logo size={28} />
      </span>
      <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">{children}</div>
    </div>
  );
}

/** The agent's reading of the manual for an anomaly: checks first, then assumed causes. */
function AnomalyAnalysis({ reply }: { reply: Reply }) {
  const p = parseAnswer(reply.text);
  const get = (k: string) => p.sections.filter((s) => s.key === k).flatMap((s) => s.lines);
  const checks = get("checks");
  const causes = get("hypotheses");
  const explain = [...p.intro, ...get("observations")];
  const later = p.sections.filter((s) => ["repair", "limits", "other"].includes(s.key));
  if (!hasContent(checks)) return <AnswerView text={reply.text} sources={reply.sources} grounding={reply.grounding} />;
  return (
    <div className="space-y-5">
      <h3 className="flex items-center gap-1 font-semibold">
        Проверки по руководству
        <Hint>Составлено агентом по руководствам на двигатель этой машины. Это предположения, а не результат ML: подтвердите их проверкой.</Hint>
      </h3>
      <CheckList lines={checks} sources={reply.sources} />
      {hasContent(causes) && (
        <div className="space-y-1.5">
          <h3 className="font-semibold">Вероятные причины</h3>
          <Prose lines={causes} sources={reply.sources} />
        </div>
      )}
      <GroundingNote grounding={reply.grounding} />
      <div>
        {hasContent(explain) && (
          <Disclosure summary="Пояснение">
            <Prose lines={explain} sources={reply.sources} />
          </Disclosure>
        )}
        {later.map((s, i) => (
          <Disclosure key={i} summary={s.heading}>
            <Prose lines={s.lines} sources={reply.sources} />
          </Disclosure>
        ))}
        <ToolTrace steps={reply.tools} />
      </div>
    </div>
  );
}

function Composer({ engine, onSend, busy, autoFocus }: { engine: string; onSend: (t: string) => void; busy: boolean; autoFocus?: boolean }) {
  const [text, setText] = useState("");
  const submit = () => {
    if (!text.trim() || busy) return;
    onSend(text);
    setText("");
  };
  return (
    <form
      className="composer rounded-3xl p-2.5 shadow-[0_10px_40px_-12px_rgba(0,0,0,0.45)]"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <textarea
        value={text}
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
        }}
        rows={1}
        placeholder={`Спросите о двигателе ${engine}…`}
        className="auto max-h-40 min-h-11 w-full resize-none bg-transparent px-2.5 pt-1.5 outline-none placeholder:text-muted-foreground"
        aria-label="Вопрос агенту"
        enterKeyHint="send"
      />
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-medium text-muted-foreground">
          <BookOpen size={13} aria-hidden /> Руководства {engine}
        </span>
        <Button type="submit" size="icon" className="size-9" disabled={busy || !text.trim()} aria-label="Отправить">
          <ArrowUp className="size-[18px]" strokeWidth={2.5} />
        </Button>
      </div>
    </form>
  );
}

function SessionPicker({ detail, sessions, current, onPick }: { detail?: VehicleDetail; sessions: string[]; current: string; onPick: (sid: string) => void }) {
  const list = detail ? detail.sessions.slice().reverse() : [];
  const cur = detail?.sessions.find((s) => s.session_id === current);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button id="session-select" className="glass inline-flex h-9 items-center gap-2 rounded-full pl-3.5 pr-2.5 text-[13.5px] font-medium outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-accent" aria-label="Выбрать проверку">
          {cur && <span className="size-2 rounded-full" style={{ background: levelVar[cur.level] }} aria-hidden />}
          {current}
          {cur && <span className="ml-1 text-muted-foreground">{fmt.date(cur.checked_at)}</span>}
          <ChevronDown className="size-4 text-muted-foreground" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} collisionPadding={12} className="glass-strong w-[320px] max-w-[calc(100vw-24px)] rounded-[22px] border p-1.5 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.55)]">
        <div className="flex items-baseline justify-between px-3 pb-2 pt-1.5 text-[12px] font-medium text-muted-foreground">
          <span>Проверки машины</span>
          <span>{list.length || sessions.length}</span>
        </div>
        {(list.length ? list : sessions.map((sid) => ({ session_id: sid }) as never)).map((s: VehicleDetail["sessions"][number]) => {
          const upto = detail ? detail.assessment.history.slice(0, detail.assessment.history.findIndex((p) => p.session_id === s.session_id) + 1) : [];
          const active = s.session_id === current;
          return (
            <DropdownMenuItem
              key={s.session_id}
              onSelect={() => onPick(s.session_id)}
              aria-current={active ? "true" : undefined}
              className={cn("grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-3 rounded-2xl px-2.5 py-2.5", active && "bg-accent")}
            >
              {s.level ? <StatusDot level={s.level} label={sessionStatusText(s.status, s.anomaly_title)} /> : <span />}
              <span className="min-w-0">
                <span className="block font-semibold text-foreground">{s.session_id}</span>
                {s.checked_at && <span className="block text-[12.5px] text-muted-foreground">{fmt.date(s.checked_at)}</span>}
              </span>
              {s.checked_at && (
                <span className="flex items-center gap-3">
                  <span className="relative h-1.5 w-16 overflow-hidden rounded-full bg-foreground/10" aria-hidden>
                    {s.anomaly_score != null && (
                      <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.max(6, s.anomaly_score * 100)}%`, background: levelVar[s.level] }} />
                    )}
                    <span className="absolute inset-y-0 left-1/2 w-px bg-foreground/25" />
                  </span>
                  <span className="min-w-12 text-right leading-tight">
                    {s.anomaly_score != null ? (
                      <>
                        <span className="block text-[15px] font-bold text-foreground">{fmt.score(s.anomaly_score)}</span>
                        <span className="block h-4">{upto.length > 1 && <Trend points={upto} icon={false} className="text-[11.5px]" />}</span>
                      </>
                    ) : (
                      <span className="block whitespace-nowrap text-[12px] text-muted-foreground">нет оценки</span>
                    )}
                  </span>
                </span>
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RecentChecks({ detail, current, onPick }: { detail?: VehicleDetail; current: string; onPick: (sid: string) => void }) {
  if (!detail) return null;
  // The open check is already the page title; list only the others.
  const list = detail.sessions
    .slice()
    .reverse()
    .filter((s) => s.session_id !== current)
    .slice(0, 3);
  if (list.length === 0) return null;
  return (
    <div className="space-y-3">
      <p className="flex items-center justify-center gap-1.5 text-[13.5px] font-semibold text-foreground/90">
        <History size={15} aria-hidden /> Другие проверки этой машины
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        {list.map((s) => {
          const upto = detail.assessment.history.slice(0, detail.assessment.history.findIndex((p) => p.session_id === s.session_id) + 1);
          return (
            <button
              key={s.session_id}
              onClick={() => onPick(s.session_id)}
              className="glass flex w-full flex-col items-stretch justify-start rounded-2xl p-4 text-left transition-colors hover:border-foreground/25 sm:w-[228px] hover:bg-white/10 light:hover:bg-white/80"
            >
              <span className="flex items-center gap-2">
                <StatusDot level={s.level} label={sessionStatusText(s.status, s.anomaly_title)} className="-ml-1" />
                <span className="whitespace-nowrap font-semibold">{s.session_id}</span>
                <span className="ml-auto whitespace-nowrap pl-2 text-[12.5px] text-muted-foreground">{fmt.date(s.checked_at)}</span>
              </span>
              <span className="mt-3 flex items-baseline gap-2.5">
                <span className="text-[30px] leading-9 font-bold tracking-tight">{fmt.score(s.anomaly_score)}</span>
                <Trend points={upto} className="text-[13px]" />
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const statusOrder: Record<string, number> = { quarantine: 0, attention: 1, ready: 2 };

/** Diagnostics with nothing selected: pick a vehicle right here instead of leaving the page. */
function StartPage({ vehicles }: { vehicles?: VehicleSummary[] }) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const n = latin(text);
  const all = vehicles ?? [];
  const found = text
    ? all.filter((v) => latin(v.vehicle_id).includes(n) || latin(v.garage_no).includes(n) || v.model.toUpperCase().includes(text.toUpperCase()) || v.engine.toUpperCase().includes(text.toUpperCase()))
    : all.filter((v) => v.fleet_status !== "ready").sort((a, b) => statusOrder[a.fleet_status] - statusOrder[b.fleet_status] || (b.latest.score ?? 0) - (a.latest.score ?? 0));
  const shown = found.slice(0, 6);
  const open = (v: VehicleSummary) => navigate({ to: "/", search: { v: v.vehicle_id, s: v.latest.session_id } });
  return (
    <div className="mx-auto flex min-h-[calc(100dvh-6rem)] max-w-[760px] flex-col md:min-h-[calc(100dvh-3.5rem)]">
      <div className="flex flex-1 flex-col justify-center gap-6 py-10">
        <div className="text-center">
          <h1 className="text-[32px] leading-10 font-bold tracking-[-0.02em] sm:text-[38px] sm:leading-[46px]">Какую машину проверяем?</h1>
          <p className="mt-2 text-[17px] text-muted-foreground">Агент получит результат акустической проверки и разберёт его по руководству на двигатель.</p>
        </div>
        <form
          className="composer flex items-center gap-3 rounded-full px-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (found.length === 1 || (text && found.length > 0)) open(found[0]);
          }}
        >
          <Search size={18} className="shrink-0 text-muted-foreground" aria-hidden />
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Госномер, модель или двигатель"
            className="h-14 min-w-0 flex-1 bg-transparent text-[16px] outline-none placeholder:text-muted-foreground"
            aria-label="Найти машину"
          />
        </form>
        <div className="space-y-3">
          <p className="text-center text-[13.5px] font-semibold text-foreground/90">{text ? (found.length ? `Найдено: ${found.length}` : "Ничего не найдено") : "Требуют внимания"}</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {shown.map((v) => (
              <button key={v.vehicle_id} onClick={() => open(v)} className="glass flex flex-col rounded-2xl p-4 text-left transition-colors hover:border-foreground/25 hover:bg-white/10 light:hover:bg-white/80">
                <span className="flex items-center gap-2">
                  <StatusDot level={v.level} label={sessionStatusText(v.latest.status, v.latest.fault_title)} className="-ml-1" />
                  <span className="font-semibold">{v.vehicle_id}</span>
                  <span className="ml-auto pl-2 text-[12.5px] text-muted-foreground">{v.latest.session_id}</span>
                </span>
                <Meta className="mt-1 text-[13px] text-muted-foreground">
                  <span>{v.model}</span>
                  <span>{v.engine}</span>
                </Meta>
                <span className="mt-3 flex items-baseline justify-between gap-2">
                  <span className="truncate text-[13.5px]">{v.latest.fault_title ?? sessionStatusText(v.latest.status, null)}</span>
                  <span className="text-[22px] leading-7 font-bold tracking-tight">{fmt.score(v.latest.score)}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function scrollToBottom() {
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" });
}

export function SessionPage() {
  const search = useSearch({ strict: false }) as { v?: string; s?: string };
  const navigate = useNavigate();
  const vehiclesQ = useQuery({ queryKey: ["vehicles"], queryFn: api.vehicles });
  const vehicle = vehiclesQ.data?.find((v) => v.vehicle_id === search.v);
  const detailQ = useQuery({ queryKey: ["vehicle", search.v], queryFn: () => api.vehicle(search.v!), enabled: !!search.v });
  const sessionId = search.s ?? vehicle?.latest.session_id;
  const session = detailQ.data?.sessions.find((s) => s.session_id === sessionId);
  const ss = useSession();
  const [atBottom, setAtBottom] = useState(true);

  useEffect(() => {
    if (vehicle && sessionId) ss.open(vehicle.vehicle_id, sessionId);
  }, [vehicle, sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (search.v && vehiclesQ.data && !vehicle) navigate({ to: "/", replace: true });
  }, [search.v, vehiclesQ.data, vehicle, navigate]);

  useEffect(() => {
    const onScroll = () => setAtBottom(window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 160);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  // Follow the conversation as new turns and answers arrive.
  const lastQA = ss.qa[ss.qa.length - 1];
  useEffect(() => {
    if (ss.order.length) scrollToBottom();
  }, [ss.order.length, ss.verdict, ss.analysis, lastQA?.a, lastQA?.error, ss.draft?.draft_id, ss.draft?.phase]);

  if (!search.v) return <StartPage vehicles={vehiclesQ.data} />;
  if (!vehicle || !sessionId || ss.vehicleId !== vehicle.vehicle_id || ss.sessionId !== sessionId) return null;

  const v = ss.verdict && ss.verdict.session_id === sessionId ? ss.verdict : null;
  // A warning sign reported in the chat that made the agent order a stop overrides a calmer card action.
  const stopAfter = [...ss.qa].reverse().find((x) => x.a && RED_FLAG.test(x.q) && STOP.test(x.a.text));
  const superseded = v && stopAfter && !(v.status === "anomaly" && v.assessment.urgency === "high") ? stopAfter.q : undefined;
  const status = v?.status ?? null;
  const engine = vehicle.engine;
  const sessionTicket = detailQ.data?.tickets.find((t) => t.request.session_id === sessionId);
  const pick = (sid: string) => navigate({ to: "/", search: { v: vehicle.vehicle_id, s: sid } });

  const top = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="text-[17px] font-bold">{vehicle.vehicle_id}</span>
        <Meta className="ml-1 text-[13.5px] text-muted-foreground">
          <span>{vehicle.model}</span>
          <span>{engine}</span>
        </Meta>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SessionPicker detail={detailQ.data} sessions={vehicle.sessions} current={sessionId} onPick={pick} />
        {ss.order.length > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-9 rounded-full text-muted-foreground" onClick={ss.reset} disabled={!!ss.busy} aria-label="Начать заново">
                <SquarePen />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Начать заново</TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );

  // Welcome state: nothing asked yet.
  if (ss.order.length === 0) {
    return (
      <div className="mx-auto flex min-h-[calc(100dvh-6rem)] max-w-[760px] flex-col md:min-h-[calc(100dvh-3.5rem)]">
        {top}
        <div className="flex flex-1 flex-col justify-center gap-6 py-10">
          <div className="text-center">
            <h1 className="text-[32px] leading-10 font-bold tracking-[-0.02em] sm:text-[38px] sm:leading-[46px]">Проверка {sessionId}</h1>
            <p className="mt-1 text-[17px] text-muted-foreground">
              <Meta className="justify-center gap-x-4">
                {session && <span>{fmt.date(session.checked_at)}</span>}
                <span>{vehicle.model}</span>
                <span>{engine}</span>
              </Meta>
            </p>
          </div>
          <Composer engine={engine} busy={!!ss.busy} onSend={ss.ask} />
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={ss.diagnose} disabled={!!ss.busy}>
              <Stethoscope /> Получить результат диагностики
            </Button>
            {SUGGESTIONS.none.map((q) => (
              <Button key={q} variant="outline" className="glass h-auto min-h-9 max-w-full shrink border-border py-1.5 font-normal whitespace-normal" onClick={() => ss.ask(q)} disabled={!!ss.busy}>
                {q}
              </Button>
            ))}
          </div>
          <div className="pt-10">
            <RecentChecks detail={detailQ.data} current={sessionId} onPick={pick} />
          </div>
        </div>
      </div>
    );
  }

  const turns = ss.order.map((key) => {
    if (key === "diag") {
      return (
        <div key={key} className="space-y-6">
          <UserBubble>
            Получить результат диагностики<span className="ml-3 text-muted-foreground">{sessionId}</span>
          </UserBubble>
          <Assistant>
            {v ? (
              <div className="glass rounded-2xl p-5 sm:p-6">
                <Conclusion v={v} checkedAt={session?.checked_at} superseded={superseded} />
              </div>
            ) : ss.busy === "diagnose" ? (
              <Busy>Получаю результат диагностики…</Busy>
            ) : null}
            {ss.diagError && <Alert>{ss.diagError}</Alert>}
            {v &&
              (ss.analysis ? (
                status === "anomaly" ? (
                  <AnomalyAnalysis reply={ss.analysis} />
                ) : (
                  <div className="space-y-3">
                    <AnswerView text={ss.analysis.text} sources={ss.analysis.sources} grounding={ss.analysis.grounding} />
                    <ToolTrace steps={ss.analysis.tools} />
                  </div>
                )
              ) : ss.busy === "diagnose" ? (
                <Busy>Читаю руководство…</Busy>
              ) : null)}
            {v && !ss.busy && (!ss.analysis || /^Не удалось/.test(ss.analysis.text)) && (
              <Button variant="outline" className="glass" onClick={ss.diagnose}>
                Повторить разбор
              </Button>
            )}
            {status === "check_failed" && ss.analysis && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" className="glass" onClick={() => { const b = document.getElementById("session-select"); b?.scrollIntoView({ block: "center" }); b?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" })); }}>
                  Выбрать другую проверку
                </Button>
                <Hint>Демо-режим: в прототипе записи берутся из тестовых данных заказчика, поэтому новая запись — это следующая проверка этой машины.</Hint>
              </div>
            )}
            {status === "anomaly" && ss.analysis && !ss.order.includes("ticket") && !ss.order.includes("ticket-chat") && (
              <div className="flex flex-wrap items-center gap-2">
                {sessionTicket ? (
                  <p className="text-[14px] text-muted-foreground">
                    По этой проверке уже создана заявка{" "}
                    <Link to="/tickets/$id" params={{ id: sessionTicket.ticket_id }} className="font-semibold text-foreground underline underline-offset-4">
                      {sessionTicket.ticket_id}
                    </Link>
                    . Повторная заявка не создаётся.
                  </p>
                ) : !v?.applicable ? (
                  <p className="text-[14px] text-muted-foreground">Заявка на ремонт не предлагается: тип отклонения нехарактерен для {engine}. Сначала повторите запись.</p>
                ) : (
                  <>
                    <Button onClick={ss.prepareTicket} disabled={!!ss.busy}>
                      <ClipboardPlus /> Подготовить заявку
                    </Button>
                    <Hint>Черновик заполнит агент по результату диагностики и найденным страницам руководства. Перед отправкой его можно исправить.</Hint>
                  </>
                )}
              </div>
            )}
          </Assistant>
        </div>
      );
    }
    if (key === "ticket" || key === "ticket-chat") {
      return (
        <div key={key} className="space-y-6">
          {key === "ticket" && <UserBubble>Подготовь заявку на дефектовку</UserBubble>}
          <Assistant>
            {ss.draft ? (
              <div className="glass rounded-2xl p-5 sm:p-6">
                <TicketDraft
                  key={ss.draft.draft_id}
                  d={ss.draft}
                  onAskConfirm={() => ss.setDraftPhase("confirm")}
                  onBack={() => ss.setDraftPhase("draft")}
                  onConfirm={ss.confirmDraft}
                  onCancel={ss.cancelDraft}
                />
              </div>
            ) : ss.busy === "ticket" ? (
              <Busy>Готовлю черновик заявки…</Busy>
            ) : null}
            {ss.draft?.phase === "cancelled" && (
              <Button variant="outline" className="glass" onClick={ss.prepareTicket} disabled={!!ss.busy}>
                Подготовить новый черновик
              </Button>
            )}
            {ss.busy === "cancel" && <Busy>Отменяю черновик…</Busy>}
            {ss.ticketNote && !ss.busy && <Alert>{ss.ticketNote}</Alert>}
          </Assistant>
        </div>
      );
    }
    const x = ss.qa.find((q) => `qa:${q.id}` === key);
    if (!x) return null;
    return (
      <div key={key} className="space-y-6">
        <UserBubble>{x.q}</UserBubble>
        <Assistant>
          {x.a ? (
            <>
              <AnswerView text={x.a.text} sources={x.a.sources} grounding={x.a.grounding} />
              <ToolTrace steps={x.a.tools} />
            </>
          ) : x.error ? (
            <Alert>{x.error}</Alert>
          ) : (
            <Busy>Ищу в руководстве…</Busy>
          )}
        </Assistant>
      </div>
    );
  });

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-4.5rem)] max-w-[760px] flex-col md:min-h-[calc(100dvh-2rem)]">
      {top}
      <div className="flex-1 space-y-10 pb-8 pt-8">{turns}</div>
      <div className="sticky bottom-0 z-10 -mx-4 px-4 pb-4 pt-10">
        <div className="dock-blur pointer-events-none absolute inset-x-0 bottom-0 top-0 -z-10 xl:-inset-x-[20%]" aria-hidden />
        {!atBottom && (
          <div className="pointer-events-none absolute -top-4 left-1/2 -translate-x-1/2">
            <Button size="icon" variant="outline" className="glass-strong pointer-events-auto size-9" onClick={() => scrollToBottom()} aria-label="Вниз к последнему ответу">
              <ArrowDown />
            </Button>
          </div>
        )}
        {!ss.busy && (
          <div className="mb-2 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
            {SUGGESTIONS[status ?? "none"].filter((q) => !ss.qa.some((x) => x.q === q)).map((q) => (
              <button key={q} type="button" className="glass-strong shrink-0 rounded-full px-3.5 py-1.5 text-[13px] text-muted-foreground hover:text-foreground" onClick={() => ss.ask(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
        <Composer engine={engine} busy={!!ss.busy} onSend={ss.ask} />
        <p className="mt-2 text-center text-[12px] text-muted-foreground">Агент отвечает только по руководствам на {engine}. Сверяйте нормативы по ссылкам на страницы.</p>
      </div>
    </div>
  );
}
