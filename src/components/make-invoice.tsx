import { useRef, useState } from "react";
import { DEFAULTS, useAppSettings } from "@/lib/settings";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useClinicAccess } from "@/components/clinic-access";
import { hasPermission } from "@/lib/permissions";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { blankInvoiceItem, InvoiceDescriptionField, InvoiceItemsFields, isWholeRupeeAmount, readInvoiceItems } from "@/components/invoice-fields";
import { PatientGenderSelect } from "@/components/patient-gender-select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { METHODS, useServices, type Method } from "@/lib/shared";
import { downloadBlob } from "@/lib/invoice";
import { fmtDate, money, normPhone, todayPK } from "@/lib/format";
import { findVisitInvoice, invoicePayment, makeSavedVisitInvoicePdf, makeVisitInvoicePdf, saveVisitInvoice, type VisitInvoice } from "@/lib/visit-invoices";

export type InvTarget = { name: string; phone: string; gender?: string | null };
const num = (v: string) => Math.max(Number(v) || 0, 0);

export function MakeInvoice({ target, onClose }: { target: InvTarget | null; onClose: () => void }) {
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto">
        <DialogHeader><DialogTitle>Make invoice</DialogTitle></DialogHeader>
        {target && <Form key={target.phone + target.name} target={target} />}
      </DialogContent>
    </Dialog>
  );
}

function Form({ target }: { target: InvTarget }) {
  const access = useClinicAccess();
  const canSave = hasPermission(access, "billing.view")
    && hasPermission(access, "patients.view") && hasPermission(access, "appointments.view");
  const canCreateVisit = hasPermission(access, "appointments.create") && hasPermission(access, "patients.create");
  const canWriteGender = hasPermission(access, "patients.edit");
  const services = useServices().data ?? [];
  const [name, setName] = useState(target.name);
  const [phone, setPhone] = useState(target.phone);
  const [genderChoice, setGenderChoice] = useState<string | null>(null);
  const ph = normPhone(phone), targetPhone = normPhone(target.phone);
  const [date, setDate] = useState(todayPK());
  const [time, setTime] = useState(() => new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Karachi", hour: "2-digit", minute: "2-digit" }));
  const [rows, setRows] = useState([blankInvoiceItem()]);
  const [description, setDescription] = useState("");
  const [disc, setDisc] = useState("");
  const [pct, setPct] = useState(false);
  const [received, setReceived] = useState("");
  const [method, setMethod] = useState<Method>("cash");
  const cfg = useAppSettings().data ?? DEFAULTS;
  const [hideO, setHideDisc] = useState<boolean | null>(null);
  const hideDisc = hideO ?? cfg.invoice_hide_discount;
  const [apptId, setApptId] = useState<string | null>(null);
  const [keep, setKeep] = useState(canSave);
  const [saved, setSaved] = useState<VisitInvoice | null>(null);
  const [invoiceId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const validPhone = /^03\d{9}$/.test(ph);
  const qc = useQueryClient();
  const appts = useQuery({
    queryKey: ["inv-appts", ph],
    enabled: keep && !saved && validPhone,
    queryFn: async () => {
      const { data: pt, error: patientError } = await supabase.from("patients").select("id,gender").eq("phone", ph).maybeSingle();
      if (patientError) throw patientError;
      if (!pt) return null;
      const { data, error } = await supabase.from("appointment_balance").select("*")
        .eq("patient_id", pt.id).filter("status", "in", "(booked,completed,on_hold)")
        .order("appt_date", { ascending: false });
      if (error) throw error;
      return { gender: pt.gender, appointments: data };
    },
  });
  const list = appts.data?.appointments ?? [];
  const knownGender = appts.data === undefined && ph === targetPhone ? target.gender : appts.data?.gender;
  const gender = genderChoice ?? knownGender ?? "";
  const defId = list.find((a) => a.appt_date === date && a.start_slot !== null && a.total_amount === 0 && !("has_invoice" in a && a.has_invoice === true))?.id ?? "";
  const linked = keep ? list.find((a) => a.id === (apptId ?? defId)) : undefined;
  const linkedInvoice = linked && "has_invoice" in linked && linked.has_invoice === true;

  const { items, subtotal, error: itemError } = readInvoiceItems(rows);
  const discount = Math.min(pct ? Math.round((subtotal * num(disc)) / 100) : num(disc), subtotal);
  const total = subtotal - discount;
  const canRecordPayment = !keep || hasPermission(access, "billing.create");
  const paid = canRecordPayment ? num(received) : 0;
  const prevPaid = linked?.paid_total ?? 0;
  const balance = Math.max(total - paid - prevPaid, 0);
  const paymentError = total < prevPaid ? "Total cannot be less than the amount already paid."
    : paid > total - prevPaid ? "Received cannot exceed the remaining amount due." : "";

  async function run(print: boolean) {
    if (running.current) return;
    let preview: Window | null = null;
    try {
      if (!saved && !linkedInvoice) {
        if (!name.trim()) throw new Error("Enter patient name");
        if (!date) throw new Error("Enter an invoice date");
        if (itemError) throw new Error(itemError);
        if (paymentError) throw new Error(paymentError);
        if (![discount, paid].every(isWholeRupeeAmount)) {
          throw new Error("Enter valid whole-rupee billing amounts.");
        }
        if (keep && !validPhone) throw new Error("Valid phone daalein, ya 'Don't save' chunein");
        if (keep && appts.isError) throw new Error("Could not look up the patient's visits. Retry or choose 'Don't save'.");
        if (keep && !linked && !canCreateVisit) throw new Error("Choose an existing visit or download a PDF only.");
      }
      if (print) {
        preview = window.open("", "_blank");
        if (!preview) throw new Error("Allow pop-ups to print the invoice, or download the PDF.");
        preview.opener = null;
      }
      running.current = true;
      setBusy(true);
      const draft = { id: invoiceId, inv_date: date, inv_time: time || null, items, discount, description };
      const patient = { name: name.trim(), phone: phone.trim(), gender };
      let invoice = saved;
      if (!invoice && linkedInvoice) {
        invoice = await findVisitInvoice(linked.id!);
        if (!invoice) throw new Error("Could not load the saved invoice.");
        setSaved(invoice);
      } else if (keep && !invoice) {
        invoice = await saveVisitInvoice(draft, { ...patient, phone: ph, gender: canWriteGender ? gender : null }, linked?.id ?? null, paid, method);
        setSaved(invoice);
        void qc.invalidateQueries();
      }
      const { blob, filename } = invoice ? await makeSavedVisitInvoicePdf(invoice, hideDisc)
        : await makeVisitInvoicePdf(draft, patient, paid > 0 ? [invoicePayment(date, method, paid)] : [], hideDisc);
      if (preview && !preview.closed) {
        const url = URL.createObjectURL(blob);
        preview.location.replace(url);
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } else {
        downloadBlob(blob, filename);
      }
    } catch (e) {
      preview?.close();
      toast.error((e as Error).message || "Could not create the invoice");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {saved ? <p className="text-sm text-muted-foreground">Invoice saved. Download or print the latest payment balance.</p> : (
      <fieldset disabled={busy} className="space-y-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
        <Input className="sm:col-span-2" placeholder="Name *" value={name} onChange={(e) => setName(e.target.value)} />
        <Input className="sm:col-span-2" placeholder="Phone" value={phone} onChange={(e) => {
          if (normPhone(e.target.value) !== ph) {
            setGenderChoice(null);
            setApptId(null);
          }
          setPhone(e.target.value);
        }} />
        <PatientGenderSelect className="col-span-2 min-w-0" emptyLabel="Gender (optional)" value={gender} disabled={keep && !canWriteGender} onChange={(e) => setGenderChoice(e.target.value)} />
        <Input className="sm:col-span-3" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <Input className="sm:col-span-3" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
      </div>
        {canSave ? <select aria-label="Save invoice" className="w-full rounded-md border bg-background px-2 py-2 text-sm" value={keep ? "save" : "no"} onChange={(e) => setKeep(e.target.value === "save")}>
          <option value="save">Save in patient list and dashboard (needs phone)</option>
          <option value="no">Don't save (PDF only)</option>
        </select> : <p className="text-sm text-muted-foreground">PDF only</p>}
      {keep && list.length > 0 && (
        <select aria-label="Link to visit" className="w-full rounded-md border bg-background px-2 py-2 text-sm" value={linked?.id ?? ""} onChange={(e) => setApptId(e.target.value)}>
          <option value="" disabled={!canCreateVisit}>{canCreateVisit ? "Create a new visit" : "Choose a visit"}</option>
          {list.map((a) => <option key={a.id!} value={a.id!}>{fmtDate(a.appt_date!, { day: "numeric", month: "short" })} · {services.find((x) => x.id === a.service_id)?.name ?? (a.start_slot === null ? "Walk-in" : "Visit")}{"has_invoice" in a && a.has_invoice === true ? " · Invoice saved" : a.total_amount ? ` · ${money(a.total_amount)}` : " · price not set"}</option>)}
        </select>
      )}
      {linkedInvoice ? <p className="text-sm text-muted-foreground">This visit already has a saved invoice.</p> : <>
      <InvoiceItemsFields rows={rows} onChange={setRows} />
      <InvoiceDescriptionField value={description} onChange={setDescription} />
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="flex gap-2">
          <Input inputMode="numeric" placeholder="Discount" value={disc} onChange={(e) => setDisc(e.target.value)} />
          <Button variant="outline" className="w-14" onClick={() => setPct(!pct)}>{pct ? "%" : "Rs"}</Button>
        </div>
        {canRecordPayment && <div className="flex gap-2">
          <Input inputMode="numeric" placeholder="Received" value={received} onChange={(e) => setReceived(e.target.value)} />
          <select className="rounded-md border bg-background px-2 text-sm" value={method} onChange={(e) => setMethod(e.target.value as Method)}>
            {METHODS.map((m) => <option key={m.v} value={m.v}>{m.l}</option>)}
          </select>
        </div>}
      </div>
      <div className="space-y-1 border-t pt-3 text-sm">
        <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span>{money(subtotal)}</span></div>
        {discount > 0 && <div className="flex justify-between"><span className="text-muted-foreground">Discount</span><span>- {money(discount)}</span></div>}
        <div className="flex justify-between font-semibold"><span>Total</span><span>{money(total)}</span></div>
        {prevPaid > 0 && <div className="flex justify-between"><span className="text-muted-foreground">Previously paid</span><span>{money(prevPaid)}</span></div>}
        <div className="flex justify-between"><span className="text-muted-foreground">Balance</span><span>{money(balance)}</span></div>
        {paymentError && <p className="text-xs text-[#b4443a]">{paymentError}</p>}
        <p className="pt-1 text-center text-xs font-semibold text-[#b4443a]">Payments can't be refunded in any case.</p>
      </div>
      </>}
      </fieldset>
      )}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={hideDisc} onChange={(e) => setHideDisc(e.target.checked)} />Hide discount on invoice</label>
      <div className="flex gap-2">
        <Button className="flex-1" disabled={busy || appts.isLoading} onClick={() => run(false)}>Download PDF</Button>
        <Button className="flex-1" variant="outline" disabled={busy || appts.isLoading} onClick={() => run(true)}>Print</Button>
      </div>
    </div>
  );
}
