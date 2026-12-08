import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { StaffSalary } from "@/components/staff-salary";
import { StaffTeam } from "@/components/staff-team";
import { todayPK } from "@/lib/format";
import { buildSalarySlipPdf, type SalarySlip } from "@/lib/salary-slip";
import type { SalaryEntry, StaffProfile } from "@/lib/staff-payroll";
import type { Me } from "@/lib/permissions";

const mock = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), download: vi.fn(), print: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mock.from, rpc: mock.rpc } }));
vi.mock("@/lib/salary-slip", async (original) => ({
  ...(await original<typeof import("@/lib/salary-slip")>()),
  downloadSalarySlip: mock.download,
  printSalarySlip: mock.print,
}));
vi.mock("@/lib/settings", async (original) => {
  const settings = await original<typeof import("@/lib/settings")>();
  return { ...settings, fetchSettings: async () => settings.DEFAULTS };
});

const staff: StaffProfile = {
  id: "staff-1",
  name: "Sara Khan",
  gender: "female",
  age: 31,
  designation: "Clinic coordinator",
  active: true,
  base_salary: 45000,
  created_by: "owner",
  created_at: "2025-01-01",
  updated_at: "2025-01-01",
};
const paid: SalaryEntry = {
  id: "salary-1",
  staff_id: staff.id,
  month: "2025-05-01",
  base: 50000,
  deductions: 2000,
  advance: 4000,
  net: 44000,
  status: "paid",
  paid_on: "2025-05-31",
  created_by: "owner",
  created_at: "2025-05-01",
  updated_at: "2025-05-31",
};
const rate = { staff_id: staff.id, effective_month: "2025-05-01", amount: 60000 };
const owner: Me = { id: "owner", name: "Owner", role: "owner", revision: 0, permissions: [] };

function queries() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["staff"], [staff]);
  client.setQueryData(["staff", "with-salary"], [staff]);
  client.setQueryData(["staff-salary-rates"], [rate]);
  client.setQueryData(["salary", todayPK().slice(0, 7)], {
    salaries: [],
    attendance: [],
    advances: [],
  });
  vi.spyOn(client, "invalidateQueries").mockResolvedValue();
  return client;
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const change = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  mock.rpc.mockResolvedValue({ error: null });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => vi.unstubAllGlobals());

it("downloads and prints a paid month's saved amounts after a rate change", async () => {
  const client = queries();
  client.setQueryData(["salary", "2025-05"], { salaries: [paid], attendance: [], advances: [] });
  render(
    <QueryClientProvider client={client}>
      <StaffSalary canCreate canEdit showAttendance />
    </QueryClientProvider>,
  );

  change("Salary month", "2025-05");
  expect(screen.getByText("PKR 50,000")).toBeInTheDocument();
  expect(screen.getByText("PKR 44,000")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Record advance" })).not.toBeInTheDocument();
  click("Download PDF");
  await waitFor(() => expect(screen.getByRole("button", { name: "Print" })).toBeEnabled());
  click("Print");
  const slip = expect.objectContaining({
    staff,
    month: paid.month,
    status: "paid",
    base: 50000,
    advance: 4000,
    deductions: 2000,
    net: 44000,
  });
  expect(mock.download).toHaveBeenCalledWith(slip);
  expect(mock.print).toHaveBeenCalledWith(slip);
});

it("uses the effective rate and dated advances on a draft and records a new advance", async () => {
  const client = queries();
  client.setQueryData(["salary", "2025-06"], {
    salaries: [],
    attendance: [{ staff_id: staff.id, status: "half_day" }],
    advances: [
      {
        id: "advance-1",
        staff_id: staff.id,
        amount: 3000,
        advance_date: "2025-06-01",
        note: "Cash",
      },
    ],
  });
  render(
    <QueryClientProvider client={client}>
      <StaffSalary canCreate canEdit={false} showAttendance />
    </QueryClientProvider>,
  );

  change("Salary month", "2025-06");
  expect(screen.getByText("PKR 60,000")).toBeInTheDocument();
  expect(screen.getByText("PKR 56,000")).toBeInTheDocument();
  click("Record advance");
  expect(screen.getByText("Cash")).toBeInTheDocument();
  change("Amount (PKR)", "2000");
  change("Advance date", "2025-06-05");
  change("Note (optional)", " Transport ");
  click("Save advance");
  await waitFor(() =>
    expect(mock.rpc).toHaveBeenCalledWith(
      "record_staff_advance",
      expect.objectContaining({
        p_staff_id: staff.id,
        p_amount: 2000,
        p_advance_date: "2025-06-05",
        p_note: "Transport",
      }),
    ),
  );
});

it("cancels unsaved staff edits and submits the selected effective month", async () => {
  render(
    <QueryClientProvider client={queries()}>
      <StaffTeam access={owner} />
    </QueryClientProvider>,
  );

  click("Edit Sara Khan");
  change("Name", "Discard this edit");
  click("Cancel");
  expect(mock.rpc).not.toHaveBeenCalled();

  click("Edit Sara Khan");
  expect(screen.getByLabelText("Name")).toHaveValue("Sara Khan");
  change("Effective month", "2027-03");
  change("Monthly salary (PKR)", "65000");
  change("Age", "32");
  change("Designation", "Senior coordinator");
  click("Save");
  await waitFor(() =>
    expect(mock.rpc).toHaveBeenCalledWith(
      "save_staff_profile",
      expect.objectContaining({
        p_staff_id: staff.id,
        p_new: false,
        p_gender: "female",
        p_age: 32,
        p_designation: "Senior coordinator",
        p_effective_month: "2027-03-01",
        p_salary: 65000,
      }),
    ),
  );
});

it("confirms a staff deletion and offers a separately confirmed deactivation when history blocks it", async () => {
  const message = "Is staff member ki salary history hai. Delete nahi ho sakta. Deactivate karein.";
  mock.rpc.mockResolvedValueOnce({ error: { code: "23503", message } });
  const update = vi.fn();
  const eq = vi.fn();
  const select = vi.fn();
  mock.from.mockReturnValue({ update });
  update.mockReturnValue({ eq });
  eq.mockReturnValue({ select });
  select.mockReturnValue({ single: async () => ({ error: null }) });
  render(
    <QueryClientProvider client={queries()}>
      <StaffTeam access={owner} />
    </QueryClientProvider>,
  );

  click("Delete Sara Khan");
  click("Cancel");
  expect(mock.rpc).not.toHaveBeenCalled();

  click("Delete Sara Khan");
  click("Delete staff member");
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(mock.rpc).toHaveBeenCalledWith("delete_clinic_record", { p_table: "staff", p_id: staff.id });

  click("Deactivate…");
  expect(screen.getByRole("alertdialog", { name: "Deactivate staff member?" })).toBeInTheDocument();
  expect(update).not.toHaveBeenCalled();
  click("Deactivate");
  await waitFor(() => expect(update).toHaveBeenCalledWith({ active: false }));
  expect(eq).toHaveBeenCalledWith("id", staff.id);
});

it("requires confirmation when saving a staff edit with Active switched off", async () => {
  render(
    <QueryClientProvider client={queries()}>
      <StaffTeam access={owner} />
    </QueryClientProvider>,
  );
  click("Edit Sara Khan");
  fireEvent.click(screen.getByRole("switch", { name: "Active staff member" }));
  click("Save");
  expect(mock.rpc).not.toHaveBeenCalled();
  click("Save and deactivate");
  await waitFor(() => expect(mock.rpc).toHaveBeenCalledWith("save_staff_profile", expect.objectContaining({ p_active: false })));
});

it("renders the clinic logo and payroll fields in a printable PDF", async () => {
  const logo = new Blob([new Uint8Array(readFileSync("public/logo.png"))], { type: "image/png" });
  const fetchLogo = vi.fn().mockResolvedValue({ blob: async () => logo });
  vi.stubGlobal("fetch", fetchLogo);
  vi.stubGlobal(
    "Image",
    class {
      width = 500;
      height = 500;
      onload?: () => void;
      set src(_value: string) {
        this.onload?.();
      }
    },
  );
  const slip: SalarySlip = { ...paid, staff, paidOn: paid.paid_on };
  const pdf = await buildSalarySlipPdf(slip, true);
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(pdf);
  });

  expect(fetchLogo).toHaveBeenCalledWith("/logo.png");
  for (const text of [
    "%PDF-",
    "/Subtype /Image",
    "Evergrace Aesthetics Clinic",
    "SALARY SLIP",
    "May 2025",
    "Sara Khan",
    "Female",
    "31",
    "Clinic coordinator",
    "Total salary",
    "Advance deducted",
    "Net payable",
    "PKR 44,000",
    "/N /Print",
  ])
    expect(content).toContain(text);
}, 20_000);
