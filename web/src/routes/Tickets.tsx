import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { api, fmt } from "@/api";
import { Hint, Meta, PageHeader, Status, urgencyLevel } from "@/components/common";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export function TicketsPage() {
  const q = useQuery({ queryKey: ["tickets"], queryFn: api.tickets });
  const navigate = useNavigate();
  const list = (q.data ?? []).slice().sort((a, b) => b.created_at.localeCompare(a.created_at));
  return (
    <div className="mx-auto max-w-[1000px]">
      <PageHeader
        title={
          <span className="inline-flex items-center gap-1">
            Заявки
            <Hint>Заявки, созданные в тестовом API ТОиР из этого приложения. У заглушки ТОиР нет списка заявок, поэтому история хранится локально.</Hint>
          </span>
        }
        meta={q.data ? `${q.data.length} на дефектовку` : undefined}
      />
      {q.data && list.length === 0 && <p className="text-muted-foreground">Заявок пока нет. Их создают из проверки с отклонением.</p>}
      {list.length > 0 && (
        <div className="glass rounded-3xl px-3 py-1.5 sm:px-5">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Номер</TableHead>
              <TableHead>Машина</TableHead>
              <TableHead className="hidden sm:table-cell">Неисправность</TableHead>
              <TableHead>Приоритет</TableHead>
              <TableHead className="hidden text-right sm:table-cell">Создана</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.map((t) => (
              <TableRow key={t.ticket_id + t.created_at} className="cursor-pointer" onClick={() => navigate({ to: "/tickets/$id", params: { id: t.ticket_id } })}>
                <TableCell className="py-3 font-medium">
                  <Link to="/tickets/$id" params={{ id: t.ticket_id }} onClick={(e) => e.stopPropagation()}>
                    {t.ticket_id}
                  </Link>
                </TableCell>
                <TableCell>
                  {t.request.vehicle_id}
                  <span className="ml-3 text-muted-foreground">{t.request.session_id}</span>
                </TableCell>
                <TableCell className="hidden sm:table-cell">{t.request.anomaly_type}</TableCell>
                <TableCell>
                  <Status level={urgencyLevel(t.request.urgency)}>{fmt.urgency(t.request.urgency)}</Status>
                </TableCell>
                <TableCell className="hidden text-right text-muted-foreground sm:table-cell">{fmt.date(t.created_at)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        </div>
      )}
    </div>
  );
}

function Row({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-6 gap-y-0.5 border-b py-3 last:border-0 sm:grid-cols-[150px_1fr]">
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="m-0">{children}</dd>
    </div>
  );
}

export function TicketPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  const q = useQuery({ queryKey: ["tickets"], queryFn: api.tickets });
  const manuals = useQuery({ queryKey: ["manuals"], queryFn: api.manuals });
  // Mock ТОиР restarts numbering, so several tickets can share an id: show the latest.
  const t = (q.data ?? []).filter((x) => x.ticket_id === id).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (q.isLoading) return null;
  if (!t) return <p className="text-muted-foreground">Заявка не найдена.</p>;
  const r = t.request;
  const docFor = (manual: string) => Object.values(manuals.data ?? {}).find((m) => m.manual === manual);
  return (
    <div className="mx-auto max-w-[760px]">
      <PageHeader title={t.ticket_id} meta={
          <Meta>
            <span>Создана {fmt.date(t.created_at)}</span>
            <span>тестовый API ТОиР</span>
          </Meta>
        } />
      <dl className="glass rounded-3xl px-5 py-2 sm:px-6">
        <Row term="Машина">
          <Link to="/" search={{ v: r.vehicle_id, s: r.session_id }} className="underline decoration-border underline-offset-4">
            {r.vehicle_id}
            <span className="ml-3">{r.session_id}</span>
          </Link>
        </Row>
        <Row term="Неисправность">{r.anomaly_type}</Row>
        <Row term="Приоритет">
          <Status level={urgencyLevel(r.urgency)}>{fmt.urgency(r.urgency)}</Status>
        </Row>
        <Row term="Заключение">{r.conclusion}</Row>
        <Row term="Работы">
          <ol className="list-decimal space-y-1 pl-5 marker:text-muted-foreground">
            {r.operations.map((o, i) => (
              <li key={i}>{o}</li>
            ))}
          </ol>
        </Row>
        <Row term="Запчасти">{r.spare_parts.length ? r.spare_parts.join(", ") : <span className="text-muted-foreground">не указаны</span>}</Row>
        <Row term="Документация">
          <ul className="space-y-1">
            {r.references.map((ref) => {
              const m = docFor(ref.manual);
              return (
                <li key={ref.manual + ref.pdf_page}>
                  {m ? (
                    <Link to="/library/$doc/$page" params={{ doc: m.doc_id, page: String(ref.pdf_page) }} search={{}} className="source-link">
                      {m.short}, стр.&nbsp;{ref.pdf_page}
                    </Link>
                  ) : (
                    `${ref.manual}, стр. ${ref.pdf_page}`
                  )}
                </li>
              );
            })}
          </ul>
        </Row>
      </dl>
    </div>
  );
}
