import { Disclosure } from "./common";

export interface ToolStep {
  name: string;
  args: string;
  summary: string;
  ok: boolean;
  ms: number;
  forced?: boolean;
}

/** The search phrase the model chose, if any: proof that the agent formulates its own queries. */
function queryOf(args: string): string | null {
  try {
    const a = JSON.parse(args) as Record<string, unknown>;
    return typeof a.query === "string" ? a.query : null;
  } catch {
    return null;
  }
}

const toolNames: Record<string, string> = {
  run_diagnosis: "Результат диагностики (ML)",
  get_fault_guide: "Руководство по отклонению",
  search_manual: "Поиск по руководству",
  get_vehicle_info: "История ТС",
  prepare_ticket: "Черновик заявки",
  submit_ticket: "Отправка в ТОиР",
  get_fleet_summary: "Сводка по парку",
};

/** Which tools the agent chose for this answer (evidence of the tool-calling agent, kept out of the way). */
export function ToolTrace({ steps }: { steps: ToolStep[] }) {
  if (steps.length === 0) return null;
  const n = steps.length;
  return (
    <Disclosure
      summary={
        <span className="inline-flex gap-3">
          Ход работы агента<span className="opacity-70">{`${n} ${n === 1 ? "шаг" : n < 5 ? "шага" : "шагов"}`}</span>
        </span>
      }
    >
      <ol className="space-y-1.5 text-[14px]">
        {steps.map((s, i) => (
          <li key={i} className="flex flex-wrap gap-x-3">
            <span style={{ color: s.ok ? undefined : "var(--warn)" }}>{toolNames[s.name] ?? s.name}</span>
            <span className="rounded-full border px-2 text-[12px] text-muted-foreground">{s.forced ? "по кнопке" : "выбор агента"}</span>
            {queryOf(s.args) && <span className="text-muted-foreground">«{queryOf(s.args)}»</span>}
            <span className="text-muted-foreground">{s.ms} мс</span>
            <span className="text-muted-foreground">{s.summary}</span>
          </li>
        ))}
      </ol>
    </Disclosure>
  );
}
