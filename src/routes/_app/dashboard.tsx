import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { DayCalendar } from "@/components/day-calendar";
import { useClinicAccess } from "@/components/clinic-access";
import { clinicDb } from "@/lib/clinic-db";
import { hasPermission } from "@/lib/permissions";
import {
  fetchPendingAppointments,
  pageAll,
  useDayAppts,
  useServices,
  useSlots,
} from "@/lib/shared";
import { addDays, fmtDate, fmtTime, money, todayPK } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/dashboard")({
  head: () => ({ meta: [{ title: "Dashboard · Evergrace Clinic" }] }),
  component: Dashboard,
});

const sum = (a: { amount: number }[]) => a.reduce((t, x) => t + x.amount, 0);
const pk = (d: string) => `${d}T00:00:00+05:00`;

function Dashboard() {
  const access = useClinicAccess();
  const appointments = hasPermission(access, "appointments.view");
  const billing = hasPermission(access, "billing.view");
  const canViewRevenue = billing && hasPermission(access, "invoices.view");
  const payroll = hasPermission(access, "payroll.view");
  const canViewCosts = hasPermission(access, "expenses.view") && payroll;
  const attendance = hasPermission(access, "attendance.view");
  const canViewServices = appointments && billing;
  const canViewNet = canViewRevenue && canViewCosts;
  const today = todayPK();
  const monthStart = today.slice(0, 8) + "01";
  const [mode, setMode] = useState<"today" | "month">("today");
  const [sel, setSel] = useState(today);
  const isToday = sel === today;
  const dayLbl = isToday ? "today" : fmtDate(sel, { day: "numeric", month: "short" });
  const start = mode === "today" ? sel : monthStart;
  const end = mode === "today" ? sel : today;
  const services = useServices().data ?? [];
  const slots = useSlots().data ?? [];
  const day = useDayAppts(sel);

  const counts = useQuery({
    queryKey: ["dash", "counts", start, end],
    queryFn: async () => {
      const { data, error } = await clinicDb.rpc("clinic_dashboard_counts", { p_from: start, p_through: end }).single();
      if (error) throw error;
      return data;
    },
  });

  const d = useQuery({
    queryKey: ["dash", mode, sel, today],
    enabled: billing || canViewCosts,
    queryFn: async () => {
      const [pay, exp, sal, open, appts, walk] = await Promise.all([
        canViewServices || canViewNet ? pageAll((f, t) => supabase.from("payments").select("amount,appointment_id").eq("voided", false).gte("paid_at", pk(start)).lt("paid_at", pk(addDays(end, 1))).range(f, t)) : [],
        canViewCosts ? pageAll((f, t) => supabase.from("expenses").select("amount").gte("spent_on", start).lte("spent_on", end).range(f, t)) : [],
        canViewCosts ? pageAll((f, t) => supabase.from("salaries").select("net").eq("status", "paid").gte("paid_on", start).lte("paid_on", end).range(f, t)) : [],
        billing ? fetchPendingAppointments() : [],
        canViewServices ? pageAll((f, t) => supabase.from("appointments").select("id,service_id").order("id").range(f, t)) : [],
        canViewNet ? pageAll((f, t) => (supabase as SupabaseClient).from("walkin_invoices").select("paid").gte("inv_date", start).lte("inv_date", end).range(f, t).overrideTypes<{ paid: number }[], { merge: false }>()) : [],
      ]);
      const owing = new Set(open.map((a) => a.patient_id));
      const svcOf = new Map(appts.map((a) => [a.id, a.service_id]));
      const bySvc = new Map<string, number>();
      pay.forEach((x) => {
        const sid = svcOf.get(x.appointment_id);
        if (sid) bySvc.set(sid, (bySvc.get(sid) ?? 0) + x.amount);
      });
      const salaries = sal.reduce((t, x) => t + x.net, 0);
      return { collected: sum(pay) + walk.reduce((t, x) => t + x.paid, 0), expenses: sum(exp) + salaries, salaries, pending: open.reduce((t, a) => t + (a.balance ?? 0), 0), owing: owing.size, bySvc };
    },
  });

  const sales = useQuery({
    queryKey: ["dash", "sales", today],
    enabled: canViewRevenue,
    queryFn: async () => {
      const [appts, walk] = await Promise.all([
        pageAll((f, t) =>
          supabase
            .from("appointment_balance")
            .select("total_amount")
            .eq("status", "completed")
            .gte("appt_date", monthStart)
            .lte("appt_date", today)
            .order("id")
            .range(f, t),
        ),
        // The invoice form saves the payable total after applying the discount.
        pageAll((f, t) =>
          (supabase as SupabaseClient)
            .from("walkin_invoices")
            .select("total")
            .gte("inv_date", monthStart)
            .lte("inv_date", today)
            .order("id")
            .range(f, t)
            .overrideTypes<{ total: number }[], { merge: false }>(),
        ),
      ]);
      return appts.reduce((t, a) => t + (a.total_amount ?? 0), 0) + walk.reduce((t, w) => t + w.total, 0);
    },
  });

  const chart = useQuery({
    queryKey: ["dash", "chart", today],
    enabled: canViewNet,
    queryFn: async () => {
      const months = Array.from({ length: 6 }, (_, i) => {
        const dt = new Date(today.slice(0, 7) + "-01T00:00:00Z");
        dt.setUTCMonth(dt.getUTCMonth() - (5 - i));
        return dt.toISOString().slice(0, 7);
      });
      const from = months[0] + "-01";
      const [pay, exp, sal, walk] = await Promise.all([
        pageAll((f, t) => supabase.from("payments").select("amount,paid_at").eq("voided", false).gte("paid_at", pk(from)).range(f, t)),
        pageAll((f, t) => supabase.from("expenses").select("amount,spent_on").gte("spent_on", from).range(f, t)),
        pageAll((f, t) => supabase.from("salaries").select("net,paid_on").eq("status", "paid").gte("paid_on", from).range(f, t)),
        pageAll((f, t) => (supabase as any).from("walkin_invoices").select("paid,inv_date").gte("inv_date", from).range(f, t)) as Promise<{ paid: number; inv_date: string }[]>,
      ]);
      return months.map((m) => ({
        m,
        c: pay.filter((p) => new Date(new Date(p.paid_at).getTime() + 5 * 3600e3).toISOString().slice(0, 7) === m).reduce((t, p) => t + p.amount, 0) + walk.filter((x) => x.inv_date.slice(0, 7) === m).reduce((t, x) => t + x.paid, 0),
        e: exp.filter((x) => x.spent_on.slice(0, 7) === m).reduce((t, x) => t + x.amount, 0)
          + sal.filter((x) => x.paid_on?.slice(0, 7) === m).reduce((t, x) => t + x.net, 0),
      }));
    },
  });

  const staff = useQuery({
    queryKey: ["dash", "staff", sel],
    enabled: attendance || payroll,
    queryFn: async () => {
      const [s, a, sal] = await Promise.all([
        attendance ? supabase.from("staff").select("id").eq("active", true) : null,
        attendance ? supabase.from("attendance").select("staff_id,status").eq("work_date", sel) : null,
        payroll ? supabase.from("salaries").select("net").eq("status", "pending") : null,
      ]);
      for (const result of [s, a, sal]) if (result?.error) throw result.error;
      const records = a?.data ?? [];
      const roster = new Set([...(s?.data ?? []).map((member) => member.id), ...records.map((row) => row.staff_id)]);
      return {
        total: roster.size,
        present: records.filter((x) => ["present", "late", "half_day"].includes(x.status)).length,
        owed: (sal?.data ?? []).reduce((t, x) => t + x.net, 0),
      };
    },
  });

  const v = d.data;
  const kpis = [
    [
      "Total Sales (this month)",
      sales.data === undefined ? "" : money(sales.data),
      `${fmtDate(today, { month: "long", year: "numeric" })} · as per invoices`,
      "border-l-[#2f7d6b]",
      canViewRevenue,
    ],
    ["Pending (all time)", v ? money(v.pending) : "", v ? `${v.owing} patient${v.owing === 1 ? "" : "s"} owe` : "", "border-l-[#b7791f]", billing],
    [mode === "today" ? `Expenses ${dayLbl}` : "Expenses this month", v ? money(v.expenses) : "", v ? `Incl. salaries paid ${money(v.salaries)}` : "", "border-l-[#e9b8b0]", canViewCosts],
    ["Net", v ? money(v.collected - v.expenses) : "", "Collected − expenses − salaries", "bg-[#14211f] text-white border-0", canViewNet],
  ] as const;
  const rev = [...(v?.bySvc ?? [])].sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...rev.map((r) => r[1]), 0);
  const cmax = Math.max(1, ...(chart.data ?? []).flatMap((c) => [c.c, c.e]));
  const rows = [...(day.data ?? [])].sort((a, b) => a.start_slot! - b.start_slot!);

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="serif text-2xl md:text-3xl">Dashboard</h1><p className="text-sm text-muted-foreground">{fmtDate(sel, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p></div>
        <div className="flex rounded-xl bg-[#e5eae8] p-1">
          {(["today", "month"] as const).map((k) => <button key={k} onClick={() => setMode(k)} className={cn("rounded-lg px-5 py-2 text-sm font-semibold capitalize", mode === k ? "bg-card shadow-sm" : "text-muted-foreground")}>{k === "today" ? (isToday ? "Today" : "Day") : "Month"}</button>)}
        </div>
      </div>

      {appointments ? <div className="mb-4 rounded-2xl border bg-card p-3">
        <DayCalendar value={sel} onSelect={(d) => { setSel(d); setMode("today"); }} />
      </div> : <label className="mb-4 grid w-fit gap-1 text-sm">Report date
        <Input type="date" max={today} value={sel} onChange={(e) => { if (e.target.value) { setSel(e.target.value); setMode("today"); } }} />
      </label>}

      <div className="mb-4 grid grid-cols-3 gap-3">
        {([["Scheduled", "scheduled"], ["Completed", "completed"], ["Cancelled", "cancelled"]] as const).map(([label, key]) => (
          <div key={key} className="rounded-2xl border bg-card p-4">
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="serif mt-1 text-xl md:text-3xl">{counts.data?.[key] ?? "—"}</div>
          </div>
        ))}
      </div>
      {counts.isError && <p role="alert" className="mb-4 text-sm text-destructive">Could not load appointment counts.</p>}
      {kpis.some((card) => card[4]) && <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpis.map(([l, val, sub, c, visible], i) => visible && (
          <div key={l} className={cn("rounded-2xl border border-l-4 bg-card p-4", c)}>
            <div className={cn("text-xs", i === 3 ? "text-[#9ebdb5]" : "text-muted-foreground")}>{l}</div>
            {(i === 0 ? sales.isLoading : d.isLoading) ? (
              <Skeleton className="mt-2 h-8 w-24" />
            ) : (
              <div className="serif mt-1 text-xl md:text-3xl">{val || "—"}</div>
            )}
            <div className={cn("mt-1 text-xs", i === 3 ? "text-[#9ebdb5]" : "text-muted-foreground")}>{sub}</div>
          </div>
        ))}
      </div>}

      <div className="grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <div className="space-y-4">
          {appointments && <div className="rounded-2xl border bg-card p-5">
            <h3 className="mb-3 flex justify-between font-semibold">{isToday ? "Today’s schedule" : "Schedule"}<small className="font-medium text-muted-foreground">{rows.length} booking{rows.length === 1 ? "" : "s"} {isToday ? "today" : fmtDate(sel, { day: "numeric", month: "short" })}</small></h3>
            {slots.map((s) => {
              const a = rows.find((r) => r.start_slot === s.sort_order);
              if (!a && rows.some((r) => s.sort_order > r.start_slot! && s.sort_order < r.start_slot! + r.slots_count!)) return null;
              const end = a ? slots.find((x) => x.sort_order === a.start_slot! + a.slots_count! - 1) ?? s : s;
              return (
                <div key={s.id} className="flex items-center gap-3 border-t py-2.5 text-sm first:border-t-0">
                  <div className="w-28 shrink-0 text-muted-foreground tabular-nums">{fmtTime(s.start_time)} – {fmtTime(end.end_time)}</div>
                  <div className="min-w-0 flex-1">{a ? <><b>{a.patient}</b><span className="text-muted-foreground"> · {services.find((x) => x.id === a.service_id)?.name}{a.slots_count! > 1 ? ` · ${a.slots_count} slots` : ""}</span></> : <span className="text-muted-foreground">Open slot</span>}</div>
                  <span className={cn("rounded-full px-2.5 py-0.5 text-[11px] font-semibold", !a ? "border border-dashed text-muted-foreground" : a.status === "completed" ? "bg-[#e3f1ed] text-[#2f7d6b]" : "bg-[#e8eefb] text-[#3a5bb0]")}>{!a ? "Free" : a.status === "completed" ? "Completed" : "Booked"}</span>
                </div>
              );
            })}
          </div>}
          {canViewServices && <div className="rounded-2xl border bg-card p-5">
            <h3 className="mb-3 flex justify-between font-semibold">Revenue by service<small className="font-medium text-muted-foreground">{mode === "today" ? (isToday ? "Today" : fmtDate(sel, { day: "numeric", month: "short" })) : "This month"}</small></h3>
            {d.isError ? <p role="alert" className="text-sm text-destructive">Could not load payments by service.</p> : !rev.length ? <p className="text-sm text-muted-foreground">No payments on these visits yet.</p> : rev.map(([id, amt]) => (
              <div key={id} className="my-3 flex items-center gap-3 text-sm">
                <span className="w-28 shrink-0">{services.find((s) => s.id === id)?.name ?? "Service"}</span>
                <div className="h-2.5 flex-1 rounded-full bg-[#eef1f0]"><div className="h-full rounded-full bg-[#2f7d6b]" style={{ width: `${(amt / max) * 100}%` }} /></div>
                <b className="w-24 text-right">{money(amt)}</b>
              </div>
            ))}
          </div>}
        </div>
        <div className="space-y-4">
          {canViewNet && <div className="rounded-2xl border bg-card p-5">
            <h3 className="mb-3 flex justify-between font-semibold">Last 6 months<small className="font-medium text-muted-foreground"><span className="text-[#2f7d6b]">●</span> Collected <span className="text-[#e9b8b0]">●</span> Expenses</small></h3>
            {chart.isLoading ? <Skeleton className="h-40" /> : chart.isError ? <p role="alert" className="text-sm text-destructive">Could not load the report.</p> : (
              <svg viewBox="0 0 330 150" width="100%">
                {(chart.data ?? []).map((c, i) => (
                  <g key={c.m}>
                    <rect x={i * 54 + 8} y={130 - (c.c / cmax) * 120} width="18" height={(c.c / cmax) * 120} rx="4" fill="#2f7d6b" />
                    <rect x={i * 54 + 28} y={130 - (c.e / cmax) * 120} width="18" height={(c.e / cmax) * 120} rx="4" fill="#e9b8b0" />
                    <text x={i * 54 + 27} y="146" fontSize="10.5" fill="#6b7a77" textAnchor="middle">{fmtDate(c.m + "-01", { month: "short" })}</text>
                  </g>
                ))}
              </svg>
            )}
          </div>}
          {(attendance || payroll) && <div className="rounded-2xl border bg-card p-5">
            <h3 className="mb-3 font-semibold">Staff</h3>
            <div className="grid grid-cols-2 gap-4">
              {attendance && <div><div className="text-xs text-muted-foreground">{isToday ? "Present today" : "Present"}</div><div className="serif text-2xl">{staff.data ? `${staff.data.present} / ${staff.data.total}` : "–"}</div></div>}
              {payroll && <div><div className="text-xs text-muted-foreground">Salaries pending</div><div className="serif text-2xl text-[#b7791f]">{staff.data ? money(staff.data.owed) : "–"}</div></div>}
            </div>
          </div>}
        </div>
      </div>
    </div>
  );
}
