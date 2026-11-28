import type { ReactNode } from "react";
import { fmt, type Point, type Verdict } from "@/api";
import { Alert, Disclosure, Hint, Meta, Status, statusLabel } from "./common";

function headline(v: Verdict): string {
  if (v.status === "normal") return "Значимых отклонений не обнаружено";
  if (v.status === "check_failed") return "Заключение не сформировано";
  return v.anomaly_title ?? v.headline;
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-6 gap-y-0.5 sm:grid-cols-[150px_1fr]">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="m-0">{children}</dd>
    </div>
  );
}

/** The conclusion: built only from structured ML fields and the fleet policy. */
export function Conclusion({ v, checkedAt, superseded }: { v: Verdict; checkedAt?: string; superseded?: string }) {
  const [first, ...rest] = v.steps;
  return (
    <section className="appear space-y-6" aria-live="polite">
      {superseded && (
        <Alert>
          <span className="font-semibold">Действие пересмотрено.</span> После вашего сообщения «{superseded}» агент велел прекратить эксплуатацию — следуйте последнему ответу ниже. Акустическая проверка не отменяет того, что видит механик.
        </Alert>
      )}
      <div className="space-y-2">
        <Status level={v.assessment.level} className="text-[14px] font-medium">
          <Meta>
            <span>{statusLabel(v.status, v.assessment.urgency)[0]}</span>
            {statusLabel(v.status, v.assessment.urgency)[1] && <span className="text-muted-foreground">{statusLabel(v.status, v.assessment.urgency)[1]}</span>}
          </Meta>
        </Status>
        <h2 className="text-[24px] leading-8 font-semibold tracking-[-0.01em]">
          {headline(v)}
          <span className="ml-1.5 inline-flex align-middle">
            <Hint label="Откуда заключение">Заключение построено только по данным ML-сервиса акустической диагностики и политике приоритетов парка. Рекомендации агента — ниже, отдельно.</Hint>
          </span>
        </h2>
      </div>

      <dl className="max-w-[72ch] space-y-3">
        {v.status === "check_failed" ? (
          <>
            <Row term="Причина">{v.description || "запись отбракована"}</Row>
            <Row term="Двигатель">состояние не определено, статус неисправности не присваивается</Row>
          </>
        ) : (
          <>
            {v.description && <Row term="Признаки">{v.description}</Row>}
            {v.status === "anomaly" && (
              <Row term="Риск">{v.applicable ? v.assessment.risk_label : "не определён: вероятна ошибка классификации — сначала повторите запись"}</Row>
            )}
          </>
        )}
        {first && (
          <Row term={v.status === "check_failed" ? "Что сделать" : "Действие"}>
            <span className={superseded ? "font-semibold text-muted-foreground line-through" : "font-semibold"}>{first}</span>
            {rest.map((s) => (
              <span key={s} className="block text-muted-foreground">
                {s}
              </span>
            ))}
          </Row>
        )}
      </dl>

      {!v.applicable && v.applicability_note && (
        <Alert>
          {v.applicability_note} Тип отклонения нехарактерен для {v.engine}: возможна ошибка классификации.
        </Alert>
      )}
      {(v.injection_removed?.length ?? 0) > 0 && <Alert>В описании от сервиса диагностики был посторонний служебный текст. Он удалён и на заключение не влияет.</Alert>}

      <Disclosure summary="Данные диагностики">
        <DiagnosticsData v={v} checkedAt={checkedAt} />
      </Disclosure>
    </section>
  );
}

function DiagnosticsData({ v, checkedAt }: { v: Verdict; checkedAt?: string }) {
  const rows: [string, ReactNode][] = [
    ["Статус", v.status],
    ["Тип отклонения", v.anomaly_type ? <Meta className="justify-end"><span className="text-muted-foreground">{v.anomaly_type}</span><span>{v.anomaly_title}</span></Meta> : "—"],
    ["anomaly_score", v.anomaly_score == null ? "—" : `${fmt.score(v.anomaly_score)} (порог 0,5)`],
    ["confidence", fmt.pct(v.confidence)],
    ["Качество записи", fmt.signal(v.signal_quality)],
    ["Модель", v.model_version],
    ["Проверка", <Meta className="justify-end"><span>{v.session_id}</span>{checkedAt && <span className="text-muted-foreground">{fmt.date(checkedAt)}</span>}</Meta>],
  ];
  if (v.assessment.urgency) rows.push(["Приоритет", `${fmt.urgency(v.assessment.urgency)}${v.assessment.reasons.length ? " — " + v.assessment.reasons.join("; ") : ""}`]);
  if (v.assessment.trend_text) rows.push(["Динамика", v.assessment.trend_text]);
  return (
    <div className="space-y-5">
      <dl className="max-w-[560px] text-[14px]">
        {rows.map(([k, val]) => (
          <div key={k} className="flex justify-between gap-6 border-b py-1.5 last:border-0">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="m-0 text-right">{val}</dd>
          </div>
        ))}
      </dl>
      {v.assessment.history.length > 1 && <TrendChart points={v.assessment.history} />}
    </div>
  );
}

/** anomaly_score over the last checks, threshold 0.5; failed recordings drawn as dashed outlines. */
export function TrendChart({ points, text }: { points: Point[]; text?: string }) {
  if (points.length === 0) return null;
  const W = 360;
  const H = 120;
  const pad = { l: 26, r: 6, t: 14, b: 22 };
  const step = (W - pad.l - pad.r) / points.length;
  const bw = Math.min(28, step - 14);
  const y = (v: number) => pad.t + (1 - v) * (H - pad.t - pad.b);
  return (
    <figure className="m-0 max-w-[460px]">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={`Оценка отклонения по проверкам${text ? ": " + text : ""}`}>
        <line x1={pad.l} x2={W - pad.r} y1={y(0)} y2={y(0)} stroke="var(--border)" />
        <line x1={pad.l} x2={W - pad.r} y1={y(0.5)} y2={y(0.5)} stroke="var(--muted-foreground)" strokeOpacity=".5" strokeDasharray="3 4" />
        <text x={pad.l - 6} y={y(0.5) + 3.5} textAnchor="end" fontSize="10" fill="var(--muted-foreground)">
          0,5
        </text>
        {points.map((p, i) => {
          const cx = pad.l + step * i + step / 2;
          const v = p.score ?? 0;
          return (
            <g key={p.session_id}>
              {p.score == null ? (
                <rect x={cx - bw / 2} y={y(0.12)} width={bw} height={y(0) - y(0.12)} rx="6" fill="none" stroke="var(--muted-foreground)" strokeDasharray="2 3" />
              ) : (
                <>
                  <rect x={cx - bw / 2} y={y(v)} width={bw} height={Math.max(2, y(0) - y(v))} rx="6" fill={p.status === "anomaly" ? "var(--danger)" : "var(--ok)"} fillOpacity={p.status === "anomaly" ? 0.9 : 0.55} />
                  <text x={cx} y={y(v) - 5} textAnchor="middle" fontSize="10.5" fill="var(--foreground)">
                    {v.toFixed(2).replace(".", ",")}
                  </text>
                </>
              )}
              <text x={cx} y={H - 6} textAnchor="middle" fontSize="10" fill="var(--muted-foreground)">
                {p.score == null ? "сбой" : fmt.dateShort(p.checked_at)}
              </text>
            </g>
          );
        })}
      </svg>
      {text && <figcaption className="mt-1 text-[14px] text-muted-foreground">{text}</figcaption>}
    </figure>
  );
}
