import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { api, fmt, type FleetResponse, type FleetStatus } from "@/api";
import { levelVar, PageHeader, Panel, Status, Trend } from "@/components/common";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const ORDER: FleetStatus[] = ["quarantine", "attention", "ready"];
const LEVEL: Record<FleetStatus, "ok" | "warn" | "danger"> = { ready: "ok", attention: "warn", quarantine: "danger" };
type Row = FleetResponse["rows"][number]["row"];

/** One thin bar per vehicle in the group, height = latest anomaly_score (like a utilisation strip). */
function Strip({ rows, level }: { rows: Row[]; level: "ok" | "warn" | "danger" }) {
  return (
    <div className="flex h-10 items-end gap-[3px]" aria-hidden>
      {rows.map((r) => (
        <span key={r.vehicle_id} className="w-[5px] rounded-full" style={{ height: `${Math.max(12, (r.score ?? 0.12) * 100)}%`, background: levelVar[level], opacity: r.score == null ? 0.35 : 1 }} />
      ))}
    </div>
  );
}

/** Latest anomaly_score of every vehicle, sorted, with the 0.5 threshold. */
function ScoreBars({ rows, onPick }: { rows: Row[]; onPick: (id: string) => void }) {
  const sorted = rows.slice().sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  return (
    <div className="relative h-44">
      <div className="absolute inset-x-0 top-1/2 border-t border-dashed border-muted-foreground/50" aria-hidden />
      <span className="absolute -top-0.5 right-0 text-[11px] text-muted-foreground">1,0</span>
      <span className="absolute right-0 top-1/2 -translate-y-full pb-0.5 text-[11px] text-muted-foreground">порог 0,5</span>
      <div className="flex h-full items-end gap-[3px] sm:gap-1">
        {sorted.map((r) => (
          <Tooltip key={r.vehicle_id}>
            <TooltipTrigger asChild>
              <button
                onClick={() => onPick(r.vehicle_id)}
                className="min-w-0 flex-1 rounded-full transition-opacity hover:opacity-80"
                style={{
                  height: `${Math.max(4, (r.score ?? 0.1) * 100)}%`,
                  background: r.score == null ? "transparent" : levelVar[LEVEL[r.fleet_status]],
                  border: r.score == null ? "1px dashed var(--muted-foreground)" : undefined,
                }}
                aria-label={`${r.vehicle_id}: ${fmt.score(r.score)}`}
              />
            </TooltipTrigger>
            <TooltipContent className="text-[12.5px]">
              <span className="inline-flex gap-3">
                <span className="font-semibold">{r.vehicle_id}</span>
                <span>{fmt.score(r.score)}</span>
                <span>{r.fault_title ?? (r.status === "check_failed" ? "сбой записи" : "норма")}</span>
              </span>
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}

export function FleetPage() {
  const q = useQuery({ queryKey: ["fleet"], queryFn: api.fleet, refetchInterval: 30_000 });
  const navigate = useNavigate();
  const [filter, setFilter] = useState<FleetStatus | "open">("open");
  if (q.isLoading) return null;
  if (q.isError || !q.data) return <p className="text-muted-foreground">Сервер недоступен.</p>;
  const { counts, rows, by_engine } = q.data;
  const all = rows.map((r) => r.row);
  const shown = all.filter((r) => (filter === "open" ? r.fleet_status !== "ready" : r.fleet_status === filter));
  const pick = (id: string) => navigate({ to: "/vehicles/$id", params: { id } });
  const engines = Object.entries(by_engine).sort((a, b) => a[0].localeCompare(b[0]));
  const total = q.data.total;

  return (
    <div className="mx-auto max-w-[1180px]">
      <PageHeader title="Парк" meta={`${total} машин по последней акустической проверке`} />
      <div className="grid gap-4 lg:grid-cols-12">
        <Panel title="Состояние" hint="Карантин — высокий приоритет: критичный узел (давление масла, перегрев, цепь ГРМ, компрессор тормозов) с оценкой от 0,7 или оценка от 0,85 с ростом. Остальные отклонения и сбои записи — «требует внимания». Статус — подсказка по последней акустической проверке, а не допуск к выпуску: решение принимает механик по регламенту и осмотру." className="lg:col-span-7">
          <div className="grid grid-cols-3 divide-x [&>*]:min-w-0">
            {ORDER.map((s) => (
              <button key={s} onClick={() => setFilter(filter === s ? "open" : s)} aria-pressed={filter === s} className="min-w-0 px-3 text-left first:pl-0">
                <Status level={LEVEL[s]} className="text-[12.5px] font-medium text-muted-foreground">
                  {fmt.fleetStatus(s)}
                </Status>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-[30px] leading-9 font-bold tracking-tight">{counts[s]}</span>
                  <span className="text-[12.5px] text-muted-foreground">{Math.round((counts[s] / total) * 100)}%</span>
                </div>
                <div className="mt-3 hidden sm:block">
                  <Strip rows={all.filter((r) => r.fleet_status === s)} level={LEVEL[s]} />
                </div>
              </button>
            ))}
          </div>
          <div className="mt-5 flex h-2 gap-1" aria-hidden>
            {ORDER.map((s) => (
              <span key={s} className="rounded-full" style={{ width: `${(counts[s] / total) * 100}%`, background: levelVar[LEVEL[s]] }} />
            ))}
          </div>
        </Panel>

        <Panel title="По двигателям" className="lg:col-span-5">
          <ul className="space-y-2.5 text-[14px]">
            {engines.map(([engine, c]) => {
              const n = (c.ready ?? 0) + (c.attention ?? 0) + (c.quarantine ?? 0);
              return (
                <li key={engine} className="flex items-center gap-3">
                  <span className="shrink-0">{engine}</span>
                  <span className="h-px flex-1 border-t border-dotted border-muted-foreground/40" aria-hidden />
                  {ORDER.map((s) => (
                    <span key={s} className={cn("inline-flex w-9 items-center justify-end gap-1.5 font-semibold", !c[s] && "text-muted-foreground font-normal")}>
                      <span className="size-1.5 rounded-full" style={{ background: levelVar[LEVEL[s]], opacity: c[s] ? 1 : 0.35 }} aria-hidden />
                      {c[s] ?? 0}
                    </span>
                  ))}
                  <span className="w-8 text-right text-muted-foreground">{n}</span>
                </li>
              );
            })}
          </ul>
        </Panel>

        <Panel title="Оценка отклонения по машинам" hint="Последняя оценка anomaly_score каждой машины, по убыванию. Пунктир — сбой записи. Нажмите на столбец, чтобы открыть машину." className="lg:col-span-12">
          <ScoreBars rows={all} onPick={pick} />
        </Panel>

        <Panel
          className="lg:col-span-12"
          title={filter === "open" ? "Требуют решения" : fmt.fleetStatus(filter)}
          action={
            <div className="flex gap-1 rounded-full bg-secondary p-1 text-[13px]">
              {(["open", ...ORDER] as const).map((f) => (
                <button key={f} onClick={() => setFilter(f)} className={cn("rounded-full px-3 py-1 text-muted-foreground", filter === f && "bg-primary font-semibold text-primary-foreground")}>
                  {f === "open" ? "Все" : fmt.fleetStatus(f).split(" ")[0]}
                </button>
              ))}
            </div>
          }
        >
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Машина</TableHead>
                <TableHead className="hidden md:table-cell">Двигатель</TableHead>
                <TableHead>Состояние</TableHead>
                <TableHead className="text-right">Оценка</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Проверка</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((r) => (
                <TableRow key={r.vehicle_id} className="cursor-pointer" onClick={() => pick(r.vehicle_id)}>
                  <TableCell className="py-3">
                    <Link to="/vehicles/$id" params={{ id: r.vehicle_id }} className="font-semibold" onClick={(e) => e.stopPropagation()}>
                      {r.vehicle_id}
                    </Link>
                    <div className="text-muted-foreground">{r.model}</div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">{r.engine}</TableCell>
                  <TableCell className="whitespace-normal">
                    <Status level={r.level}>{r.fault_title ?? (r.status === "check_failed" ? "Сбой записи" : "Норма, оценка повышена")}</Status>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="font-semibold">{fmt.score(r.score)}</div>
                    <Trend points={r.assessment.history} />
                  </TableCell>
                  <TableCell className="hidden text-right text-muted-foreground sm:table-cell">{fmt.dateShort(r.checked_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {shown.length === 0 && <p className="py-4 text-muted-foreground">Нет машин в этой группе.</p>}
        </Panel>
      </div>
    </div>
  );
}
