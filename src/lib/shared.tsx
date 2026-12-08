import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { usePermission } from "@/components/clinic-access";
import { clinicDb, type AppointmentBalance } from "./clinic-db";
import { cn } from "@/lib/utils";

export type Method = "cash" | "card" | "bank_transfer";
export const METHODS: { v: Method; l: string }[] = [
  { v: "cash", l: "Cash" },
  { v: "card", l: "Card" },
  { v: "bank_transfer", l: "Bank transfer" },
];
export const ACTIVE = ["booked", "completed"] as const;

export const STATUS = {
  booked: { label: "Booked", cls: "bg-[#fdf3dc] text-[#b7791f]" },
  completed: { label: "Completed", cls: "bg-[#e3f1ed] text-[#2f7d6b]" },
  on_hold: { label: "On hold", cls: "bg-[#e6eefb] text-[#2f5fa8]" },
  cancelled: { label: "Cancelled", cls: "bg-[#fbe9e6] text-[#b4443a]" },
} as const;
export type Status = keyof typeof STATUS;

export const chip = (on: boolean) =>
  cn(
    "whitespace-nowrap rounded-full border px-4 py-2 text-sm font-medium transition-colors",
    on ? "border-[#14211f] bg-[#14211f] text-white" : "bg-card hover:bg-accent",
  );

export function useSlots() {
  return useQuery({
    queryKey: ["slots"],
    queryFn: async () => (await supabase.from("slots").select("*").eq("active", true).order("sort_order")).data ?? [],
  });
}
export function useServices() {
  return useQuery({
    queryKey: ["services"],
    queryFn: async () => (await supabase.from("services").select("*").eq("active", true).order("name")).data ?? [],
  });
}

const scheduleColumns = "id,patient_id,service_id,appt_date,start_slot,slots_count,status,cancel_reason,plan_id";
type ScheduleRow = Pick<AppointmentBalance, "id" | "patient_id" | "service_id" | "appt_date" | "start_slot" | "slots_count" | "status" | "cancel_reason" | "plan_id">;

export function appointmentQuery(billing: boolean) {
  return billing
    ? clinicDb.from("appointment_balance").select("*")
    : clinicDb.from("appointments").select(scheduleColumns);
}

export function appointmentDisplay(row: ScheduleRow | AppointmentBalance) {
  return "total_amount" in row ? row : {
    ...row,
    total_amount: null, discount_amount: null, paid_total: null, balance: null, has_invoice: null,
  };
}

function useSchedule(date: string, cancelled: boolean, enabled = true) {
  const allowed = usePermission("appointments.view");
  const billing = usePermission("billing.view");
  const patients = usePermission("patients.view");
  return useQuery({
    queryKey: ["appts", cancelled ? "cancelled" : "scheduled", date],
    enabled: allowed && enabled,
    queryFn: async () => {
      const query = appointmentQuery(billing).eq("appt_date", date).not("start_slot", "is", null);
      const { data, error } = await query.in("status", cancelled ? ["cancelled"] : ["booked", "completed", "on_hold"]).order("start_slot");
      if (error) throw error;
      const ids = [...new Set(data.flatMap((row) => row.patient_id ? [row.patient_id] : []))];
      const pts = patients ? await fetchByIds(ids, (chunk) => supabase.from("patients").select("id,name,phone").in("id", chunk)) : [];
      const byId = new Map(pts.map((p) => [p.id, p]));
      return data.map((item) => {
        const patient = item.patient_id ? byId.get(item.patient_id) : undefined;
        return { ...appointmentDisplay(item), patient: patient?.name ?? "Patient", phone: patient?.phone ?? "" };
      });
    },
  });
}

export function useDayAppts(date: string, enabled = true) {
  return useSchedule(date, false, enabled);
}

export function useCancelled(date: string) {
  return useSchedule(date, true);
}

type Slot = { sort_order: number; start_time: string; end_time: string };
type Row = { start_slot: number | null; slots_count: number | null };
export function calcMaxDur(slots: Slot[], rows: Row[], start: number) {
  const occ = (o: number) => rows.some((r) => o >= r.start_slot! && o < r.start_slot! + r.slots_count!);
  let n = 1;
  while (n < 3) {
    const prev = slots.find((s) => s.sort_order === start + n - 1);
    const next = slots.find((s) => s.sort_order === start + n);
    if (!prev || !next || prev.end_time !== next.start_time || occ(next.sort_order)) break;
    n++;
  }
  return n;
}

export async function fetchByIds<T>(ids: string[], mk: (chunk: string[]) => PromiseLike<{ data: T[] | null; error?: unknown }>) {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await mk(ids.slice(i, i + 100));
    if (error) throw error;
    out.push(...(data ?? []));
  }
  return out;
}

export async function pageAll<T>(mk: (from: number, to: number) => PromiseLike<{ data: T[] | null; error?: unknown }>) {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await mk(from, from + 999);
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

export function fetchPendingAppointments() {
  return pageAll(async (f, t) => {
    const query = () => supabase
      .from("appointment_balance")
      .select("id,patient_id,appt_date,balance,paid_total,status")
      .gt("balance", 0)
      .order("appt_date")
      .order("id")
      .range(f, t);
    const legacyFilter = "paid_total.gt.0,status.eq.completed";
    const result = await query().or(`${legacyFilter},and(has_invoice.eq.true,status.in.(booked,on_hold))`);
    const response = result.error?.code === "42703" ? await query().or(legacyFilter) : result;
    if (response.error) throw response.error;
    return response;
  });
}

// extra services per appointment (first service stays in appointments.service_id)
export function useExtras() {
  const canView = usePermission("appointments.view");
  return useQuery({
    queryKey: ["appt-extras"],
    enabled: canView,
    queryFn: async () => {
      const { data } = await clinicDb.from("appointments").select("id,extra_service_ids").not("extra_service_ids", "eq", "{}");
      return new Map((data ?? []).map((row) => [row.id, row.extra_service_ids ?? []]));
    },
  });
}
export function useSvcLabel() {
  const services = useServices().data ?? [];
  const ex = useExtras().data;
  return (apptId: string | null, sid: string | null) =>
    [sid, ...((apptId && ex?.get(apptId)) || [])].map((i) => services.find((s) => s.id === i)?.name).filter(Boolean).join(" + ");
}
