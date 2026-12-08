import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditVisitInvoice } from "@/components/edit-visit-invoice";
import { InvoiceDialog } from "@/components/invoice-dialog";
import { MakeInvoice } from "@/components/make-invoice";
import { ReceivePayment } from "@/components/receive-payment";
import { todayPK } from "@/lib/format";
import type { InvoiceData } from "@/lib/invoice";
import type { Me, Permission } from "@/lib/permissions";
import { DEFAULTS } from "@/lib/settings";
import { Route as InvoicesRoute } from "@/routes/_app/invoices";

const mock = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  pdf: vi.fn(),
  download: vi.fn(),
  error: vi.fn(),
  access: { id: "owner", name: "Owner", role: "owner", revision: 0, permissions: [] } as Me,
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mock.rpc, from: mock.from } }));
vi.mock("@/components/clinic-access", async () => {
  const { hasPermission } = await import("@/lib/permissions");
  return {
    useClinicAccess: () => mock.access,
    usePermission: (permission: Permission) => hasPermission(mock.access, permission),
  };
});
vi.mock("@/lib/invoice", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/invoice")>(),
  buildInvoicePdf: mock.pdf,
  downloadBlob: mock.download,
}));
vi.mock("sonner", () => ({ toast: { error: mock.error, success: vi.fn() } }));

const patient = { name: "Test Patient", phone: "03001234567", gender: null };
const payment = (amount: number) => ({ amount, method: "cash", paid_at: "2026-12-06T10:00:00Z" });
type Payment = ReturnType<typeof payment>;
const existing = {
  id: "invoice-123", patient_id: "patient", appointment_id: "visit", inv_date: "2026-12-06", inv_time: null,
  total: 33000, discount: 63000, items: [{ name: "Procedure", qty: 2, price: 48000 }],
};

function from(table: string, payments: Payment[], hasInvoice: boolean) {
  const query = {
    select: () => query,
    eq: () => query,
    filter: () => query,
    order: async () => ({ data: table === "payments" ? payments : hasInvoice ? [{
      id: "visit", appt_date: existing.inv_date, total_amount: existing.total, paid_total: 10000,
      start_slot: null, has_invoice: true,
    }] : [], error: null }),
    maybeSingle: async () => ({ data: table === "visit_invoices" ? existing
      : hasInvoice ? { id: "patient", gender: null } : null, error: null }),
    single: async () => ({ data: table === "appointment_balance"
      ? { paid_total: payments.reduce((sum, p) => sum + p.amount, 0) } : patient, error: null }),
  };
  return query;
}

function queryClient() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["app-settings"], DEFAULTS);
  client.setQueryData(["services"], []);
  return client;
}

function open(phone = patient.phone) {
  const client = queryClient();
  render(<QueryClientProvider client={client}>
    <MakeInvoice target={{ ...patient, phone }} onClose={() => {}} />
  </QueryClientProvider>);
}

const fill = (field: string, value: string) => fireEvent.change(screen.getByPlaceholderText(field), { target: { value } });
const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const pdfData = () => mock.pdf.mock.lastCall?.[0] as InvoiceData;

function enterInvoice(received: string, discount = "63000") {
  fill("Procedure", "Procedure");
  fill("Unit price", "96000");
  fill("Discount", discount);
  fill("Received", received);
}

let payments: Payment[];

beforeEach(() => {
  vi.resetAllMocks();
  mock.access = { id: "owner", name: "Owner", role: "owner", revision: 0, permissions: [] };
  payments = [];
  mock.from.mockImplementation((table: string) => from(table, payments, false));
  mock.pdf.mockResolvedValue(new Blob());
  mock.rpc.mockImplementation((_name, args) => ({
    single: () => ({ overrideTypes: async () => {
      if (args.p_paid > 0) payments.push(payment(args.p_paid));
      return { data: { ...existing, id: args.p_invoice_id, items: args.p_items, discount: args.p_discount, description: args.p_description ?? null }, error: null };
    } }),
  }));
});

describe("Make invoice installments", () => {
  it("saves one installment and reads the latest ledger on another download", async () => {
    open();
    enterInvoice("10000");
    expect(screen.getByText("Rs 23,000")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Download PDF" })).toBeEnabled());
    click("Download PDF");
    await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(1));
    expect(mock.rpc).toHaveBeenCalledWith("save_visit_invoice", expect.objectContaining({
      p_appointment_id: null, p_phone: patient.phone, p_discount: 63000, p_paid: 10000,
    }));
    expect(pdfData().payments.map((p) => p.amount)).toEqual([10000]);
    payments.push(payment(5000));
    click("Download PDF");
    await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(2));
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    expect(pdfData().payments.map((p) => p.amount)).toEqual([10000, 5000]);
  });

  it("saves and reprints a description with separate quantity and unit price", async () => {
    open();
    fill("Procedure", "12-Step Hydra Facial");
    fill("Qty", "2");
    fill("Unit price", "6000");
    change("Description / note", "  Two sessions booked.  ");
    fill("Received", "5000");
    await waitFor(() => expect(screen.getByRole("button", { name: "Download PDF" })).toBeEnabled());
    click("Download PDF");
    await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(1));
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("save_visit_invoice", expect.objectContaining({
      p_items: [{ name: "12-Step Hydra Facial", qty: 2, price: 6000 }],
      p_description: "Two sessions booked.",
      p_paid: 5000,
    }));
    expect(pdfData().lines).toEqual([{ service: "12-Step Hydra Facial", qty: 2, unitPrice: 6000 }]);
    expect(pdfData().description).toBe("Two sessions booked.");
  });

  it("saves zero received with a percentage discount and an empty ledger", async () => {
    open();
    enterInvoice("0", "25");
    click("Rs");
    expect(screen.getAllByText("Rs 72,000")).toHaveLength(2);
    await waitFor(() => expect(screen.getByRole("button", { name: "Download PDF" })).toBeEnabled());
    click("Download PDF");
    await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(1));
    expect(mock.rpc).toHaveBeenCalledWith("save_visit_invoice", expect.objectContaining({ p_discount: 24000, p_paid: 0 }));
    expect(mock.rpc.mock.lastCall?.[1]).not.toHaveProperty("p_description");
    expect(pdfData().payments).toEqual([]);
  });

  it("blocks overpayment and allows a PDF-only download without a phone", async () => {
    open("");
    enterInvoice("33001");
    click("Download PDF");
    expect(mock.error).toHaveBeenLastCalledWith("Received cannot exceed the remaining amount due.");
    fill("Received", "10000");
    click("Download PDF");
    expect(mock.error).toHaveBeenLastCalledWith(expect.stringContaining("Valid phone"));
    fireEvent.change(screen.getByLabelText("Save invoice"), { target: { value: "no" } });
    change("Description / note", "PDF-only note");
    click("Download PDF");
    await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(1));
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(pdfData().payments.map((p) => p.amount)).toEqual([10000]);
    expect(pdfData().description).toBe("PDF-only note");
  });

  it("opens the saved invoice for a linked visit without writing again", async () => {
    payments.push(payment(10000));
    mock.from.mockImplementation((table: string) => from(table, payments, true));
    open();
    const visit = await screen.findByLabelText("Link to visit");
    fireEvent.change(visit, { target: { value: "visit" } });
    click("Download PDF");
    await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(1));
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(pdfData().payments.map((p) => p.amount)).toEqual([10000]);
    expect(pdfData().lines).toEqual([{ service: "Procedure", qty: 2, unitPrice: 48000 }]);
  });

  it.each([true, false])("opens the PDF print preview with save set to %s", async (keep) => {
    const preview = { opener: window, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(preview as unknown as Window);
    vi.stubGlobal("URL", class extends URL {
      static override createObjectURL() { return "blob:invoice"; }
    });
    try {
      open(keep ? patient.phone : "");
      enterInvoice("10000");
      if (!keep) fireEvent.change(screen.getByLabelText("Save invoice"), { target: { value: "no" } });
      await waitFor(() => expect(screen.getByRole("button", { name: "Print" })).toBeEnabled());
      click("Print");
      expect(window.open).toHaveBeenCalledWith("", "_blank");
      await waitFor(() => expect(preview.location.replace).toHaveBeenCalledWith("blob:invoice"));
      expect(mock.rpc).toHaveBeenCalledTimes(keep ? 1 : 0);
      expect(pdfData().payments.map((p) => p.amount)).toEqual([10000]);
    } finally {
      vi.mocked(window.open).mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("renders item columns, a note and the discounted installment balance in the PDF", async () => {
    mock.from.mockReturnValue({ select: async () => ({ data: [] }) });
    const { buildInvoicePdf } = await vi.importActual<typeof import("@/lib/invoice")>("@/lib/invoice");
    const blob = await buildInvoicePdf({
      number: "EVG-test", date: "6 December 2026", patient, extraDiscount: 63000,
      lines: [{ service: "Procedure", qty: 2, unitPrice: 48000 }],
      payments: [{ date: "6 Dec 2026", method: "Cash", amount: 10000 }],
      description: "First appointment complete.\nOne session left.",
    });
    const pdf = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(blob);
    });
    expect(pdf).toMatch(/\(Qty\) Tj[\s\S]*\(Unit price\) Tj[\s\S]*\(Line total\) Tj/);
    expect(pdf).toMatch(/\(Procedure\) Tj[\s\S]*\(2\) Tj[\s\S]*\(Rs 48,000\) Tj[\s\S]*\(Rs 96,000\) Tj/);
    expect(pdf).toMatch(/\(Rs 96,000\) Tj[\s\S]*\(Description \/ note\) Tj[\s\S]*\(First appointment complete\.\) Tj[\s\S]*\(One session left\.\) Tj/);
    expect(pdf).toMatch(/\(Paid\) Tj[\s\S]*\(Rs 10,000\) Tj/);
    expect(pdf).toMatch(/\(Pending\) Tj[\s\S]*\(Rs 23,000\) Tj/);
  });

  it("appends a later patient payment through the existing RPC and refreshes affected queries", async () => {
    const client = new QueryClient();
    const keys = [["patient-detail", "patient"], ["pending"], ["dash", "today", existing.inv_date, existing.inv_date]];
    keys.forEach((key) => client.setQueryData(key, 23000));
    mock.rpc.mockResolvedValue({ data: "payment-id", error: null });
    const close = vi.fn();
    render(<QueryClientProvider client={client}>
      <ReceivePayment target={{ id: "visit", balance: 23000, who: patient.name }} onClose={close} />
    </QueryClientProvider>);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "5000" } });
    click("Save payment");
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("receive_appointment_payment", {
      p_appointment_id: "visit", p_amount: 5000, p_method: "cash",
    });
    keys.forEach((key) => expect(client.getQueryState(key)?.isInvalidated).toBe(true));
  });
});

describe("Saved invoice edits and reprints", () => {
  const invoice = { ...existing, inv_time: "18:30:00", description: "Old note", patient_name: "Invoice Name", patient_gender: null };

  function openEdit() {
    const client = queryClient();
    const close = vi.fn();
    render(<QueryClientProvider client={client}>
      <EditVisitInvoice target={{ invoice, patient: { ...patient, name: invoice.patient_name } }} onClose={close} />
    </QueryClientProvider>);
    return { client, close };
  }

  it("submits changed invoice fields and refreshes balances through the edit RPC", async () => {
    payments.push(payment(10000));
    const { client, close } = openEdit();
    const keys = [["visit-invoices"], ["pending"], ["dash", "today"], ["patient-detail", "patient"]];
    keys.forEach((key) => client.setQueryData(key, 23000));
    expect(await screen.findByText("Rs 10,000")).toBeInTheDocument();
    expect(screen.getByLabelText("Description / note")).toHaveValue("Old note");
    change("Patient name", "Corrected Name");
    change("Gender", "female");
    change("Invoice date", "2026-12-07");
    change("Invoice time (PKT)", "14:20");
    fill("Procedure", "Hydra Facial");
    fill("Qty", "4");
    fill("Unit price", "6000");
    change("Discount (Rs)", "1000");
    change("Description / note", "  Replacement note.  ");
    expect(screen.getByText("Rs 13,000")).toBeInTheDocument();
    click("Save changes");
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("update_visit_invoice", {
      p_invoice_id: invoice.id, p_name: "Corrected Name", p_gender: "female", p_date: "2026-12-07", p_time: "14:20",
      p_items: [{ name: "Hydra Facial", qty: 4, price: 6000 }], p_discount: 1000, p_description: "Replacement note.",
    });
    expect(payments.map((p) => p.amount)).toEqual([10000]);
    keys.forEach((key) => expect(client.getQueryState(key)?.isInvalidated).toBe(true));
  });

  it("blocks a total below the displayed payment history", async () => {
    payments.push(payment(10000));
    openEdit();
    await screen.findByText("Rs 10,000");
    change("Discount (Rs)", "90000");
    click("Save changes");
    expect(screen.getByRole("alert")).toHaveTextContent("Total cannot be less than the amount already paid (Rs 10,000).");
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("shows the edit RPC error when a concurrent payment changed the balance", async () => {
    payments.push(payment(10000));
    mock.rpc.mockReturnValue({ single: () => ({ overrideTypes: async () => ({
      data: null, error: { message: "Total cannot be less than the amount already paid (Rs 15000)." },
    }) }) });
    const { close } = openEdit();
    await screen.findByText("Rs 10,000");
    change("Discount (Rs)", "84000");
    click("Save changes");
    expect(await screen.findByRole("alert")).toHaveTextContent("amount already paid (Rs 15000)");
    expect(close).not.toHaveBeenCalled();
  });

  it("uses the linked invoice details and current payments for an appointment PDF", async () => {
    payments.push(payment(10000), payment(5000));
    mock.from.mockImplementation((table: string) => table === "visit_invoices"
      ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: invoice, error: null }) }) }) }
      : from(table, payments, false));
    render(<QueryClientProvider client={queryClient()}>
      <InvoiceDialog target={{ patientId: "patient", date: existing.inv_date, appointmentId: "visit" }} onClose={() => {}} />
    </QueryClientProvider>);
    fireEvent.click(await screen.findByRole("button", { name: "Download PDF" }));
    await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(1));
    expect(pdfData()).toMatchObject({
      patient: { name: "Invoice Name", phone: patient.phone, gender: null },
      description: "Old note", time: "6:30 PM",
      lines: [{ service: "Procedure", qty: 2, unitPrice: 48000 }],
    });
    expect(pdfData().payments.map((p) => p.amount)).toEqual([10000, 5000]);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("offers Edit for saved visits and downloads legacy walk-ins with their original billing", async () => {
    const client = queryClient();
    client.setQueryData(["appts", "scheduled", todayPK()], []);
    const walkin = { ...existing, id: "walkin", items: [{ name: "Legacy Facial", qty: 2, price: 6000 }], total: 11000, discount: 1000, paid: 11000, method: "cash" };
    client.setQueryData(["walkin-all"], [{ ...walkin, ...patient }]);
    client.setQueryData(["visit-invoices"], { pages: [[{ invoice, patient: { ...patient, name: invoice.patient_name } }]], pageParams: [0] });
    const Invoices = InvoicesRoute.options.component!;
    render(<QueryClientProvider client={client}><Invoices /></QueryClientProvider>);
    const walkinRow = screen.getByText(/Legacy Facial/).parentElement!.parentElement!;
    expect(within(walkinRow).queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    fireEvent.click(within(walkinRow).getByRole("button", { name: "Download" }));
    await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(1));
    expect(pdfData()).toMatchObject({ extraDiscount: 1000, lines: [{ service: "Legacy Facial", qty: 2, unitPrice: 6000 }] });
    expect(pdfData().payments.map((p) => p.amount)).toEqual([11000]);
    click("Edit");
    expect(screen.getByRole("dialog", { name: "Edit invoice" })).toBeInTheDocument();
    expect(screen.getByLabelText("Patient name")).toHaveValue("Invoice Name");
  });

  it("shows saved invoice totals without payment or edit controls to an invoice-only reader", () => {
    mock.access = { id: "staff", name: "Staff", role: "staff", revision: 1, permissions: ["invoices.view"] };
    const client = queryClient();
    client.setQueryData(["walkin-all"], []);
    client.setQueryData(["visit-invoices"], {
      pages: [[{ invoice, patient: { name: invoice.patient_name, phone: "" } }]],
      pageParams: [0],
    });
    const Invoices = InvoicesRoute.options.component!;
    render(<QueryClientProvider client={client}><Invoices /></QueryClientProvider>);
    expect(screen.getByText("Rs 33,000")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /new invoice|edit|download/i })).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Search name or phone")).not.toBeInTheDocument();
    expect(mock.from).not.toHaveBeenCalled();
  });
});
