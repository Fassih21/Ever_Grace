import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { clinicDb } from "./clinic-db";
import type { Tables } from "@/integrations/supabase/types";
import { monthRange, todayPK } from "@/lib/format";
import { pageAll } from "@/lib/shared";

export type StaffProfile = Omit<Tables<"staff">, "base_salary"> & {
  base_salary?: number;
  gender?: string | null;
  age?: number | null;
  designation?: string | null;
  phone?: string | null;
};
export type SalaryEntry = Tables<"salaries">;
export type StaffSalaryRate = { staff_id: string; effective_month: string; amount: number };
export type StaffAdvance = {
  id: string;
  staff_id: string;
  advance_date: string;
  amount: number;
  note: string | null;
};
export type SalaryAmounts = Pick<SalaryEntry, "base" | "deductions" | "advance" | "net">;

// The new tables and RPCs are typed here while the review SQL is pending in Lovable.
const db = supabase as SupabaseClient;
export const MAX_PAYROLL_AMOUNT = 2147483647;
export const formatPayrollMoney = (amount: number) => `PKR ${amount.toLocaleString("en-PK")}`;
export const staffGenderLabel = (gender?: string | null) =>
  gender ? gender[0]!.toUpperCase() + gender.slice(1) : "Not specified";

function missingRelation(error: PostgrestError) {
  return error.code === "PGRST205" || error.code === "42P01";
}

export function useStaff(includeSalary = false) {
  return useQuery({
    queryKey: includeSalary ? ["staff", "with-salary"] : ["staff"],
    queryFn: async (): Promise<StaffProfile[]> => {
      const roster = await pageAll(async (from, to) => {
        const result = await clinicDb
          .from("staff")
          .select("id,name,gender,age,designation,active,created_by,created_at,updated_at")
          .order("name")
          .order("id")
          .range(from, to);
        if (result.error) throw result.error;
        return result;
      });
      // Phone is read separately so the roster still loads before staff-phone.sql is run.
      const phones = await Promise.resolve(db.from("staff").select("id,phone"))
        .then((result) => (result.error ? [] : ((result.data ?? []) as { id: string; phone: string | null }[])))
        .catch(() => []);
      const phoneById = new Map(phones.map((member) => [member.id, member.phone]));
      const members: StaffProfile[] = roster.map((member) => ({ ...member, phone: phoneById.get(member.id) ?? null }));
      if (!includeSalary) return members;
      const rates = await pageAll(async (from, to) => {
        const result = await clinicDb.from("clinic_staff_base_salary").select("staff_id,base_salary").order("staff_id").range(from, to);
        if (result.error) throw result.error;
        return result;
      });
      const baseById = new Map(rates.map((member) => [member.staff_id, member.base_salary]));
      return members.map((member) => {
        const salary = baseById.get(member.id);
        if (salary === undefined) throw new Error("Could not load current staff salary rates");
        return { ...member, base_salary: salary };
      });
    },
  });
}

export function useStaffSalaryRates(enabled = true) {
  return useQuery({
    queryKey: ["staff-salary-rates"],
    enabled,
    queryFn: async () => {
      try {
        return await pageAll(async (from, to) => {
          const result = await db
            .from("staff_salary_rates")
            .select("staff_id,effective_month,amount")
            .order("staff_id")
            .order("effective_month", { ascending: false })
            .range(from, to)
            .overrideTypes<StaffSalaryRate[], { merge: false }>();
          if (result.error) throw result.error;
          return result;
        });
      } catch (error) {
        if (missingRelation(error as PostgrestError)) return null;
        throw error;
      }
    },
  });
}

async function fetchStaffAdvances(start: string, end: string) {
  try {
    return await pageAll(async (from, to) => {
      const result = await db
        .from("staff_advances")
        .select("id,staff_id,amount,advance_date,note")
        .gte("advance_date", start)
        .lte("advance_date", end)
        .order("advance_date")
        .order("id")
        .range(from, to)
        .overrideTypes<StaffAdvance[], { merge: false }>();
      if (result.error) throw result.error;
      return result;
    });
  } catch (error) {
    if (missingRelation(error as PostgrestError)) return null;
    throw error;
  }
}

export function usePayrollMonth(month: string, includeAttendance = true) {
  const { start, end } = monthRange(month);
  return useQuery({
    queryKey: ["salary", month],
    queryFn: async () => {
      const [salaries, attendance, advances] = await Promise.all([
        pageAll(async (from, to) => {
          const result = await supabase
            .from("salaries")
            .select("*")
            .eq("month", start)
            .order("id")
            .range(from, to);
          if (result.error) throw result.error;
          return result;
        }),
        includeAttendance ? pageAll(async (from, to) => {
          const result = await supabase
            .from("attendance")
            .select("staff_id,status")
            .gte("work_date", start)
            .lte("work_date", end)
            .order("id")
            .range(from, to);
          if (result.error) throw result.error;
          return result;
        }) : null,
        fetchStaffAdvances(start, end),
      ]);
      return { salaries, attendance, advances };
    },
  });
}

// Rates arrive newest first. Saved entries already contain the applicable salary and deductions.
export function salaryRateForMonth(staff: StaffProfile, month: string, rates: StaffSalaryRate[]) {
  return (
    rates.find((rate) => rate.staff_id === staff.id && rate.effective_month <= month)?.amount ??
    staff.base_salary ?? 0
  );
}

export function salaryAmounts(
  entry: SalaryEntry | undefined,
  base: number,
  deductions: number,
  advance: number,
): SalaryAmounts {
  if (entry) {
    return {
      base: entry.base,
      deductions: entry.deductions,
      advance: entry.advance,
      net: entry.net,
    };
  }
  return { base, deductions, advance, net: Math.max(base - deductions - advance, 0) };
}

export type StaffFormValues = {
  id: string;
  isNew: boolean;
  name: string;
  gender: string | null;
  age: number | null;
  designation: string | null;
  active: boolean;
  salary: number | null;
  effectiveMonth: string | null;
  phone?: string | null;
};

export async function saveStaffProfile(input: StaffFormValues) {
  const { error } = await db.rpc("save_staff_profile", {
    p_staff_id: input.id,
    p_new: input.isNew,
    p_name: input.name,
    p_gender: input.gender,
    p_age: input.age,
    p_designation: input.designation,
    p_active: input.active,
    p_salary: input.salary,
    p_effective_month: input.effectiveMonth,
  });
  if (error) throw error;
  // undefined means the number was not changed.
  if (input.phone !== undefined) {
    const result = await db.rpc("set_staff_phone", { p_staff_id: input.id, p_phone: input.phone });
    if (result.error) throw result.error;
  }
}

export async function deactivateStaff(staffId: string) {
  const { error } = await supabase.from("staff").update({ active: false }).eq("id", staffId).select("id").single();
  if (error) throw error;
}

export async function recordStaffAdvance(advance: StaffAdvance) {
  const { error } = await db.rpc("record_staff_advance", {
    p_id: advance.id,
    p_staff_id: advance.staff_id,
    p_amount: advance.amount,
    p_advance_date: advance.advance_date,
    p_note: advance.note,
  });
  if (error) throw error;
}

export async function createSalaryEntry(
  staffId: string,
  month: string,
  amounts: SalaryAmounts,
  upgraded: boolean,
) {
  // Continue to support the current monthly workflow until the review SQL is applied.
  const { error } = upgraded
    ? await db.rpc("create_staff_salary", {
        p_staff_id: staffId,
        p_month: month,
        p_deductions: amounts.deductions,
      })
    : await supabase
        .from("salaries")
        .insert({ staff_id: staffId, month, ...amounts, status: "pending" });
  if (error) throw error;
}

export async function markSalaryPaid(entry: SalaryEntry, upgraded: boolean) {
  if (upgraded) {
    const { error } = await db.rpc("mark_staff_salary_paid", {
      p_staff_id: entry.staff_id,
      p_month: entry.month,
    });
    if (error) throw error;
    return;
  }
  const { data, error } = await supabase
    .from("salaries")
    .update({ status: "paid", paid_on: todayPK() })
    .eq("id", entry.id)
    .eq("status", "pending")
    .select("id")
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("No pending salary entry for this month");
}

export async function refreshPayroll(client: QueryClient) {
  await Promise.all([
    client.invalidateQueries({ queryKey: ["salary"] }),
    client.invalidateQueries({ queryKey: ["dash"] }),
  ]);
}