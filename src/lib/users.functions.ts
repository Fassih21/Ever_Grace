import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { clinicClient } from "./clinic-db";
import { CLINIC_ROLES, PERMISSION_ACTIONS, PERMISSION_MODULES, type Permission } from "./permissions";

const permission = z.custom<Permission>((value) => {
  if (typeof value !== "string") return false;
  const [module, action, extra] = value.split(".");
  return extra === undefined
    && PERMISSION_MODULES.some(([key]) => key === module)
    && PERMISSION_ACTIONS.some((key) => key === action);
});
const accessInput = z.object({
  role: z.enum(CLINIC_ROLES),
  active: z.boolean(),
  permissions: z.array(permission).nullable(),
});

export const createClinicUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => accessInput.extend({
    fullName: z.string().trim().min(1, "Enter a name"),
    email: z.string().trim().email(),
    password: z.string().min(8, "Password must be at least 8 characters"),
  }).parse(input))
  .handler(async ({ data, context }) => {
    const db = clinicClient(context.supabase);
    const owner = await db.rpc("clinic_is_owner");
    if (owner.error) return { id: null, error: "Could not verify Owner access" };
    if (owner.data !== true) return { id: null, error: "Only an active Owner can add users" };
    if (data.role === "owner" && (!data.active || data.permissions?.length)) {
      return { id: null, error: "Owner access requires an active account with full permissions" };
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: identity, error } = await supabaseAdmin.auth.admin.createUser({
      email: data.email,
      password: data.password,
      email_confirm: true,
      user_metadata: { full_name: data.fullName },
    });
    if (error || !identity.user) return { id: null, error: error?.message ?? "Could not create user" };

    // The Auth trigger creates an inactive profile. Keep it available for an Owner
    // to finish provisioning if the access call fails or its response is lost.
    const { error: accessError } = await db.rpc("set_clinic_user_access", {
      p_user_id: identity.user.id,
      p_role: data.role,
      p_active: data.active,
      p_permissions: data.permissions,
      p_expected_revision: 0,
    });
    return { id: identity.user.id, error: accessError?.message ?? null };
  });

export const updateClinicUserAccess = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => accessInput.extend({
    userId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
  }).parse(input))
  .handler(async ({ data, context }) => {
    const { error } = await clinicClient(context.supabase).rpc("set_clinic_user_access", {
      p_user_id: data.userId,
      p_role: data.role,
      p_active: data.active,
      p_permissions: data.permissions,
      p_expected_revision: data.revision,
    });
    return { error: error?.message ?? null };
  });
