import { queryOptions, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { clinicDb } from "./clinic-db";
import type { Me, Role } from "./permissions";

export type { Me, Role } from "./permissions";

export async function fetchMe(): Promise<Me | null> {
  const {
    data: { session },
    error,
  } = await supabase.auth.getSession();
  if (error) throw error;
  if (!session) return null;
  const uid = session.user.id;
  const [profile, membership, grants] = await Promise.all([
    clinicDb.from("profiles").select("full_name,is_active,access_revision").eq("id", uid).maybeSingle(),
    clinicDb.from("user_roles").select("role").eq("user_id", uid).maybeSingle(),
    clinicDb.from("clinic_user_permissions").select("permission").eq("user_id", uid).order("permission"),
  ]);
  if (profile.error) throw profile.error;
  if (membership.error) throw membership.error;
  if (grants.error) throw grants.error;
  if (!profile.data?.is_active || !membership.data) {
    await supabase.auth.signOut({ scope: "local" });
    return null;
  }
  const role: Role = membership.data.role;
  return {
    id: uid,
    name: profile.data.full_name,
    role,
    revision: profile.data.access_revision,
    permissions: grants.data.map(({ permission }) => permission),
  };
}

export const meQuery = queryOptions({ queryKey: ["me"], queryFn: fetchMe, retry: false });

export function useMe() {
  return useQuery({
    ...meQuery,
    refetchOnWindowFocus: "always",
    refetchInterval: 30_000,
  });
}
