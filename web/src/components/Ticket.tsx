import { useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { fmt, type Source, type TicketRequest } from "@/api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { SourceLink } from "./Answer";
import { Hint, levelVar, Spinner, urgencyLevel } from "./common";

export interface DraftState {
  draft_id: string;
  request: TicketRequest;
  sources: Source[];
  fault_title: string | null;
  urgency_reasons: string[];
  policy_urgency: TicketRequest["urgency"];
  phase: "draft" | "confirm" | "sending" | "created" | "cancelled";
  ticket_id?: string;
}

export interface DraftEdits {
  conclusion: string;
  urgency: TicketRequest["urgency"];
  operations: string[];
  spare_parts: string[];
  references: TicketRequest["references"];
}

const fieldCls =
  "auto w-full resize-none rounded-xl border border-input bg-muted px-3 py-2 leading-6 outline-none transition-colors focus:border-ring focus:ring-[3px] focus:ring-ring/15 disabled:border-transparent disabled:bg-transparent disabled:px-0";

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-x-6 gap-y-1.5 py-3 sm:grid-cols-[150px_1fr]">
      <div className="flex items-start gap-1 text-muted-foreground sm:pt-2">
        {label}
        {hint && <Hint>{hint}</Hint>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function ListEditor({ items, onChange, placeholder, addLabel, disabled }: { items: string[]; onChange: (x: string[]) => void; placeholder: string; addLabel: string; disabled: boolean }) {
  return (
    <div className="space-y-2">
      {items.map((it, i) => (
        <div key={i} className="flex items-start gap-1">
          <textarea
            className={fieldCls}
            rows={1}
            value={it}
            placeholder={placeholder}
            disabled={disabled}
            onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))}
            aria-label={`${placeholder} ${i + 1}`}
          />
          {!disabled && (
            <Button type="button" variant="ghost" size="icon" className="text-muted-foreground" onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label={`Удалить пункт ${i + 1}`}>
              <X />
            </Button>
          )}
        </div>
      ))}
      {!disabled && (
        <Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={() => onChange([...items, ""])}>
          <Plus /> {addLabel}
        </Button>
      )}
    </div>
  );
}

const URGENCY: TicketRequest["urgency"][] = ["low", "medium", "high"];

export function TicketDraft({
  d,
  onConfirm,
  onAskConfirm,
  onBack,
  onCancel,
}: {
  d: DraftState;
  onAskConfirm: () => void;
  onConfirm: (edits: DraftEdits) => void;
  onBack: () => void;
  onCancel: () => void;
}) {
  const r = d.request;
  const [conclusion, setConclusion] = useState(r.conclusion);
  const [urgency, setUrgency] = useState(r.urgency);
  const [ops, setOps] = useState(r.operations);
  const [parts, setParts] = useState(r.spare_parts);
  const [refs, setRefs] = useState<Set<string>>(() => new Set(d.sources.map((s) => `${s.manual}|${s.page}`)));
  const [showJSON, setShowJSON] = useState(false);
  const locked = d.phase !== "draft";
  const created = d.phase === "created";

  const edits: DraftEdits = {
    conclusion,
    urgency,
    operations: ops.map((x) => x.trim()).filter(Boolean),
    spare_parts: parts.map((x) => x.trim()).filter(Boolean),
    references: r.references.filter((x) => refs.has(`${x.manual}|${x.pdf_page}`)),
  };
  const problem = !conclusion.trim() ? "Заполните заключение." : edits.operations.length === 0 ? "Добавьте хотя бы одну работу." : edits.references.length === 0 ? "Оставьте хотя бы одну ссылку на руководство." : "";

  if (d.phase === "cancelled") return <p className="text-muted-foreground">Черновик отменён.</p>;

  return (
    <div className="space-y-4">
      {created && (
        <div className="appear" role="status">
          <p className="flex items-center gap-2 text-[14px] text-muted-foreground">
            <span className="size-2 rounded-full" style={{ background: "var(--ok)" }} aria-hidden />
            Заявка зарегистрирована в ТОиР
            <Hint>Номер получен из ответа тестового API ТОиР. Повторная отправка этой заявки заблокирована.</Hint>
          </p>
          <p className="text-[34px] leading-10 font-bold tracking-[-0.02em]">{d.ticket_id}</p>
        </div>
      )}

      <fieldset disabled={locked} className="m-0 min-w-0 divide-y border-0 p-0">
        <legend className="sr-only">Черновик заявки на дефектовку</legend>
        <Field label="Машина">
          <p className="sm:pt-2">
            <span className="inline-flex gap-3">
              <span>{r.vehicle_id}</span>
              <span className="text-muted-foreground">проверка {r.session_id}</span>
            </span>
          </p>
        </Field>
        <Field label="Неисправность" hint="Из результата диагностики, не редактируется.">
          <p className="sm:pt-2">
            {d.fault_title} <span className="text-muted-foreground">({r.anomaly_type})</span>
          </p>
        </Field>
        <Field label="Заключение">
          <textarea className={fieldCls} rows={2} value={conclusion} onChange={(e) => setConclusion(e.target.value)} aria-label="Заключение" />
        </Field>
        <Field label="Приоритет" hint={`По политике парка: ${fmt.urgency(d.policy_urgency)}${d.urgency_reasons.length ? " — " + d.urgency_reasons.join("; ") : ""}.`}>
          <div className="inline-flex rounded-full border p-1" role="radiogroup" aria-label="Приоритет">
            {URGENCY.map((u) => (
              <label
                key={u}
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center gap-2 rounded-full px-3.5 text-[14px] text-muted-foreground has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
                  urgency === u && "bg-primary font-semibold text-primary-foreground",
                )}
              >
                <input type="radio" name={`urg-${d.draft_id}`} className="sr-only" checked={urgency === u} onChange={() => setUrgency(u)} />
                <span className="size-2 rounded-full" style={{ background: levelVar[urgencyLevel(u)] }} aria-hidden />
                {fmt.urgency(u)[0].toUpperCase() + fmt.urgency(u).slice(1)}
              </label>
            ))}
          </div>
        </Field>
        <Field label="Работы">
          <ListEditor items={ops} onChange={setOps} placeholder="Работа" addLabel="Добавить работу" disabled={locked} />
        </Field>
        <Field label="Запчасти">
          {parts.length === 0 && locked ? <p className="text-muted-foreground sm:pt-2">не указаны</p> : <ListEditor items={parts} onChange={setParts} placeholder="Запчасть" addLabel="Добавить запчасть" disabled={locked} />}
        </Field>
        <Field label="Документация" hint="Ссылки можно убрать, но не добавить: они взяты из найденных страниц руководства.">
          <ul className="space-y-1 sm:pt-1.5">
            {d.sources.map((s) => {
              const key = `${s.manual}|${s.page}`;
              return (
                <li key={key} className="flex min-h-8 items-center gap-2.5">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--primary)]"
                    checked={refs.has(key)}
                    onChange={(e) => {
                      const next = new Set(refs);
                      if (e.target.checked) next.add(key);
                      else next.delete(key);
                      setRefs(next);
                    }}
                    aria-label={`Включить ссылку ${s.short}, стр. ${s.page}`}
                  />
                  <SourceLink source={s} />
                  <span className="truncate text-[14px] text-muted-foreground">{s.section}</span>
                </li>
              );
            })}
          </ul>
        </Field>
      </fieldset>

      {!created && (
        <div className="space-y-3 pt-2">
          {d.phase === "draft" && (
            <>
              {problem && <p className="text-[14px]" style={{ color: "var(--warn)" }}>{problem}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <Button size="lg" onClick={onAskConfirm} disabled={!!problem}>
                  Отправить в ТОиР
                </Button>
                <Button size="lg" variant="ghost" onClick={onCancel}>
                  Отменить
                </Button>
                <Hint>Отправка идёт в тестовый API ТОиР (заглушка заказчика). До подтверждения ничего не отправляется.</Hint>
              </div>
            </>
          )}
          {(d.phase === "confirm" || d.phase === "sending") && (
            <div className="appear space-y-3" role="alertdialog" aria-label="Подтверждение отправки">
              <p className="font-medium">Отправить заявку в ТОиР? Изменить её после отправки нельзя.</p>
              <div className="flex flex-wrap gap-2">
                <Button size="lg" onClick={() => onConfirm(edits)} disabled={d.phase === "sending"} autoFocus>
                  {d.phase === "sending" ? (
                    <>
                      <Spinner /> Отправляю…
                    </>
                  ) : (
                    "Подтвердить отправку"
                  )}
                </Button>
                <Button size="lg" variant="outline" onClick={onBack} disabled={d.phase === "sending"}>
                  Вернуться к правке
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      <button type="button" className="text-[13px] text-muted-foreground hover:text-foreground" onClick={() => setShowJSON(!showJSON)} aria-expanded={showJSON}>
        {showJSON ? "Скрыть JSON" : "JSON для ТОиР"}
      </button>
      {showJSON && <pre className="overflow-x-auto rounded-xl bg-muted p-3 font-mono text-[12px] leading-5">{JSON.stringify({ ...r, ...(created ? {} : edits) }, null, 2)}</pre>}
    </div>
  );
}
