import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { BookOpen } from "lucide-react";
import type { Grounding, Source } from "@/api";

export type SectionKey = "observations" | "hypotheses" | "checks" | "repair" | "limits" | "other";

const SECTION_KEYS: [RegExp, SectionKey][] = [
  [/^наблюд/i, "observations"],
  [/^гипотез|^причин|^возможн\w* причин/i, "hypotheses"],
  [/^проверк|^как повторить/i, "checks"],
  [/^возможн\w* ремонт|^ремонт/i, "repair"],
  [/^огранич/i, "limits"],
];

export interface Section {
  key: SectionKey;
  heading: string;
  lines: string[];
}

export interface ParsedAnswer {
  intro: string[];
  sections: Section[];
}

/** Splits the agent's markdown answer into its ### sections. */
export function parseAnswer(text: string): ParsedAnswer {
  const out: ParsedAnswer = { intro: [], sections: [] };
  let cur: string[] = out.intro;
  for (const raw of text.split("\n")) {
    const h = raw.match(/^\s*#{1,4}\s*(.+?)\s*:?\s*$/) ?? raw.match(/^\s*\*\*([^*]{3,40})\*\*\s*:?\s*$/);
    if (h) {
      const heading = h[1].replace(/\*\*/g, "").trim();
      const key = SECTION_KEYS.find(([re]) => re.test(heading))?.[1] ?? "other";
      const s: Section = { key, heading, lines: [] };
      out.sections.push(s);
      cur = s.lines;
    } else {
      cur.push(raw);
    }
  }
  out.sections = out.sections.filter((s) => s.lines.some((l) => l.trim()));
  return out;
}

export function hasContent(lines: string[] | undefined): boolean {
  return !!lines && lines.some((l) => l.trim());
}

/** Manual + PDF page; opens the source page. */
export function SourceLink({ source }: { source: Source }) {
  return (
    <Link
      to="/library/$doc/$page"
      params={{ doc: source.doc_id, page: String(source.page) }}
      search={{ chunk: source.chunk_id }}
      className="source-chip"
      title={`${source.manual}, стр. ${source.page}${source.section ? ", " + source.section : ""}`}
    >
      <BookOpen size={12} aria-hidden />
      <span>{source.short}</span>
      <span className="ml-1 font-medium text-muted-foreground">стр. {source.page}</span>
    </Link>
  );
}

/** Inline formatting: **bold** and [S#] citation markers → source links. */
function inline(text: string, sources: Map<string, Source>, key: string, seen = new Set<string>()): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*(.+?)\*\*|\s*\[(S\d+(?:\s*[,;]\s*S\d+)*)\]/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) {
      out.push(
        <strong key={`${key}b${i++}`} className="font-semibold">
          {m[1]}
        </strong>,
      );
    } else {
      for (const a of m[2].match(/S\d+/g) ?? []) {
        const s = sources.get(a);
        if (!s || seen.has(`${s.doc_id}:${s.page}`)) continue;
        seen.add(`${s.doc_id}:${s.page}`);
        out.push(" ", <SourceLink key={`${key}c${i++}`} source={s} />);
      }
    }
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

interface Item {
  ordered: boolean;
  text: string;
}

function toItems(lines: string[]): (Item | string)[] {
  const out: (Item | string)[] = [];
  for (const raw of lines) {
    const ol = raw.match(/^\s*\d+[.)]\s+(.*)$/);
    const ul = raw.match(/^\s*[-*•]\s+(.*)$/);
    if (ol || ul) {
      out.push({ ordered: !!ol, text: (ol ?? ul)![1] });
    } else if (/^\s+\S/.test(raw) && out.length && typeof out[out.length - 1] !== "string") {
      (out[out.length - 1] as Item).text += " " + raw.trim();
    } else if (raw.trim()) {
      out.push(raw.trim());
    }
  }
  return out;
}

const isTableLine = (l: string) => /^\s*\|.*\|\s*$/.test(l);
const cells = (l: string) =>
  l
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.replace(/\\\|/g, "|").trim());

/** A markdown table from the agent, scrollable on its own so it never widens the chat. */
function MdTable({ rows, map, k }: { rows: string[]; map: Map<string, Source>; k: string }) {
  // Drop the |---|---| separator row.
  const [head, ...rest] = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r));
  if (!head) return null;
  return (
    <div className="max-w-full overflow-x-auto rounded-2xl border">
      <table className="w-full text-[13.5px]">
        <thead>
          <tr className="border-b">
            {cells(head).map((c, i) => (
              <th key={i} className="whitespace-nowrap px-3 py-2 text-left font-medium text-muted-foreground">
                {inline(c, map, `${k}h${i}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rest.map((r, j) => (
            <tr key={j} className="border-b last:border-0">
              {cells(r).map((c, i) => (
                <td key={i} className="px-3 py-2 align-top">
                  {inline(c, map, `${k}r${j}c${i}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Paragraphs, bullet lists and tables. */
export function Prose({ lines, sources }: { lines: string[]; sources: Source[] }) {
  const map = new Map(sources.map((s) => [s.alias, s]));
  // Tables first: split the lines into table blocks and the rest.
  const blocks: { table: boolean; lines: string[] }[] = [];
  for (const l of lines) {
    const t = isTableLine(l);
    const last = blocks[blocks.length - 1];
    if (last && last.table === t) last.lines.push(l);
    else blocks.push({ table: t, lines: [l] });
  }
  if (blocks.some((b) => b.table)) {
    return (
      <div className="max-w-[68ch] space-y-2">
        {blocks.map((b, i) => (b.table ? <MdTable key={i} rows={b.lines} map={map} k={`t${i}`} /> : <Prose key={i} lines={b.lines} sources={sources} />))}
      </div>
    );
  }
  const nodes: ReactNode[] = [];
  let list: string[] = [];
  const flush = (k: number) => {
    if (!list.length) return;
    const items = list;
    list = [];
    nodes.push(
      <ul key={`u${k}`} className="list-disc space-y-1 pl-5 marker:text-muted-foreground">
        {items.map((t, j) => (
          <li key={j}>{inline(t, map, `u${k}-${j}`)}</li>
        ))}
      </ul>,
    );
  };
  toItems(lines).forEach((it, k) => {
    if (typeof it === "string") {
      flush(k);
      nodes.push(<p key={`p${k}`}>{inline(it, map, `p${k}`)}</p>);
    } else {
      list.push(it.text);
    }
  });
  flush(-1);
  return <div className="max-w-[68ch] space-y-2">{nodes}</div>;
}

/** Numbered sequence of checks; every procedure keeps its manual + page link. */
export function CheckList({ lines, sources, needSources = true }: { lines: string[]; sources: Source[]; needSources?: boolean }) {
  const map = new Map(sources.map((s) => [s.alias, s]));
  const items = toItems(lines).map((it) => (typeof it === "string" ? it : it.text));
  return (
    <ol className="max-w-[68ch] space-y-4">
      {items.map((t, i) => (
        <li key={i} className="grid grid-cols-[22px_1fr] gap-2">
          <span className="text-muted-foreground">{i + 1}.</span>
          <span>
            {inline(t, map, `c${i}`)}
            {needSources && !(t.match(/S\d+/g) ?? []).some((a) => map.has(a)) && <span className="ml-1.5 text-[12.5px] text-muted-foreground">источник не указан</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function GroundingNote({ grounding }: { grounding?: Grounding }) {
  if (!grounding || grounding.checked === 0 || grounding.ok) return null;
  return (
    <p className="text-[14px]" style={{ color: "var(--warn)" }}>
      Не подтверждено источником: {[...(grounding.unverified ?? []), ...(grounding.foreign_models ?? [])].join(", ")}. Сверьтесь с руководством.
    </p>
  );
}

export function isRefusal(text: string, sources: Source[]): boolean {
  return sources.length === 0 && /сведений[^.]{0,60}нет|нет сведений|нет данных|данных недостаточно/i.test(text);
}

/** Follow-up answer: sections as plain headings, explicit "no source" state. */
export function AnswerView({ text, sources, grounding }: { text: string; sources: Source[]; grounding?: Grounding }) {
  const parsed = parseAnswer(text);
  return (
    <div className="space-y-4">
      {isRefusal(text, sources) && <p className="font-medium">Подходящего источника в руководстве нет.</p>}
      {hasContent(parsed.intro) && <Prose lines={parsed.intro} sources={sources} />}
      {parsed.sections.map((s, i) => (
        <section key={i} className="space-y-1.5">
          <h4 className="text-muted-foreground">{s.heading}</h4>
          {s.key === "checks" ? (
            // Re-recording instructions are about the microphone, not manual procedures.
            <CheckList lines={s.lines} sources={sources} needSources={!/повтор\S*\s+запис/i.test(s.heading)} />
          ) : (
            <Prose lines={s.lines} sources={sources} />
          )}
        </section>
      ))}
      <GroundingNote grounding={grounding} />
    </div>
  );
}
