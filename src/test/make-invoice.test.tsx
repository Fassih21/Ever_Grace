import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MakeInvoice } from "@/components/make-invoice";
import { ReceivePayment } from "@/components/receive-payment";
import type { InvoiceData } from "@/lib/invoice";
import { DEFAULTS } from "@/lib/settings";

const mock = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  pdf: vi.fn(),
  download: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mock.rpc, from: mock.from } }));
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
  total: 33000, discount: 63000, items: [{ name: "Procedure", qty: 1, price: 96000 }],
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
    maybeSingle: () => table === "visit_invoices" ? { overrideTypes: async () => ({ data: existing, error: null }) }
      : Promise.resolve({ data: hasInvoice ? { id: "patient", gender: null } : null, error: null }),
    single: async () => ({ data: patient, error: null }),
  };
  return query;
}

function open(phone = patient.phone) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["app-settings"], DEFAULTS);
  client.setQueryData(["services"], []);
  render(<QueryClientProvider client={client}>
    <MakeInvoice target={{ ...patient, phone }} onClose={() => {}} />
  </QueryClientProvider>);
}

const fill = (field: string, value: string) => fireEvent.change(screen.getByPlaceholderText(field), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const pdfData = () => mock.pdf.mock.lastCall?.[0] as InvoiceData;

function enterInvoice(received: string, discount = "63000") {
  fill("Procedure", "Procedure");
  fill("Price", "96000");
  fill("Discount", discount);
  fill("Received", received);
}

let payments: Payment[];

beforeEach(() => {
  vi.resetAllMocks();
  payments = [];
  mock.from.mockImplementation((table: string) => from(table, payments, false));
  mock.pdf.mockResolvedValue(new Blob());
  mock.rpc.mockImplementation((_name, args) => ({
    single: () => ({ overrideTypes: async () => {
      if (args.p_paid > 0) payments.push(payment(args.p_paid));
      return { data: { ...existing, id: args.p_invoice_id, items: args.p_items, discount: args.p_discount }, error: null };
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

  it("saves zero received with a percentage discount and an empty ledger", async () => {
    open();
    enterInvoice("0", "25");
    click("Rs");
    expect(screen.getAllByText("Rs 72,000")).toHaveLength(2);
    await waitFor(() => expect(screen.getByRole("button", { name: "Download PDF" })).toBeEnabled());
    click("Download PDF");
    await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(1));
    expect(mock.rpc).toHaveBeenCalledWith("save_visit_invoice", expect.objectContaining({ p_discount: 24000, p_paid: 0 }));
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
    click("Download PDF");
    await waitFor(() => expect(mock.download).toHaveBeenCalledTimes(1));
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(pdfData().payments.map((p) => p.amount)).toEqual([10000]);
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

  it("renders Paid and Pending in the PDF for the discounted installment", async () => {
    mock.from.mockReturnValue({ select: async () => ({ data: [] }) });
    const { buildInvoicePdf } = await vi.importActual<typeof import("@/lib/invoice")>("@/lib/invoice");
    const blob = await buildInvoicePdf({
      number: "EVG-test", date: "6 December 2026", patient, extraDiscount: 63000,
      lines: [{ service: "Procedure", when: "6 Dec", price: 96000, discount: 0, amount: 96000 }],
      payments: [{ date: "6 Dec 2026", method: "Cash", amount: 10000 }],
    });
    const pdf = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(blob);
    });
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
