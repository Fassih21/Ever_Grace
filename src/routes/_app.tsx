import { Link, Navigate, Outlet, createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarDays, CircleDollarSign, LayoutGrid, FileText, LogOut, Receipt, Settings, UserCog, Users } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { meQuery, useMe } from "@/lib/auth";
import { DEFAULTS, useAppSettings } from "@/lib/settings";
import { isClinicPageAllowed, visibleClinicPages, type ClinicPath, type Me } from "@/lib/permissions";
import { ClinicAccessProvider } from "@/components/clinic-access";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export const Route = createFileRoute("/_app")({ component: AppLayout });

const NAV = {
  "/dashboard": { label: "Dashboard", icon: LayoutGrid },
  "/appointments": { label: "Appointments", icon: CalendarDays },
  "/invoices": { label: "Invoices", icon: FileText },
  "/patients": { label: "Patients", icon: Users },
  "/pending": { label: "Pending", icon: CircleDollarSign },
  "/expenses": { label: "Expenses", icon: Receipt },
  "/staff": { label: "Staff", icon: UserCog },
  "/settings": { label: "Settings", icon: Settings },
} satisfies Record<ClinicPath, { label: string; icon: typeof Settings }>;

function AppLayout() {
  const current = useMe();
  const me = current.data;
  const path = useLocation({ select: (location) => location.pathname });
  const nav = useNavigate();
  const qc = useQueryClient();

  useEffect(() => {
    void qc.invalidateQueries({ queryKey: meQuery.queryKey });
  }, [path, qc]);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      const previous = qc.getQueryData<Me | null>(meQuery.queryKey);
      if (event === "SIGNED_OUT" || (event === "SIGNED_IN" && previous && previous.id !== session?.user.id)) {
        void qc.cancelQueries({ queryKey: meQuery.queryKey });
        qc.setQueryData(meQuery.queryKey, null);
      }
      if (event === "SIGNED_IN") void qc.invalidateQueries({ queryKey: meQuery.queryKey });
    });
    return () => data.subscription.unsubscribe();
  }, [qc]);

  async function signOut() {
    await supabase.auth.signOut();
    qc.clear();
    await nav({ to: "/login", replace: true });
  }

  if (current.isPending) return <div className="p-8"><Skeleton className="h-8 w-48" /></div>;
  if (current.isError) {
    return (
      <div className="mx-auto max-w-md space-y-3 p-8">
        <h1 className="serif text-2xl">Clinic access unavailable</h1>
        <p className="text-sm text-muted-foreground">Your access could not be loaded.</p>
        <div className="flex gap-2">
          <Button onClick={() => void current.refetch()}>Try again</Button>
          <Button variant="outline" onClick={() => void signOut()}>Sign out</Button>
        </div>
      </div>
    );
  }
  if (!me) return <Navigate to="/login" replace />;

  const accessKey = [me.id, me.revision, me.role, ...me.permissions].join(":");
  return (
    <ClinicAccessProvider key={accessKey} access={me}>
      <AppShell me={me} path={path} signOut={signOut} />
    </ClinicAccessProvider>
  );
}

function AppShell({ me, path, signOut }: { me: Me; path: string; signOut: () => Promise<void> }) {
  const hidden = (useAppSettings().data ?? DEFAULTS).hidden_nav;
  const items = visibleClinicPages(me, hidden).map((to) => ({ to, ...NAV[to] }));
  const allowed = isClinicPageAllowed(me, path);
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col bg-[#14211f] px-4 py-6 text-[#cfe0dc] md:flex">
        <div className="mb-6 flex items-center gap-3 px-2">
          <img src="/logo-mark.png" alt="Evergrace" className="size-11 rounded-xl" />
          <div><div className="serif text-xl leading-tight text-white">Evergrace</div><div className="text-xs text-[#7fa39b]">Aesthetics Clinic</div></div>
        </div>
        <nav className="flex flex-1 flex-col gap-1">
          {items.map(({ to, label, icon: Icon }) => (
            <Link key={to} to={to} className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium hover:bg-[#223a36]" activeProps={{ className: "bg-[#223a36] text-white" }}>
              <Icon className="size-[18px]" />
              {label}
            </Link>
          ))}
        </nav>
        <div className="border-t border-[#2a403c] pt-3 text-xs">
          <div className="text-sm font-semibold text-white">{me.name}</div>
          <div className="capitalize">{me.role}</div>
          <button onClick={signOut} className="mt-2 flex items-center gap-2 text-[#9ebdb5] hover:text-white">
            <LogOut className="size-3.5" /> Sign out
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-4 pb-24 pt-5 md:px-8 md:pb-8 md:pt-7">
        {allowed ? <Outlet /> : (
          <section className="max-w-lg rounded-2xl border bg-card p-6">
            <h1 className="serif text-2xl">{items.length ? "Page unavailable" : "No clinic pages available"}</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {items.length ? "Your account cannot open this page. Choose a page from the menu." : "An Owner can review your permissions and menu visibility in Settings."}
            </p>
          </section>
        )}
      </main>
      <nav className="fixed inset-x-0 bottom-0 z-30 flex overflow-x-auto border-t bg-card pb-3 pt-2 md:hidden">
        {items.map(({ to, label, icon: Icon }) => (
          <Link key={to} to={to} className="flex min-w-[76px] flex-1 flex-col items-center gap-1 text-[11px] font-medium text-muted-foreground" activeProps={{ className: "text-primary" }}>
            <Icon className="size-5" />
            {label}
          </Link>
        ))}
        <button onClick={signOut} className="flex min-w-[76px] flex-1 flex-col items-center gap-1 text-[11px] font-medium text-muted-foreground">
          <LogOut className="size-5" />
          Sign out
        </button>
      </nav>
    </div>
  );
}
