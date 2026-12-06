import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { fmtDate, fmtTime } from "@/lib/format";
import { buildInvoicePdf, type InvoiceData } from "@/lib/invoice";
import { METHODS, type Method } from "@/lib/shared";

export type InvoiceItem = { name: string; qty: number; price: number };
export type VisitInvoice = {
  id: string;
  appointment_id: string;
  patient_id: string;
  inv_date: string;
  inv_time: string | null;
  items: InvoiceItem[];
  total: number;
  discount: number;
};

type Draft = Pick<VisitInvoice, "id" | "inv_date" | "inv_time" | "items" | "discount">;

const db = supabase as SupabaseClient;
const invoiceColumns = "id,appointment_id,patient_id,inv_date,inv_time,items,total,discount";

export async function saveVisitInvoice(draft: Draft, patient: InvoiceData["patient"], appointmentId: string | null, paid: number, method: Method) {
  const { data, error } = await db.rpc("save_visit_invoice", {
    p_invoice_id: draft.id,
    p_appointment_id: appointmentId,
    p_phone: patient.phone,
    p_name: patient.name,
    p_gender: patient.gender || null,
    p_date: draft.inv_date,
    p_time: draft.inv_time,
    p_items: draft.items,
    p_discount: draft.discount,
    p_paid: paid,
    p_method: method,
  }).single().overrideTypes<VisitInvoice, { merge: false }>();
  if (error?.code === "PGRST202") {
    throw new Error("Invoice saving is unavailable. Choose 'Don't save (PDF only)' to continue.");
  }
  if (error) throw error;
  return data;
}

export async function fetchVisitInvoices() {
  const { data, error } = await db.from("visit_invoices")
    .select(invoiceColumns)
    .order("created_at", { ascending: false }).limit(40)
    .overrideTypes<VisitInvoice[], { merge: false }>();
  if (error?.code === "PGRST205" || error?.code === "42P01") return [];
  if (error) throw error;
  return data;
}

export async function findVisitInvoice(appointmentId: string) {
  const { data, error } = await db.from("visit_invoices").select(invoiceColumns)
    .eq("appointment_id", appointmentId).maybeSingle().overrideTypes<VisitInvoice, { merge: false }>();
  if (error?.code === "PGRST205" || error?.code === "42P01") return null;
  if (error) throw error;
  return data;
}

export function invoicePayment(date: string, method: string, amount: number) {
  return {
    date: fmtDate(date, { day: "numeric", month: "short", year: "numeric" }),
    method: METHODS.find((m) => m.v === method)?.l ?? method,
    amount,
  };
}

export async function makeVisitInvoicePdf(draft: Draft, patient: InvoiceData["patient"], payments: InvoiceData["payments"], hideDiscount: boolean) {
  const number = `EVG-${draft.inv_date.replaceAll("-", "")}-${draft.id.slice(0, 8).toUpperCase()}`;
  const time = draft.inv_time ? fmtTime(draft.inv_time, true) : "";
  const day = fmtDate(draft.inv_date, { day: "numeric", month: "short" });
  const blob = await buildInvoicePdf({
    number,
    date: fmtDate(draft.inv_date, { day: "numeric", month: "long", year: "numeric" }),
    time,
    patient,
    extraDiscount: draft.discount,
    hideDiscount,
    lines: draft.items.map(({ name, qty, price }) => ({
      service: qty > 1 ? `${name} x ${qty}` : name,
      when: time ? `${day}, ${time}` : day,
      price: price * qty,
      discount: 0,
      amount: price * qty,
    })),
    payments,
  });
  return { blob, filename: `Invoice-${number}-${patient.name.replace(/\s+/g, "-")}.pdf` };
}

export async function makeSavedVisitInvoicePdf(invoice: VisitInvoice, hideDiscount: boolean) {
  const [patient, payments] = await Promise.all([
    supabase.from("patients").select("name,phone,gender").eq("id", invoice.patient_id).single(),
    supabase.from("payments").select("amount,method,paid_at").eq("appointment_id", invoice.appointment_id)
      .eq("voided", false).order("paid_at"),
  ]);
  if (patient.error) throw patient.error;
  if (payments.error) throw payments.error;
  return makeVisitInvoicePdf(invoice, patient.data, payments.data.map((p) =>
    invoicePayment(new Date(p.paid_at).toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" }), p.method, p.amount),
  ), hideDiscount);
}
