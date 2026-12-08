import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

const db = supabase as SupabaseClient;

export class LinkedHistoryError extends Error {}

function checkActionError(error: PostgrestError | null) {
  if (!error) return;
  if (error.code === "23503") throw new LinkedHistoryError(error.message);
  if (error.code === "PGRST202" || error.code === "42883") {
    throw new Error("Ye action database update ke baad available hoga.");
  }
  throw error;
}

export async function deleteClinicRecord(table: "expenses" | "staff" | "patients", id: string) {
  const { error } = await db.rpc("delete_clinic_record", { p_table: table, p_id: id });
  checkActionError(error);
}

export async function deactivateExpense(id: string) {
  const { error } = await db.rpc("deactivate_expense", { p_expense_id: id });
  checkActionError(error);
}
