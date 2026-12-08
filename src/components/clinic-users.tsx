import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LockKeyhole, Plus } from "lucide-react";
import { toast } from "sonner";
import { clinicDb } from "@/lib/clinic-db";
import { pageAll } from "@/lib/shared";
import { createClinicUser, updateClinicUserAccess } from "@/lib/users.functions";
import { CLINIC_ROLES, PERMISSION_ACTIONS, PERMISSION_MODULES, changePermission, permissionPreset, type Permission, type PermissionOption, type Role } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";

const usersKey = ["clinic-users"] as const;
const actionLabels = { view: "View", create: "Create", edit: "Edit", delete: "Delete" } as const;

async function fetchUsers() {
  // Read revisions first so a concurrent access save causes a stale-revision error.
  const profiles = await pageAll((from, to) => clinicDb.from("profiles")
    .select("id,full_name,is_active,access_revision").order("full_name").order("id").range(from, to));
  const [roles, permissions, catalog] = await Promise.all([
    pageAll((from, to) => clinicDb.from("user_roles").select("user_id,role").order("user_id").range(from, to)),
    pageAll((from, to) => clinicDb.from("clinic_user_permissions").select("user_id,permission")
      .order("user_id").order("permission").range(from, to)),
    clinicDb.from("clinic_permission_catalog").select("permission,manager_default,requires_view"),
  ]);
  if (catalog.error) throw catalog.error;

  const rolesByUser = new Map(roles.map((role) => [role.user_id, role.role]));
  const grants = new Map<string, Permission[]>();
  for (const row of permissions) {
    const current = grants.get(row.user_id) ?? [];
    current.push(row.permission);
    grants.set(row.user_id, current);
  }
  return {
    users: profiles.map((profile) => ({
      ...profile, role: rolesByUser.get(profile.id) ?? null, permissions: grants.get(profile.id) ?? [],
    })),
    options: catalog.data,
  };
}

type ClinicUser = Awaited<ReturnType<typeof fetchUsers>>["users"][number];

export function ClinicUsers() {
  const result = useQuery({ queryKey: usersKey, queryFn: fetchUsers });
  const [selection, setSelection] = useState<string | null>(null);

  if (result.isPending) return <p role="status" className="mt-5 text-sm">Loading users…</p>;
  if (result.isError) return <p role="alert" className="mt-5 text-sm text-destructive">Could not load users and permissions.</p>;

  const user = result.data.users.find((item) => item.id === selection);
  return (
    <div className="mt-5 grid items-start gap-4 lg:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)]">
      <div className="overflow-hidden rounded-2xl border bg-card">
        <div className="border-b p-3">
          <Button type="button" variant={selection === "new" ? "default" : "outline"} className="w-full" onClick={() => setSelection("new")}>
            <Plus /> Add user
          </Button>
        </div>
        <ul className="max-h-76 divide-y overflow-y-auto lg:max-h-[34rem]" aria-label="Clinic users">
          {result.data.users.map((item) => (
            <li key={item.id}>
              <button type="button" aria-pressed={item.id === selection} onClick={() => setSelection(item.id)}
                className={cn("grid w-full gap-0.5 px-4 py-3 text-left hover:bg-muted/70", item.id === selection && "bg-muted")}>
                <span className="truncate text-sm font-semibold">{item.full_name}</span>
                <span className="text-xs capitalize text-muted-foreground">{item.role ?? "Unassigned"} · {item.is_active ? "Active" : "Inactive"}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {user?.role === "owner" ? (
        <section className="space-y-2 rounded-2xl border bg-card p-5">
          <h2 className="flex items-center gap-2 text-lg font-semibold"><LockKeyhole className="size-4" /> {user.full_name}</h2>
          <p className="text-sm text-muted-foreground">Active Owner · Full access is protected.</p>
        </section>
      ) : user || selection === "new" ? (
        <AccessEditor key={user?.id ?? "new"} user={user} options={result.data.options} onSelect={setSelection} />
      ) : (
        <p className="rounded-2xl border bg-card p-5 text-sm text-muted-foreground">Select a user to review their access.</p>
      )}
    </div>
  );
}

function draftFor(user: ClinicUser | undefined) {
  return { role: user?.role ?? "staff", active: user?.is_active ?? true, permissions: user?.permissions ?? [], revision: user?.access_revision ?? 0 };
}

function AccessEditor({ user, options, onSelect }: {
  user: ClinicUser | undefined;
  options: PermissionOption[];
  onSelect: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState(() => draftFor(user));
  const [credentials, setCredentials] = useState({ fullName: "", email: "", password: "" });
  const [confirmOwner, setConfirmOwner] = useState(false);
  const stale = !!user && user.access_revision !== draft.revision;
  const owner = draft.role === "owner";

  const save = useMutation({
    mutationFn: async () => {
      const { role, active, permissions, revision } = draft;
      const grants = owner ? [] : permissions;
      if (!user) {
        const preset = permissionPreset(options, role);
        const usePreset = preset.length === grants.length && preset.every((grant) => grants.includes(grant));
        const result = await createClinicUser({ data: { ...credentials, role, active, permissions: usePreset ? null : grants } });
        if (!result.id) throw new Error(result.error ?? "Could not add user");
        return { id: result.id, error: result.error };
      }
      const result = await updateClinicUserAccess({ data: { userId: user.id, role, active, permissions: grants, revision } });
      if (result.error) throw new Error(result.error);
      return { id: user.id, error: null };
    },
    onSuccess: async ({ id, error }) => {
      setConfirmOwner(false);
      if (!user) setCredentials({ fullName: "", email: "", password: "" });
      await qc.invalidateQueries({ queryKey: usersKey });
      const latest = qc.getQueryData<Awaited<ReturnType<typeof fetchUsers>>>(usersKey)?.users.find((item) => item.id === id);
      if (latest) setDraft(draftFor(latest));
      onSelect(id);
      if (error) toast.error(`Account created. Review its access before retrying. ${error}`);
      else toast.success(user ? "Access saved" : "User added");
    },
    onError: (error) => toast.error(error.message),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (stale || save.isPending) return;
    if (owner) {
      save.reset();
      setConfirmOwner(true);
    } else save.mutate();
  }

  function selectRole(role: Role) {
    setDraft({
      ...draft, role, active: role === "owner" || draft.active,
      permissions: role === "owner" || !user ? permissionPreset(options, role) : draft.permissions,
    });
  }

  return (
    <form onSubmit={submit} className="min-w-0 overflow-hidden rounded-2xl border bg-card">
      <div className="space-y-4 p-4 sm:p-5">
        <h2 className="serif text-xl">{user?.full_name ?? "Add user"}</h2>
        {!user && (
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1.5 text-sm">Full name<Input autoComplete="off" required value={credentials.fullName} onChange={(e) => setCredentials({ ...credentials, fullName: e.target.value })} /></label>
            <label className="grid gap-1.5 text-sm">Email<Input type="email" autoComplete="off" required value={credentials.email} onChange={(e) => setCredentials({ ...credentials, email: e.target.value })} /></label>
            <label className="grid gap-1.5 text-sm">Password<Input type="password" autoComplete="new-password" minLength={8} required value={credentials.password} onChange={(e) => setCredentials({ ...credentials, password: e.target.value })} /></label>
          </div>
        )}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <label className="grid gap-1.5 text-sm">Role
            <select value={draft.role} disabled={save.isPending} onChange={(e) => selectRole(CLINIC_ROLES.find((role) => role === e.target.value) ?? "staff")}
              className="h-9 min-w-32 rounded-md border bg-background px-3 capitalize">
              {CLINIC_ROLES.map((role) => <option value={role} key={role}>{role}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 py-2 text-sm">
            <Switch checked={draft.active} disabled={owner || save.isPending} onCheckedChange={(active) => setDraft({ ...draft, active })} />
            Account active
          </label>
        </div>
      </div>
      {owner ? (
        <p className="border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">Owners have full access. Their role and active status are protected.</p>
      ) : (
        <div className="border-t">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
            <h3 className="text-sm font-semibold">Permissions</h3>
            <Button type="button" size="sm" variant="outline" disabled={save.isPending} onClick={() => setDraft({ ...draft, permissions: permissionPreset(options, draft.role) })}>
              {draft.role === "manager" ? "Use Manager preset" : "Clear Staff grants"}
            </Button>
          </div>
          <table className="w-full table-fixed text-center text-xs sm:text-sm">
            <thead className="bg-muted/60">
              <tr><th scope="col" className="w-[38%] px-3 py-2 text-left font-medium sm:px-5">Module</th>
                {PERMISSION_ACTIONS.map((action) => <th key={action} scope="col" className="px-0.5 py-2 font-medium">{actionLabels[action]}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y">
              {PERMISSION_MODULES.map(([module, label]) => (
                <tr key={module} className="hover:bg-muted/30">
                  <th scope="row" className="break-words py-2.5 pl-3 pr-1 text-left font-medium sm:pl-5">{label}</th>
                  {PERMISSION_ACTIONS.map((action) => {
                    const key: Permission = `${module}.${action}`;
                    return <td key={action} className="align-middle">
                      {options.some((option) => option.permission === key) ? (
                        <Checkbox className="inline-flex align-middle" aria-label={`${label} — ${actionLabels[action]}`}
                          disabled={save.isPending} checked={draft.permissions.includes(key)} onCheckedChange={(checked) => {
                            setDraft({ ...draft, permissions: changePermission(options, draft.permissions, key, checked === true) });
                          }} />
                      ) : <span aria-hidden className="text-muted-foreground">—</span>}
                    </td>;
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t bg-muted/30 p-4 sm:px-5">
        {stale && <>
          <p role="status" className="mr-auto text-sm text-muted-foreground">This user's access changed.</p>
          <Button type="button" variant="outline" onClick={() => setDraft(draftFor(user))}>Reload access</Button>
        </>}
        <Button type="submit" disabled={stale || save.isPending}>{save.isPending ? "Saving…" : user ? "Save access" : "Create user"}</Button>
      </div>
      <ConfirmActionDialog open={confirmOwner} title="Grant Owner access?" description="This account will be able to manage users and will have protected full access."
        action={{ label: user ? "Promote to Owner" : "Create Owner", run: () => save.mutate() }}
        pending={save.isPending} error={save.error?.message ?? null} onClose={() => setConfirmOwner(false)} />
    </form>
  );
}
