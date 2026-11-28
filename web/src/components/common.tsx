import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight, Info, TrendingDown, TrendingUp } from "lucide-react";
import type { Level } from "@/api";
import { InfoTooltip, Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export const levelVar: Record<Level, string> = {
  ok: "var(--ok)",
  warn: "var(--warn)",
  danger: "var(--danger)",
  neutral: "var(--neutral)",
};

export function urgencyLevel(u: string): Level {
  return u === "high" ? "danger" : u === "medium" ? "warn" : u === "low" ? "ok" : "neutral";
}

/** Status word that always accompanies the status colour, plus the priority for anomalies. */
export function statusLabel(status: string, urgency?: string): [string, string?] {
  if (status === "normal") return ["Норма"];
  if (status === "check_failed") return ["Сбой записи"];
  return ["Отклонение", urgency === "high" ? "высокий приоритет" : urgency === "low" ? "низкий приоритет" : "средний приоритет"];
}

export function sessionStatusText(status: string, title: string | null): string {
  if (status === "check_failed") return "Сбой записи";
  if (status === "normal") return "Норма";
  return title ?? "Отклонение";
}

/** Small coloured dot + word. The only status mark in the app. */
export function Status({ level, children, className }: { level: Level; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <span className="size-2 shrink-0 rounded-full" style={{ background: levelVar[level] }} aria-hidden />
      {children}
    </span>
  );
}

/** Secondary explanation moved out of the layout into a tooltip. */
export function Hint({ children, label = "Пояснение" }: { children: ReactNode; label?: string }) {
  return (
    <InfoTooltip
      label={label}
      className="max-w-72 text-[13px] leading-5"
      trigger={
        <button type="button" className="inline-grid size-6 shrink-0 place-items-center rounded-full align-middle text-muted-foreground hover:text-foreground pointer-coarse:size-8" aria-label={label}>
          <Info size={15} aria-hidden />
        </button>
      }
    >
      {children}
    </InfoTooltip>
  );
}

export function Disclosure({ summary, children, className }: { summary: ReactNode; children: ReactNode; className?: string }) {
  return (
    <details className={className}>
      <summary className="flex min-h-10 items-center gap-1.5 text-muted-foreground hover:text-foreground">
        <ChevronRight size={16} className="chev shrink-0 transition-transform" aria-hidden />
        <span>{summary}</span>
      </summary>
      <div className="pb-3 pl-[22px] pt-1">{children}</div>
    </details>
  );
}

export function Spinner() {
  return (
    <span className="inline-flex gap-1" aria-hidden>
      <span className="pulse-dot size-1.5 rounded-full bg-current" />
      <span className="pulse-dot size-1.5 rounded-full bg-current [animation-delay:150ms]" />
      <span className="pulse-dot size-1.5 rounded-full bg-current [animation-delay:300ms]" />
    </span>
  );
}

export function Busy({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2.5 text-muted-foreground" role="status">
      <Spinner /> {children}
    </p>
  );
}

export function Alert({ children }: { children: ReactNode }) {
  return (
    <p className="flex gap-2 text-[14px]" role="alert">
      <span className="mt-[7px] size-2 shrink-0 rounded-full" style={{ background: "var(--warn)" }} aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/** Page title block used by every page. */
export function PageHeader({ title, meta, actions }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 pb-8 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0 space-y-1">
        <h1 className="text-[28px] leading-9 font-bold tracking-[-0.02em]">{title}</h1>
        {meta && <p className="text-muted-foreground">{meta}</p>}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="20" fill="var(--sidebar-primary)" />
      <path d="M14 50 L32 13 L50 50 Z" fill="none" stroke="var(--sidebar-primary-foreground)" strokeWidth="5" strokeLinejoin="round" />
      <path d="M24 50 L33 32 M31 50 L38 36 M38 50 L43 40" stroke="var(--sidebar-primary-foreground)" strokeOpacity=".65" strokeWidth="5" strokeLinecap="round" />
    </svg>
  );
}

/** Light theme is opt-in; the default is the dusk look. Returns [isLight, setLight]. */
export function useTheme(): [boolean, (light: boolean) => void] {
  const [light, setLight] = useState(() => document.documentElement.dataset.theme === "light");
  useEffect(() => {
    if (light) document.documentElement.dataset.theme = "light";
    else delete document.documentElement.dataset.theme;
    try {
      localStorage.setItem("appearance", light ? "light" : "dusk");
    } catch {
      /* storage unavailable */
    }
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", light ? "#E8ECEF" : "#0E1520");
  }, [light]);
  return [light, setLight];
}

/** Blurred landscape behind the whole app: sky, low sun haze and three ridges of hills (drawn, not a photo). */
export function Backdrop() {
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden bg-background" aria-hidden>
      <svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" className="absolute inset-0 h-full w-full scale-110 blur-[48px]">
        <defs>
          <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--sky-top)" />
            <stop offset="0.42" stopColor="var(--sky-mid)" />
            <stop offset="0.66" stopColor="var(--haze)" />
            <stop offset="1" stopColor="var(--hill-near)" />
          </linearGradient>
          <radialGradient id="sun" cx="0.62" cy="0.6" r="0.35">
            <stop offset="0" stopColor="var(--sun)" stopOpacity="0.75" />
            <stop offset="1" stopColor="var(--sun)" stopOpacity="0" />
          </radialGradient>
        </defs>
        <rect width="1440" height="900" fill="url(#sky)" />
        <rect width="1440" height="900" fill="url(#sun)" />
        <path d="M0 560 C 180 500 320 520 470 540 C 640 565 760 470 940 500 C 1110 530 1260 470 1440 520 L1440 900 L0 900 Z" fill="var(--hill-far)" opacity="0.85" />
        <path d="M0 650 C 200 600 380 640 560 620 C 760 598 900 670 1080 640 C 1240 615 1340 640 1440 625 L1440 900 L0 900 Z" fill="var(--hill-mid)" />
        <path d="M0 760 C 260 720 420 780 640 750 C 880 718 1060 790 1440 740 L1440 900 L0 900 Z" fill="var(--hill-near)" />
      </svg>
    </div>
  );
}

/** Trading-style change of anomaly_score between the last two scored checks. Rising = worse (red). */
export function Trend({ points, className, icon = true }: { points: { score: number | null }[]; className?: string; icon?: boolean }) {
  // No trend for a check without its own score (e.g. a failed recording).
  if (points.length && points[points.length - 1].score == null) return null;
  const scored = points.filter((p) => p.score != null).map((p) => p.score!);
  if (scored.length < 2) return null;
  const d = scored[scored.length - 1] - scored[scored.length - 2];
  if (Math.abs(d) < 0.005) return <span className={cn("text-[12.5px] font-semibold text-muted-foreground", className)}>0,00</span>;
  const up = d > 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-[12.5px] font-semibold", className)} style={{ color: up ? "var(--danger)" : "var(--ok)" }} title={up ? "Оценка выросла" : "Оценка снизилась"}>
      {icon && <Icon size={14} strokeWidth={2.5} aria-hidden />}
      {(up ? "+" : "−") + Math.abs(d).toFixed(2).replace(".", ",")}
    </span>
  );
}

/** Rounded glass card: the one container of the dashboard style. */
export function Panel({ title, hint, action, children, className }: { title?: ReactNode; hint?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("glass min-w-0 rounded-3xl p-5 sm:p-6", className)}>
      {(title || action) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-1 text-[16px] font-bold">
            {title}
            {hint && <Hint>{hint}</Hint>}
          </h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** Status dot whose meaning is explained on hover. */
export function StatusDot({ level, label, className }: { level: Level; label: string; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("inline-grid size-4 shrink-0 place-items-center", className)} aria-label={label} role="img">
          <span className="size-2 rounded-full" style={{ background: levelVar[level] }} />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-[12.5px]">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

/** Inline metadata separated by spacing, not by dots. */
export function Meta({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={cn("inline-flex flex-wrap items-baseline gap-x-3 gap-y-0.5", className)}>{children}</span>;
}
