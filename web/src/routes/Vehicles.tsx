import { focusDesktopSearch } from "@/hooks/use-mobile";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { api, fmt } from "@/api";
import { Meta, PageHeader, sessionStatusText, Status, Trend, urgencyLevel } from "@/components/common";
import { TrendChart } from "@/components/Verdict";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const latin = (s: string) =>
  s
    .toUpperCase()
    .replace(/\s/g, "")
    .replace(/[АВЕКМНОРСТУХ]/g, (c) => ({ А: "A", В: "B", Е: "E", К: "K", М: "M", Н: "H", О: "O", Р: "P", С: "C", Т: "T", У: "Y", Х: "X" })[c] ?? c);

export function VehiclesPage() {
  const q = useQuery({ queryKey: ["vehicles"], queryFn: api.vehicles });
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const n = latin(text);
  const list = (q.data ?? []).filter(
    (v) => !text || latin(v.vehicle_id).includes(n) || latin(v.garage_no).includes(n) || v.model.toUpperCase().includes(text.toUpperCase()) || v.engine.toUpperCase().includes(text.toUpperCase()),
  );
  return (
    <div className="mx-auto max-w-[1000px]">
      <PageHeader title="Машины" meta={q.data ? `${q.data.length} машин в парке` : undefined} />
      <label className="relative mb-6 block max-w-sm">
        <Search size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <input
          ref={focusDesktopSearch}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Госномер, гаражный №, модель"
          className="glass h-11 w-full rounded-full pl-10 pr-4 outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-[3px] focus:ring-ring/15"
          aria-label="Поиск машины"
        />
      </label>
      {q.isError && <p className="text-muted-foreground">Сервер недоступен.</p>}
      <div className="glass rounded-3xl px-3 py-1.5 sm:px-5">
      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Госномер</TableHead>
            <TableHead className="hidden md:table-cell">Модель</TableHead>
            <TableHead className="hidden md:table-cell">Двигатель</TableHead>
            <TableHead>Последняя проверка</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.map((v) => (
            <TableRow key={v.vehicle_id} className="cursor-pointer" onClick={() => navigate({ to: "/", search: { v: v.vehicle_id } })}>
              <TableCell className="py-3">
                <Link to="/" search={{ v: v.vehicle_id }} className="font-medium" onClick={(e) => e.stopPropagation()}>
                  {v.vehicle_id}
                </Link>
                <span className="ml-2 text-muted-foreground">{v.garage_no}</span>
                <div className="text-muted-foreground md:hidden">
                  <Meta>
                    <span>{v.model}</span>
                    <span>{v.engine}</span>
                  </Meta>
                </div>
              </TableCell>
              <TableCell className="hidden md:table-cell">{v.model}</TableCell>
              <TableCell className="hidden md:table-cell">{v.engine}</TableCell>
              <TableCell className="whitespace-normal">
                <Status level={v.level}>{sessionStatusText(v.latest.status, v.latest.fault_title)}</Status>
                <span className="ml-4 text-muted-foreground">{fmt.dateShort(v.latest.checked_at)}</span>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      </div>
      {q.data && list.length === 0 && <p className="py-6 text-muted-foreground">Ничего не найдено.</p>}
    </div>
  );
}

export function VehiclePage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const q = useQuery({ queryKey: ["vehicle", id], queryFn: () => api.vehicle(id) });
  const navigate = useNavigate();
  if (q.isLoading) return null;
  if (!q.data) return <p className="text-muted-foreground">Машина не найдена.</p>;
  const { vehicle: v, sessions, assessment, tickets } = q.data;
  return (
    <div className="mx-auto max-w-[1000px] space-y-12">
      <PageHeader
        title={v.vehicle_id}
        meta={
          <Meta>
            <span>{v.model}</span>
            <span>{v.engine}</span>
            <span>{v.garage_no}</span>
          </Meta>
        }
        actions={
          <Button asChild size="lg">
            <Link to="/" search={{ v: v.vehicle_id, s: v.latest.session_id }}>
              Открыть последнюю проверку
            </Link>
          </Button>
        }
      />
      <section className="space-y-3">
        <h2 className="text-[17px] font-semibold">Проверки</h2>
        <div className="glass rounded-3xl px-3 py-1.5 sm:px-5">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Проверка</TableHead>
              <TableHead>Дата</TableHead>
              <TableHead>Результат</TableHead>
              <TableHead className="text-right">Оценка</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sessions
              .slice()
              .reverse()
              .map((s) => (
                <TableRow key={s.session_id} className="cursor-pointer" onClick={() => navigate({ to: "/", search: { v: v.vehicle_id, s: s.session_id } })}>
                  <TableCell className="py-3">
                    <Link to="/" search={{ v: v.vehicle_id, s: s.session_id }} onClick={(e) => e.stopPropagation()}>
                      {s.session_id}
                    </Link>
                  </TableCell>
                  <TableCell>{fmt.date(s.checked_at)}</TableCell>
                  <TableCell>
                    <Status level={s.level}>{sessionStatusText(s.status, s.anomaly_title)}</Status>
                  </TableCell>
                  <TableCell className="text-right">
                    <span className="font-semibold">{fmt.score(s.anomaly_score)}</span>{" "}
                    <Trend points={assessment.history.slice(0, assessment.history.findIndex((p) => p.session_id === s.session_id) + 1)} className="ml-1" />
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
        </div>
      </section>
      {assessment.history.length > 1 && (
        <section className="space-y-3">
          <h2 className="text-[17px] font-semibold">Оценка отклонения</h2>
          <div className="glass rounded-3xl p-5 sm:p-6">
            <TrendChart points={assessment.history} text={assessment.trend_text} />
          </div>
        </section>
      )}
      {tickets.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-[17px] font-semibold">Заявки</h2>
          <div className="glass rounded-3xl px-3 py-1.5 sm:px-5">
          <Table>
            <TableBody>
              {tickets.map((t) => (
                <TableRow key={t.ticket_id + t.created_at} className="cursor-pointer" onClick={() => navigate({ to: "/tickets/$id", params: { id: t.ticket_id } })}>
                  <TableCell className="py-3 font-medium">{t.ticket_id}</TableCell>
                  <TableCell>{t.request.session_id}</TableCell>
                  <TableCell>
                    <Status level={urgencyLevel(t.request.urgency)}>{fmt.urgency(t.request.urgency)}</Status>
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground">{fmt.date(t.created_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          </div>
        </section>
      )}
    </div>
  );
}
