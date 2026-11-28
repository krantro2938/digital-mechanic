import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, Link, Outlet, RouterProvider, useRouterState } from "@tanstack/react-router";
import { cn } from "./lib/utils";
import { BookOpen, ClipboardList, LayoutGrid, MessageSquareText, Moon, PanelLeftClose, PanelLeftOpen, Plus, Stethoscope, Sun, Truck } from "lucide-react";
import { api } from "./api";
import { Backdrop, Logo, useTheme } from "./components/common";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "./components/ui/sidebar";
import { InfoTooltip, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./components/ui/tooltip";
import { FleetPage } from "./routes/Fleet";
import { LibraryPage, ManualPage, useCitedOnly } from "./routes/Library";
import { SessionPage } from "./routes/Session";
import { TicketPage, TicketsPage } from "./routes/Tickets";
import { VehiclePage, VehiclesPage } from "./routes/Vehicles";
import { SessionProvider, useSession } from "./session";
import "./styles.css";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1 } } });

function Health() {
  const q = useQuery({ queryKey: ["health"], queryFn: api.health, refetchInterval: 30_000 });
  if (!q.data) return null;
  const ok = q.data.services.ml && q.data.services.toir && q.data.llm.length > 0;
  return (
    <InfoTooltip
      label="Состояние сервисов"
      className="rounded-2xl px-3 py-2 text-[12.5px]"
      trigger={
        <button type="button" aria-label="Состояние сервисов" className="flex h-8 w-full items-center gap-2 overflow-hidden rounded-full px-2 text-[13px] text-muted-foreground hover:text-foreground">
          <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
            <span className="size-2 rounded-full" style={{ background: ok ? "var(--ok)" : "var(--warn)" }} />
          </span>
          <span className="truncate group-data-[collapsible=icon]:hidden">{ok ? "Сервисы на связи" : "Нет связи с сервисом"}</span>
        </button>
      }
    >
      <ul className="space-y-1">
        {(
          [
            ["Диагностика", q.data.services.ml, q.data.endpoints?.ml],
            ["ТОиР", q.data.services.toir, q.data.endpoints?.toir],
            ["Модель", q.data.llm.length > 0, undefined],
          ] as [string, boolean, string | undefined][]
        ).map(([name, up, url]) => (
          <li key={name} className="flex items-center gap-2">
            <span className="size-1.5 rounded-full" style={{ background: up ? "var(--ok)" : "var(--danger)" }} aria-hidden />
            {name}
            {url && <span className="ml-2 opacity-60">{url.replace(/^https?:\/\//, "")}</span>}
            <span className="sr-only">{up ? "на связи" : "нет связи"}</span>
          </li>
        ))}
      </ul>
    </InfoTooltip>
  );
}

/** Logo + name with a collapse button; collapsed, the logo turns into the expand button on hover. */
function SidebarBrand({ close }: { close: () => void }) {
  const { state, toggleSidebar, isMobile } = useSidebar();
  if (state === "collapsed" && !isMobile) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button onClick={toggleSidebar} className="brand-toggle relative grid size-8 place-items-center rounded-full" aria-label="Развернуть меню">
            <span className="brand-logo">
              <Logo />
            </span>
            <PanelLeftOpen className="brand-open absolute size-[18px]" aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">Развернуть меню</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Link to="/vehicles" onClick={close} className="flex items-center px-1" aria-label="Цифровой механик — на главную">
        <Logo />
      </Link>
      {!isMobile && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button onClick={toggleSidebar} className="ml-auto grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-sidebar-accent hover:text-foreground" aria-label="Свернуть меню">
              <PanelLeftClose className="size-[18px]" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">Свернуть меню</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}

function AppSidebar() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const ss = useSession();
  const { setOpenMobile } = useSidebar();
  const [light, setLight] = useTheme();
  const close = () => setOpenMobile(false);
  const citedOnly = useCitedOnly();
  const items = [
    { to: "/vehicles", label: "Машины", icon: Truck, active: path.startsWith("/vehicles") },
    { to: "/fleet", label: "Парк", icon: LayoutGrid, active: path === "/fleet" },
    { to: "/tickets", label: "Заявки", icon: ClipboardList, active: path.startsWith("/tickets") },
    { to: "/library", label: "Руководства", icon: BookOpen, active: path.startsWith("/library") },
  ].filter((it) => !(citedOnly && it.to === "/library"));
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="gap-4 px-3 pt-5 pb-2 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:px-2">
        <SidebarBrand close={close} />
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              asChild
              tooltip="Новая проверка"
              className="h-9 justify-center rounded-full border border-sidebar-border bg-sidebar-accent font-semibold text-sidebar-accent-foreground hover:bg-sidebar-accent/80"
            >
              <Link to="/vehicles" onClick={close}>
                <Plus /> <span className="group-data-[collapsible=icon]:hidden">Новая проверка</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={path === "/"} tooltip="Диагностика" className="h-9">
                  {ss.vehicleId ? (
                    <Link to="/" search={{ v: ss.vehicleId, s: ss.sessionId }} onClick={close}>
                      <Stethoscope /> <span>Диагностика</span>
                    </Link>
                  ) : (
                    <Link to="/" onClick={close}>
                      <Stethoscope /> <span>Диагностика</span>
                    </Link>
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
              {items.map((it) => (
                <SidebarMenuItem key={it.to}>
                  <SidebarMenuButton asChild isActive={it.active} tooltip={it.label} className="h-9">
                    <Link to={it.to} onClick={close}>
                      <it.icon /> <span>{it.label}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        {ss.recent.length > 0 && (
          <SidebarGroup className="group-data-[collapsible=icon]:hidden">
            <SidebarGroupLabel>Недавние проверки</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {ss.recent.map((r) => (
                  <SidebarMenuItem key={r.vehicleId + r.sessionId}>
                    <SidebarMenuButton asChild isActive={path === "/" && ss.vehicleId === r.vehicleId && ss.sessionId === r.sessionId} className="h-9">
                      <Link to="/" search={{ v: r.vehicleId, s: r.sessionId }} onClick={close}>
                        <MessageSquareText />
                        <span>
                          {r.vehicleId}
                          <span className="ml-2 text-muted-foreground">{r.sessionId}</span>
                        </span>
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter className="px-2 pb-4">
        <SidebarMenu>
          <SidebarMenuItem>
            <Health />
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton onClick={() => setLight(!light)} tooltip={light ? "Тёмная тема" : "Светлая тема"} className="h-8 text-[13px] text-muted-foreground">
              {light ? <Moon /> : <Sun />} <span>{light ? "Тёмная тема" : "Светлая тема"}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  );
}

function Shell() {
  // The chat page ends with its own pinned composer, so it takes no bottom padding (no unblurred strip under it).
  const chat = useRouterState({ select: (s) => s.location.pathname === "/" });
  return (
    <SidebarProvider defaultOpen={!document.cookie.includes("sidebar_state=false")}>
      <Backdrop />
      <AppSidebar />
      <SidebarInset>
        <div className="sticky top-0 z-20 flex h-12 items-center justify-between border-b bg-sidebar px-3 backdrop-blur-2xl md:hidden">
          <SidebarTrigger aria-label="Меню" />
          <Logo size={22} />
        </div>
        <main className={cn("px-4 pt-6 sm:px-6 md:px-12 md:pt-8", chat ? "pb-0 max-sm:px-3 max-sm:pt-3" : "pb-6")}>
          <Outlet />
        </main>
      </SidebarInset>
    </SidebarProvider>
  );
}

const rootRoute = createRootRoute({ component: Shell });
const sessionRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: (s: Record<string, unknown>): { v?: string; s?: string } => ({
    v: typeof s.v === "string" ? s.v : undefined,
    s: typeof s.s === "string" ? s.s : undefined,
  }),
  component: SessionPage,
});
const vehiclesRoute = createRoute({ getParentRoute: () => rootRoute, path: "/vehicles", component: VehiclesPage });
const vehicleRoute = createRoute({ getParentRoute: () => rootRoute, path: "/vehicles/$id", component: VehiclePage });
const fleetRoute = createRoute({ getParentRoute: () => rootRoute, path: "/fleet", component: FleetPage });
const ticketsRoute = createRoute({ getParentRoute: () => rootRoute, path: "/tickets", component: TicketsPage });
const ticketRoute = createRoute({ getParentRoute: () => rootRoute, path: "/tickets/$id", component: TicketPage });
const libraryRoute = createRoute({ getParentRoute: () => rootRoute, path: "/library", component: LibraryPage });
const manualRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library/$doc/$page",
  validateSearch: (s: Record<string, unknown>): { chunk?: string } => ({ chunk: typeof s.chunk === "string" ? s.chunk : undefined }),
  component: ManualPage,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([sessionRoute, vehiclesRoute, vehicleRoute, fleetRoute, ticketsRoute, ticketRoute, libraryRoute, manualRoute]),
  scrollRestoration: true,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

// Saved chats belong to one server run (the agent's conversations live in server memory):
// when the server restarted, forget them before the app restores anything.
async function dropStaleChats() {
  try {
    const { instance } = (await (await fetch("/api/instance")).json()) as { instance: string };
    if (localStorage.getItem("chat:instance") !== instance) {
      Object.keys(localStorage)
        .filter((k) => k.startsWith("chat:"))
        .forEach((k) => localStorage.removeItem(k));
      localStorage.setItem("chat:instance", instance);
    }
  } catch {
    /* offline or storage unavailable: keep what is there */
  }
}

await dropStaleChats();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <TooltipProvider delayDuration={200}>
        <SessionProvider>
          <RouterProvider router={router} />
        </SessionProvider>
      </TooltipProvider>
    </QueryClientProvider>
  </StrictMode>,
);
