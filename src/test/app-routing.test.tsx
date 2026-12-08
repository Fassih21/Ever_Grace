import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { routeTree } from "@/routeTree.gen";
import { changePermission, clinicLandingPage, isClinicPageAllowed, visibleClinicPages, type Me, type PermissionOption } from "@/lib/permissions";

// Match routes without running loaders or rendering: loaders may need a server or
// network the test run lacks, and jsdom never loads the stylesheets React waits on.
describe("App routing", () => {
  it("matches a page for / instead of falling back to not found", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/");

    expect(matches.at(-1)?.routeId).not.toBe(rootRouteId);
  });

  it("lands on an allowed page and blocks protected detail routes", () => {
    const staff: Me = { id: "staff", name: "Staff", role: "staff", revision: 1, permissions: ["expenses.create"] };
    expect(clinicLandingPage(staff)).toBe("/expenses");
    expect(isClinicPageAllowed(staff, "/appointments/example")).toBe(false);
    expect(isClinicPageAllowed(staff, "/patients/example")).toBe(false);
    expect(visibleClinicPages(staff, [])).toEqual(["/expenses"]);
    expect(clinicLandingPage({ ...staff, permissions: [] })).toBeUndefined();
  });

  it("keeps the Owner's Settings link available", () => {
    const owner: Me = { id: "owner", name: "Owner", role: "owner", revision: 0, permissions: [] };
    expect(visibleClinicPages(owner, ["/settings"])).toContain("/settings");
  });

  it("adds required views and removes dependent grants for a permission change", () => {
    const options: PermissionOption[] = [
      { permission: "staff.view", manager_default: true, requires_view: null },
      { permission: "payroll.view", manager_default: true, requires_view: "staff.view" },
      { permission: "payroll.edit", manager_default: false, requires_view: "payroll.view" },
    ];
    const granted = changePermission(options, [], "payroll.edit", true);
    expect(new Set(granted)).toEqual(new Set(["staff.view", "payroll.view", "payroll.edit"]));
    expect(changePermission(options, granted, "staff.view", false)).toEqual([]);
  });
});
