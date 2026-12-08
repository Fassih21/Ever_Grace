export const CLINIC_ROLES = ["owner", "manager", "staff"] as const;
export type Role = (typeof CLINIC_ROLES)[number];

export const PERMISSION_ACTIONS = ["view", "create", "edit", "delete"] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];
export const PERMISSION_MODULES = [
  ["dashboard", "Dashboard"],
  ["appointments", "Appointments"],
  ["patients", "Patients"],
  ["billing", "Billing and payments"],
  ["invoices", "Invoices"],
  ["expenses", "Expenses"],
  ["staff", "Staff team"],
  ["attendance", "Attendance"],
  ["payroll", "Salary and advances"],
  ["settings", "Clinic settings"],
] as const;
export type Permission = `${(typeof PERMISSION_MODULES)[number][0]}.${PermissionAction}`;

export type PermissionOption = {
  permission: Permission;
  manager_default: boolean;
  requires_view: Permission | null;
};

export type Me = {
  id: string;
  name: string;
  role: Role;
  revision: number;
  permissions: readonly Permission[];
};

export function hasPermission(access: Me, permission: Permission) {
  return access.role === "owner" || access.permissions.includes(permission);
}

export const CLINIC_PAGES = [
  ["/dashboard", ["dashboard.view"]],
  ["/appointments", ["appointments.view"]],
  ["/invoices", ["invoices.view"]],
  ["/patients", ["patients.view"]],
  ["/pending", ["billing.view"]],
  ["/expenses", ["expenses.view", "expenses.create"]],
  ["/staff", ["staff.view"]],
  ["/settings", ["settings.view"]],
] as const satisfies readonly (readonly [string, readonly Permission[]])[];
export type ClinicPath = (typeof CLINIC_PAGES)[number][0];

export function isClinicPageAllowed(access: Me, pathname: string) {
  const page = CLINIC_PAGES.find(([path]) => pathname === path || pathname.startsWith(path + "/"));
  return !!page && page[1].some((permission) => hasPermission(access, permission));
}

export function visibleClinicPages(access: Me, hidden: readonly string[]) {
  return CLINIC_PAGES.filter(([path]) => {
    if (!isClinicPageAllowed(access, path)) return false;
    return (path === "/settings" && access.role === "owner") || !hidden.includes(path);
  }).map(([path]) => path);
}

export function clinicLandingPage(access: Me, hidden: readonly string[] = []) {
  const visible = visibleClinicPages(access, hidden);
  return visible.includes("/appointments") ? "/appointments" : visible[0];
}

export function permissionPreset(options: readonly PermissionOption[], role: Role) {
  return role === "manager"
    ? options.filter((option) => option.manager_default).map((option) => option.permission)
    : [];
}

export function changePermission(
  options: readonly PermissionOption[],
  current: readonly Permission[],
  permission: Permission,
  checked: boolean,
) {
  const lookup = new Map(options.map((option) => [option.permission, option.requires_view]));
  const next = new Set(current);
  if (!lookup.has(permission)) return [...next];
  if (checked) {
    let required: Permission | null = permission;
    while (required && !next.has(required)) {
      next.add(required);
      required = lookup.get(required) ?? null;
    }
  } else {
    next.delete(permission);
    // A parent grant can have both direct and indirect dependents.
    let changed = true;
    while (changed) {
      changed = false;
      for (const grant of next) {
        const required = lookup.get(grant);
        if (required && !next.has(required)) {
          next.delete(grant);
          changed = true;
        }
      }
    }
  }
  return [...next];
}

export function canBookAppointment(access: Me) {
  return hasPermission(access, "appointments.create")
    && hasPermission(access, "patients.create")
    && hasPermission(access, "patients.edit");
}

export function canDownloadVisitInvoice(access: Me) {
  return hasPermission(access, "invoices.view")
    && hasPermission(access, "patients.view")
    && hasPermission(access, "billing.view");
}
