import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import type { Permission, PermissionOption, Role } from "./permissions";

type Public = Database["public"];
type Tables = Public["Tables"];
type Views = Public["Views"];
type Functions = Public["Functions"];
type RowOnly<Row> = { Row: Row; Insert: never; Update: never; Relationships: [] };
type ProjectedView<Row> = { Row: Row; Relationships: [] };
type UpdateRow<Table extends { Row: object }, Changes> = Omit<Table, "Row"> & {
  Row: Omit<Table["Row"], keyof Changes> & Changes;
};

export type AppointmentStatus = Public["Enums"]["appointment_status"] | "on_hold";
type ClinicSchema = Omit<Public, "Tables" | "Views" | "Functions"> & {
  Tables: Omit<Tables, "profiles" | "user_roles" | "appointments" | "staff"> & {
    profiles: UpdateRow<Tables["profiles"], { access_revision: number }>;
    user_roles: UpdateRow<Tables["user_roles"], { role: Role }>;
    appointments: UpdateRow<Tables["appointments"], {
      service_id: string | null;
      start_slot: number | null;
      status: AppointmentStatus;
      stage: string | null;
      extra_service_ids: string[] | null;
    }>;
    staff: UpdateRow<Tables["staff"], {
      gender: string | null;
      age: number | null;
      designation: string | null;
    }>;
    clinic_permission_catalog: RowOnly<PermissionOption>;
    clinic_user_permissions: RowOnly<{ user_id: string; permission: Permission }>;
  };
  Views: Omit<Views, "appointment_balance"> & {
    appointment_balance: UpdateRow<Views["appointment_balance"], {
      status: AppointmentStatus | null;
      has_invoice: boolean | null;
    }>;
    clinic_staff_base_salary: ProjectedView<{ staff_id: string; base_salary: number }>;
    clinic_treatment_plan_prices: ProjectedView<{ plan_id: string; total_price: number }>;
  };
  Functions: Functions & {
    clinic_is_owner: { Args: never; Returns: boolean };
    set_clinic_user_access: {
      Args: {
        p_user_id: string;
        p_role: Role;
        p_active: boolean;
        p_permissions: Permission[] | null;
        p_expected_revision: number;
      };
      Returns: number;
    };
    clinic_set_appointment_status: {
      Args: { p_appointment_id: string; p_status: AppointmentStatus; p_reason?: string | null };
      Returns: undefined;
    };
    clinic_create_treatment_plan: {
      Args: { p_patient_id: string; p_service_id: string; p_total_sessions: number; p_total_price?: number };
      Returns: string;
    };
    clinic_dashboard_counts: {
      Args: { p_from: string; p_through: string };
      Returns: { scheduled: number; completed: number; cancelled: number }[];
    };
    set_appointment_extras: { Args: { p_appointment_id: string; p_service_ids: string[] }; Returns: undefined };
    set_appointment_stage: { Args: { p_appointment_id: string; p_stage: string }; Returns: undefined };
  };
};

type ClinicDatabase = Omit<Database, "public"> & { public: ClinicSchema };
export type AppointmentBalance = ClinicSchema["Views"]["appointment_balance"]["Row"];

// Keep the draft migration contract separate from Lovable's generated types.
export function clinicClient(client: SupabaseClient<Database>) {
  return client as unknown as SupabaseClient<ClinicDatabase>;
}

export const clinicDb = clinicClient(supabase);
