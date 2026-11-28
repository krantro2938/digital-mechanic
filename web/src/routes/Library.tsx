import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router";
import { ArrowLeft, ChevronLeft, ChevronRight, ExternalLink, Quote, Search, X } from "lucide-react";
import { api } from "@/api";
import { Hint, PageHeader } from "@/components/common";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** On a public stand (MANUAL_ACCESS=cited) only pages the agent has cited can be opened. */
export function useCitedOnly() {
  const q = useQuery({ queryKey: ["health"], queryFn: api.health, refetchInterval: 30_000 });
  return q.data?.manual_access === "cited";
}

const pageImg = (doc: string, n: number, thumb = false) => `/api/pages/${doc}/${n}${thumb ? "?size=thumb" : ""}`;

export function LibraryPage() {
  const q = useQuery({ queryKey: ["manuals"], queryFn: api.manuals });
  const list = Object.values(q.data ?? {});
  const citedOnly = useCitedOnly();
  if (citedOnly) {
    return (
      <div className="mx-auto max-w-[1100px]">
        <PageHeader title="Руководства" meta={q.data ? `${list.length} документов` : undefined} />
        <p className="mb-5 max-w-[68ch] text-[14.5px] text-muted-foreground">
          Руководства — документы производителей двигателей. На этом стенде открываются только страницы, на которые ссылается агент в ответе.
        </p>
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4">
          {list.map((m) => (
            <div key={m.doc_id} className="glass rounded-3xl p-4">
              <div className="font-bold">{m.short}</div>
              <div className="mt-0.5 line-clamp-2 text-[13px] text-muted-foreground">{m.engines.join(", ")}</div>
              <div className="mt-2 text-[12.5px] text-muted-foreground">{m.pages} стр.</div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="mx-auto max-w-[1100px]">
      <PageHeader
        title={
          <span className="inline-flex items-center gap-1">
            Руководства
            <Hint>Агент ищет ответы только в руководствах на двигатель выбранной машины. Номера страниц — по PDF, а не печатные.</Hint>
          </span>
        }
        meta={q.data ? `${list.length} документов` : undefined}
      />
      <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-4">
        {list.map((m) => (
          <Link key={m.doc_id} to="/library/$doc/$page" params={{ doc: m.doc_id, page: "1" }} search={{}} className="glass group flex flex-col rounded-3xl p-3 transition-colors hover:bg-accent">
            <div className="overflow-hidden rounded-2xl bg-white">
              <img src={pageImg(m.doc_id, 1)} alt="" loading="lazy" className="aspect-[1/1.32] w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.02]" />
            </div>
            <div className="px-1 pb-1 pt-3">
              <div className="font-bold">{m.short}</div>
              <div className="mt-0.5 line-clamp-2 text-[13px] text-muted-foreground">{m.engines.join(", ")}</div>
              <div className="mt-2 text-[12.5px] text-muted-foreground">{m.pages} стр.</div>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

function Highlight({ text, q }: { text: string; q: string }) {
  if (!q.trim()) return <>{text}</>;
  const re = new RegExp(`(${q.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig");
  return (
    <>
      {text.split(re).map((part, i) =>
        i % 2 ? (
          <mark key={i} className="rounded bg-amber-300/35 px-0.5 text-foreground">
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

function SideCard({ title, icon, children, action }: { title: ReactNode; icon?: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="glass rounded-3xl p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[13.5px] font-bold">
          {icon}
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

interface SearchHit {
  page: number;
  section: string;
  snippet: string;
  matches: number;
}

/** Manual viewer: thumbnails on the left, all pages in one scroll, full-text search and the cited fragment on the right. */
export function ManualPage() {
  const { doc, page } = useParams({ strict: false }) as { doc: string; page: string };
  const { chunk } = useSearch({ strict: false }) as { chunk?: string };
  const router = useRouter();
  const navigate = useNavigate();
  const manuals = useQuery({ queryKey: ["manuals"], queryFn: api.manuals });
  const m = manuals.data?.[doc];
  const total = m?.pages ?? 0;
  const start = Math.max(1, Number(page) || 1);
  const c = useQuery({ queryKey: ["chunk", chunk], queryFn: () => api.chunk(chunk!), enabled: !!chunk });
  const [current, setCurrent] = useState(start);
  const [pageInput, setPageInput] = useState(String(start));
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const thumbs = useRef<HTMLDivElement>(null);
  const programmatic = useRef(false);
  const canBack = window.history.length > 1;
  const citedOnly = useCitedOnly();

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);
  const results = useQuery({
    queryKey: ["doc-search", doc, debounced],
    queryFn: () => fetch(`/api/manuals/${doc}/search?q=${encodeURIComponent(debounced)}`).then((r) => r.json() as Promise<SearchHit[]>),
    enabled: debounced.length >= 2,
  });

  const jump = (n: number, smooth = true) => {
    const target = Math.min(Math.max(1, n), total || n);
    const el = scroller.current?.querySelector<HTMLElement>(`[data-page="${target}"]`);
    if (!el || !scroller.current) return;
    programmatic.current = true;
    scroller.current.scrollTo({ top: el.offsetTop - 12, behavior: smooth ? "smooth" : "auto" });
    setCurrent(target);
    setTimeout(() => (programmatic.current = false), smooth ? 700 : 50);
  };

  // Open at the requested page once the page list exists.
  useEffect(() => {
    if (total) requestAnimationFrame(() => jump(start, false));
  }, [doc, total]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track the page in view.
  useEffect(() => {
    const root = scroller.current;
    if (!root || !total) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (programmatic.current) return;
        const best = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (best) setCurrent(Number((best.target as HTMLElement).dataset.page));
      },
      { root, threshold: [0.25, 0.5, 0.75] },
    );
    root.querySelectorAll("[data-page]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [doc, total]);

  // Keep the URL, the page box and the thumbnail rail in step with the page in view.
  useEffect(() => {
    setPageInput(String(current));
    const rail = thumbs.current;
    const th = rail?.querySelector<HTMLElement>(`[data-thumb="${current}"]`);
    if (rail && th && (th.offsetTop < rail.scrollTop || th.offsetTop + th.offsetHeight > rail.scrollTop + rail.clientHeight)) {
      rail.scrollTo({ top: th.offsetTop - rail.clientHeight / 2 + th.offsetHeight / 2 });
    }
    const t = setTimeout(() => navigate({ to: "/library/$doc/$page", params: { doc, page: String(current) }, search: chunk ? { chunk } : {}, replace: true, resetScroll: false }), 300);
    return () => clearTimeout(t);
  }, [current, total]); // eslint-disable-line react-hooks/exhaustive-deps

  const pages = useMemo(() => (citedOnly ? [start] : Array.from({ length: total }, (_, i) => i + 1)), [total, citedOnly, start]);
  const fragment = c.data && c.data.doc_id === doc ? c.data : null;

  const side = (
    <div className="space-y-3">
      {debounced.length >= 2 && (
        <SideCard
          title={results.data ? `Найдено на ${results.data.length} стр.` : "Поиск…"}
          icon={<Search size={14} />}
          action={
            <button onClick={() => setQuery("")} className="grid size-6 place-items-center rounded-full text-muted-foreground hover:text-foreground" aria-label="Очистить поиск">
              <X size={14} />
            </button>
          }
        >
          {results.data?.length === 0 && <p className="text-[13.5px] text-muted-foreground">В этом руководстве ничего не найдено.</p>}
          <ul className="-mx-1 max-h-[55dvh] space-y-1 overflow-y-auto">
            {results.data?.map((r) => (
              <li key={r.page}>
                <button onClick={() => jump(r.page)} className={cn("w-full rounded-2xl px-2.5 py-2 text-left hover:bg-accent", current === r.page && "bg-accent")}>
                  <span className="flex items-baseline justify-between gap-2 text-[13px]">
                    <span className="font-bold">стр. {r.page}</span>
                    {r.matches > 1 && <span className="text-muted-foreground">{r.matches} совп.</span>}
                  </span>
                  {r.section && <span className="block truncate text-[12px] text-muted-foreground">{r.section}</span>}
                  <span className="mt-0.5 line-clamp-3 block text-[12.5px] leading-5">
                    <Highlight text={r.snippet} q={debounced} />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </SideCard>
      )}
      {fragment && (
        <SideCard
          title="Цитата из ответа агента"
          icon={<Quote size={14} />}
          action={
            current !== fragment.page ? (
              <button onClick={() => jump(fragment.page)} className="rounded-full px-2 py-0.5 text-[12px] font-semibold text-muted-foreground hover:bg-accent hover:text-foreground">
                к стр. {fragment.page}
              </button>
            ) : (
              <span className="text-[12px] text-muted-foreground">стр. {fragment.page}</span>
            )
          }
        >
          {fragment.section && <p className="mb-1 text-[12.5px] font-semibold text-muted-foreground">{fragment.section}</p>}
          <p className="max-h-[40dvh] overflow-y-auto text-[13.5px] leading-6">{fragment.text}</p>
        </SideCard>
      )}
      {m && (
        <SideCard title="О документе">
          <p className="text-[13px] leading-5">{m.title}</p>
          <dl className="mt-3 space-y-1 text-[12.5px]">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Обозначение</dt>
              <dd className="m-0 text-right">{m.manual}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Двигатели</dt>
              <dd className="m-0 text-right">{m.engines.join(", ")}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">Страниц</dt>
              <dd className="m-0">{m.pages}</dd>
            </div>
          </dl>
        </SideCard>
      )}
    </div>
  );

  return (
    <div className="flex h-[calc(100dvh-6rem)] flex-col gap-4 md:h-[calc(100dvh-3.5rem)]">
      <div className="flex flex-wrap items-center gap-2">
        {canBack && (
          <Button variant="ghost" size="icon" className="text-muted-foreground" onClick={() => router.history.back()} aria-label="Назад">
            <ArrowLeft />
          </Button>
        )}
        <div className="mr-auto min-w-0">
          <div className="text-[17px] font-bold">{m?.short ?? doc}</div>
          <div className="hidden truncate text-[12.5px] text-muted-foreground sm:block sm:max-w-[420px]">{m?.title}</div>
        </div>
        {!citedOnly && (
        <div className="glass flex h-10 items-center gap-1 rounded-full px-1">
          <Button variant="ghost" size="icon" className="size-8" onClick={() => jump(current - 1)} disabled={current <= 1} aria-label="Предыдущая страница">
            <ChevronLeft />
          </Button>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              jump(Number(pageInput) || current);
            }}
            className="flex items-center gap-1.5 text-[13.5px]"
          >
            <input
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
              onBlur={() => setPageInput(String(current))}
              inputMode="numeric"
              className="h-7 w-11 rounded-full bg-secondary text-center font-semibold outline-none focus:ring-2 focus:ring-ring/50"
              aria-label="Номер страницы"
            />
            <span className="pr-1 text-muted-foreground">из {total || "…"}</span>
          </form>
          <Button variant="ghost" size="icon" className="size-8" onClick={() => jump(current + 1)} disabled={!!total && current >= total} aria-label="Следующая страница">
            <ChevronRight />
          </Button>
        </div>
        )}
        {!citedOnly && (
        <label className="glass relative flex h-10 w-full items-center rounded-full sm:w-64">
          <Search size={15} className="pointer-events-none absolute left-3.5 text-muted-foreground" aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск по руководству"
            className="h-full w-full rounded-full bg-transparent pl-10 pr-3 text-[13.5px] outline-none placeholder:text-muted-foreground"
            aria-label="Поиск по руководству"
          />
        </label>
        )}
        {!citedOnly && (
        <Button asChild variant="outline" className="glass h-10">
          <a href={`/manuals/${doc}#page=${current}`} target="_blank" rel="noreferrer">
            <ExternalLink /> PDF
          </a>
        </Button>
        )}
        {citedOnly && <span className="text-[13px] text-muted-foreground">стр. {start} из {total || "…"}</span>}
      </div>

      <div className={cn("grid min-h-0 flex-1 gap-4", citedOnly ? "xl:grid-cols-[minmax(0,1fr)_300px]" : "md:grid-cols-[132px_minmax(0,1fr)] xl:grid-cols-[132px_minmax(0,1fr)_300px]")}>
        <div ref={thumbs} className={cn("glass relative hidden min-h-0 overflow-y-auto rounded-3xl p-2 [scrollbar-width:thin]", !citedOnly && "md:block")}>
          {pages.map((n) => (
            <button
              key={n}
              data-thumb={n}
              onClick={() => jump(n)}
              className="mb-1.5 block w-full rounded-2xl p-1.5 text-center hover:bg-accent"
              aria-label={`Страница ${n}`}
              aria-current={current === n ? "page" : undefined}
            >
              <span className={cn("block overflow-hidden rounded-lg bg-white transition-shadow", current === n ? "ring-2 ring-foreground" : "ring-1 ring-border")}>
                <img src={pageImg(doc, n, true)} alt="" loading="lazy" className="aspect-[1/1.414] w-full object-cover object-top" />
              </span>
              <span className={cn("mt-1 block text-[12px]", current === n ? "font-bold text-foreground" : "text-muted-foreground")}>{n}</span>
            </button>
          ))}
        </div>

        <div ref={scroller} className="relative min-h-0 overflow-y-auto rounded-3xl [scrollbar-width:thin]">
          <div className="mx-auto max-w-[860px] space-y-4 pb-4 xl:hidden">{side}</div>
          <div className="mx-auto max-w-[860px] space-y-4 pb-4">
            {pages.map((n) => (
              <div key={n} data-page={n} className="relative overflow-hidden rounded-3xl bg-white shadow-[0_10px_40px_-16px_rgba(0,0,0,0.5)]">
                <img src={pageImg(doc, n)} alt={`Страница ${n}`} loading="lazy" className="aspect-[1/1.414] w-full object-contain" />
                <span className="absolute bottom-3 right-3 rounded-full bg-black/55 px-2.5 py-0.5 text-[12px] font-semibold text-white backdrop-blur">
                  {n} / {total || "…"}
                </span>
              </div>
            ))}
          </div>
        </div>

        <aside className="hidden min-h-0 overflow-y-auto [scrollbar-width:thin] xl:block">{side}</aside>
      </div>
    </div>
  );
}
