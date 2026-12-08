import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { fmtDate, fmtTime } from "@/lib/format";
import { buildInvoicePdf, type InvoiceData, type InvoiceLine } from "@/lib/invoice";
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
  description?: string | null;
  patient_name?: string | null;
  patient_gender?: string | null;
};

type Draft = Pick<VisitInvoice, "id" | "inv_date" | "inv_time" | "items" | "discount" | "description">;
export type VisitInvoicePatient = InvoiceData["patient"];
export const VISIT_INVOICES_PAGE_SIZE = 40;

const db = supabase as SupabaseClient;

export function visitInvoicePatient(invoice: VisitInvoice, patient: VisitInvoicePatient): VisitInvoicePatient {
  return invoice.patient_name == null ? patient : { ...patient, name: invoice.patient_name, gender: invoice.patient_gender ?? null };
}

export function invoiceItemLine(item: InvoiceItem): InvoiceLine {
  return { service: item.name, qty: item.qty, unitPrice: item.price };
}

export async function saveVisitInvoice(draft: Draft, patient: VisitInvoicePatient, appointmentId: string | null, paid: number, method: Method) {
  const description = draft.description?.trim();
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
    ...(description ? { p_description: description } : {}),
  }).single().overrideTypes<VisitInvoice, { merge: false }>();
  if (error?.code === "PGRST202") {
    throw new Error(description
      ? "Saving invoice notes requires the database update. Choose 'Don't save (PDF only)' to download with the note."
      : "Invoice saving is unavailable. Choose 'Don't save (PDF only)' to continue.");
  }
  if (error) throw error;
  return data;
}

export async function updateVisitInvoice(draft: Draft, patient: Pick<VisitInvoicePatient, "name" | "gender">) {
  const { data, error } = await db.rpc("update_visit_invoice", {
    p_invoice_id: draft.id,
    p_name: patient.name,
    p_gender: patient.gender || null,
    p_date: draft.inv_date,
    p_time: draft.inv_time,
    p_items: draft.items,
    p_discount: draft.discount,
    p_description: draft.description?.trim() || null,
  }).single().overrideTypes<VisitInvoice, { merge: false }>();
  if (error?.code === "PGRST202") throw new Error("Editing saved invoices requires the database update.");
  if (error) throw error;
  return data;
}

export async function fetchVisitInvoices(offset = 0) {
  const { data, error } = await db.from("visit_invoices")
    .select("*")
    .order("created_at", { ascending: false }).order("id", { ascending: false })
    .range(offset, offset + VISIT_INVOICES_PAGE_SIZE - 1)
    .overrideTypes<VisitInvoice[], { merge: false }>();
  if (error?.code === "PGRST205" || error?.code === "42P01") return [];
  if (error) throw error;
  return data;
}

export async function findVisitInvoice(appointmentId: string): Promise<VisitInvoice | null> {
  const { data, error } = await db.from("visit_invoices").select("*")
    .eq("appointment_id", appointmentId).maybeSingle();
  if (error?.code === "PGRST205" || error?.code === "42P01") return null;
  if (error) throw error;
  return data as VisitInvoice | null;
}

export function invoicePayment(date: string, method: string, amount: number) {
  return {
    date: fmtDate(date, { day: "numeric", month: "short", year: "numeric" }),
    method: METHODS.find((m) => m.v === method)?.l ?? method,
    amount,
  };
}

export async function makeVisitInvoicePdf(draft: Draft, patient: VisitInvoicePatient, payments: InvoiceData["payments"], hideDiscount: boolean) {
  const number = `EVG-${draft.inv_date.replaceAll("-", "")}-${draft.id.slice(0, 8).toUpperCase()}`;
  const time = draft.inv_time ? fmtTime(draft.inv_time, true) : "";
  const blob = await buildInvoicePdf({
    number,
    date: fmtDate(draft.inv_date, { day: "numeric", month: "long", year: "numeric" }),
    time,
    patient,
    description: draft.description ?? null,
    extraDiscount: draft.discount,
    hideDiscount,
    lines: draft.items.map(invoiceItemLine),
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
  return makeVisitInvoicePdf(invoice, visitInvoicePatient(invoice, patient.data), payments.data.map((p) =>
    invoicePayment(new Date(p.paid_at).toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" }), p.method, p.amount),
  ), hideDiscount);
}
