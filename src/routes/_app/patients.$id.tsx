import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PatientGenderSelect } from "@/components/patient-gender-select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ReceivePayment, type PayTarget } from "@/components/receive-payment";
import { InvoiceDialog, type InvoiceTarget } from "@/components/invoice-dialog";
import { useClinicAccess } from "@/components/clinic-access";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { canDownloadVisitInvoice, hasPermission } from "@/lib/permissions";
import { clinicDb } from "@/lib/clinic-db";
import { deleteClinicRecord } from "@/lib/clinic-records";
import { appointmentDisplay, appointmentQuery, chip, useServices, useSvcLabel } from "@/lib/shared";
import { DEFAULTS, useAppSettings } from "@/lib/settings";
import { downloadBlob } from "@/lib/invoice";
import { findVisitInvoice, makeSavedVisitInvoicePdf } from "@/lib/visit-invoices";
import { fmtDate, money, normPhone } from "@/lib/format";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/patients/$id")({
  head: () => ({ meta: [{ title: "Patient · Evergrace Clinic" }] }),
  component: Detail,
});

const st: Record<string, string> = {
  booked: "bg-[#fdf3dc] text-[#b7791f]", completed: "bg-[#e3f1ed] text-[#2f7d6b]",
  cancelled: "bg-[#f7e1de] text-[#b4443a]", no_show: "bg-[#eef1f0] text-muted-foreground",
  active: "bg-[#fdf3dc] text-[#b7791f]",
};
const lbl = "mb-1.5 block text-xs text-muted-foreground";

function Detail() {
  const { id } = Route.useParams();
  const qc = useQueryClient();
  const nav = useNavigate();
  const access = useClinicAccess();
  const billing = hasPermission(access, "billing.view");
  const canPrice = hasPermission(access, "billing.edit");
  const canReceive = hasPermission(access, "billing.create");
  const canVoid = hasPermission(access, "billing.delete");
  const appointments = hasPermission(access, "appointments.view");
  const canViewVisits = appointments || billing;
  const canCreate = hasPermission(access, "patients.create");
  const canEdit = hasPermission(access, "patients.edit");
  const canDelete = hasPermission(access, "patients.delete");
  const canDownload = canDownloadVisitInvoice(access);
  const canCreateInvoice = hasPermission(access, "invoices.create");
  const [deleting, setDeleting] = useState(false);
  const [pay, setPay] = useState<PayTarget | null>(null);
  const [inv, setInv] = useState<InvoiceTarget | null>(null);
  const [invoiceLoading, setInvoiceLoading] = useState(false);
  const [voidId, setVoidId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [np, setNp] = useState({ service: "", sessions: "", price: "" });
  const services = useServices().data ?? [];
  const label = useSvcLabel();
  const hideDiscount = (useAppSettings().data ?? DEFAULTS).invoice_hide_discount;

  const q = useQuery({
    queryKey: ["patient-detail", id],
    queryFn: async () => {
      const [patient, visits, payments, plans] = await Promise.all([
        supabase.from("patients").select("id,name,phone,gender").eq("id", id).maybeSingle(),
        canViewVisits ? appointmentQuery(billing).eq("patient_id", id).order("appt_date", { ascending: false }) : null,
        billing ? supabase.from("payments").select("*").eq("patient_id", id).order("paid_at", { ascending: false }) : null,
        supabase.from("treatment_plans").select("id,service_id,total_sessions,status").eq("patient_id", id).order("created_at", { ascending: false }),
      ]);
      for (const result of [patient, visits, payments, plans]) if (result?.error) throw result.error;
      const planRows = plans.data ?? [];
      const prices = billing && planRows.length
        ? await clinicDb.from("clinic_treatment_plan_prices").select("plan_id,total_price").in("plan_id", planRows.map((p) => p.id))
        : null;
      if (prices?.error) throw prices.error;
      return {
        p: patient.data,
        v: (visits?.data ?? []).map(appointmentDisplay),
        pays: payments?.data ?? [],
        plans: planRows,
        prices: new Map((prices?.data ?? []).map((p) => [p.plan_id, p.total_price])),
      };
    },
  });

  const refresh = () => qc.invalidateQueries();

  const openInvoice = async (appointmentId: string, date: string) => {
    setInvoiceLoading(true);
    try {
      const invoice = await findVisitInvoice(appointmentId);
      if (invoice) {
        const { blob, filename } = await makeSavedVisitInvoicePdf(invoice, hideDiscount);
        downloadBlob(blob, filename);
      } else if (canCreateInvoice) setInv({ patientId: id, date });
      else toast.error("No saved invoice for this visit");
    } catch (error) {
      toast.error((error as Error).message || "Could not load the invoice");
    } finally {
      setInvoiceLoading(false);
    }
  };

  const saveGender = useMutation({
    mutationFn: async (gender: string | null) => {
      const { error } = await supabase.from("patients").update({ gender }).eq("id", id).select("id").single();
      if (error) throw error;
    },
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });

  const voidPay = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("payments").update({ voided: true, void_reason: voidReason.trim() }).eq("id", voidId!).select("id").single();
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Payment voided"); setVoidId(null); setVoidReason(""); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const addPlan = useMutation({
    mutationFn: async () => {
      const { error } = await clinicDb.rpc("clinic_create_treatment_plan", {
        p_patient_id: id, p_service_id: np.service, p_total_sessions: Number(np.sessions),
        p_total_price: canPrice ? Number(np.price) || 0 : 0,
      });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Plan created"); setNp({ service: "", sessions: "", price: "" }); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const setPlanStatus = useMutation({
    mutationFn: async (v: { id: string; status: "completed" | "cancelled" }) => {
      const { error } = await supabase.from("treatment_plans").update({ status: v.status }).eq("id", v.id).select("id").single();
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Plan updated"); refresh(); },
    onError: (e: Error) => toast.error(e.message),
  });

  const removePatient = useMutation({
    mutationFn: () => deleteClinicRecord("patients", id),
    onSuccess: async () => {
      toast.success("Patient deleted");
      await refresh();
      await nav({ to: "/patients" });
    },
  });

  if (q.isLoading) return <Skeleton className="h-40" />;
  if (q.isError) return <p role="alert" className="text-sm text-destructive">Could not load the patient record.</p>;
  const p = q.data?.p;
  if (!p) return <p className="text-sm text-muted-foreground">Patient not found.</p>;
  const live = q.data!.v.filter((a) => a.status === "booked" || a.status === "completed" ||
    (String(a.status) === "on_hold" && "has_invoice" in a && a.has_invoice === true));
  const billed = live.reduce((t, a) => t + (a.total_amount ?? 0), 0);
  const paid = live.reduce((t, a) => t + (a.paid_total ?? 0), 0);
  const svcName = (sid: string | null) => services.find((s) => s.id === sid)?.name ?? "Service";
  const usedBy = (planId: string) => live.filter((a) => a.plan_id === planId).length;
  const apptOf = (aid: string) => q.data!.v.find((a) => a.id === aid);
  const planOk = !!np.service && Number(np.sessions) > 0;

  return (
    <div>
      <Link to="/patients" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Patients</Link>
      <h1 className="serif text-2xl md:text-3xl">{p.name}</h1>
      <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
        <span>{p.phone}{canViewVisits ? ` · ${live.length} visit${live.length === 1 ? "" : "s"}` : ""}</span>
        {canEdit && <EditPatientDetails key={p.id} patient={p} onSaved={refresh} />}
        {canDelete && <Button size="sm" variant="outline" className="text-destructive" onClick={() => { removePatient.reset(); setDeleting(true); }}>Delete patient</Button>}
        <label className="flex items-center gap-2">
          Gender
          <PatientGenderSelect
            className="h-8 px-2 text-foreground"
            value={(saveGender.isPending ? saveGender.variables : p.gender) ?? ""}
            disabled={!canEdit || saveGender.isPending}
            onChange={(e) => saveGender.mutate(e.target.value || null)}
          />
        </label>
      </div>
      {billing && <div className="mb-5 grid grid-cols-3 gap-3">
        {[["Billed", money(billed), ""], ["Paid", money(paid), "text-[#2f7d6b]"], ["Pending", money(billed - paid), billed - paid ? "text-[#b4443a]" : ""]].map(([l, v, c]) => (
          <div key={l} className="rounded-2xl border bg-card p-4"><div className="text-xs text-muted-foreground">{l}</div><div className={cn("serif mt-1 text-lg md:text-2xl", c)}>{v}</div></div>
        ))}
      </div>}

      {canViewVisits && <><h2 className="mb-2 text-lg font-semibold">Visits</h2>
      <div className="mb-6 overflow-hidden rounded-2xl border bg-card">
        {q.data!.v.map((a) => {
          const invoiced = "has_invoice" in a && a.has_invoice === true;
          const active = live.includes(a);
          return (
          <div key={a.id!} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3.5 last:border-b-0">
            <div className="w-28 text-sm font-semibold">{fmtDate(a.appt_date!, { day: "numeric", month: "short", year: "numeric" })}</div>
            <div className="min-w-0 flex-1 text-sm">{label(a.id, a.service_id) || (a.start_slot === null ? "Walk-in" : "Service")}{a.slots_count! > 1 ? ` · ${a.slots_count} slots` : ""}{a.plan_id ? " · plan" : ""}</div>
            <span className={cn("rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize", st[a.status!])}>{a.status!.replace("_", " ")}</span>
            {billing && <div className="w-28 text-right text-sm">{invoiced || (a.total_amount ?? 0) > 0 ? <><b>{money(a.paid_total ?? 0)}</b><div className="text-xs text-muted-foreground">of {money(a.total_amount!)}</div></> : <div className="text-xs text-muted-foreground">Price not set</div>}{(a.discount_amount ?? 0) > 0 && <div className="text-xs text-[#2f7d6b]">Discount {money(a.discount_amount!)}</div>}</div>}
            {canDownload && (invoiced || (canCreateInvoice && a.status === "completed")) && <Button size="sm" variant="outline" disabled={invoiceLoading} onClick={() => void openInvoice(a.id!, a.appt_date!)}>Invoice</Button>}
            {appointments && canPrice && active && !invoiced && a.total_amount === 0 ? (
              <Button size="sm" variant="outline" asChild><Link to="/appointments/$id" params={{ id: a.id! }}>Set price</Link></Button>
            ) : canReceive && active && (a.balance ?? 0) > 0 ? (
              <Button size="sm" variant="outline" onClick={() => setPay({ id: a.id!, balance: a.balance!, who: p.name })}>Receive {money(a.balance!)}</Button>
            ) : null}
          </div>
          );
        })}
        {!q.data!.v.length && <p className="p-8 text-center text-sm text-muted-foreground">No visits yet.</p>}
      </div></>}

      <h2 className="mb-2 text-lg font-semibold">Treatment plans</h2>
      <div className="mb-6 overflow-hidden rounded-2xl border bg-card">
        {q.data!.plans.map((pl) => {
          const used = usedBy(pl.id);
          const price = q.data!.prices.get(pl.id);
          return (
            <div key={pl.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3.5 text-sm">
              <div className="min-w-0 flex-1">
                <div className="font-semibold">{svcName(pl.service_id)}</div>
                <div className="text-xs text-muted-foreground">
                  {canViewVisits ? `${used} of ${pl.total_sessions} sessions booked` : `${pl.total_sessions} sessions`}
                  {price !== undefined && ` · ${money(price)} total`}
                </div>
              </div>
              <span className={cn("rounded-full px-2.5 py-0.5 text-[11px] font-semibold capitalize", st[pl.status] ?? st["cancelled"])}>{pl.status}</span>
              {canEdit && pl.status === "active" && (
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" onClick={() => setPlanStatus.mutate({ id: pl.id, status: "completed" })}>Complete</Button>
                  <Button size="sm" variant="outline" className="border-[#e9b8b0] text-[#b4443a]" onClick={() => setPlanStatus.mutate({ id: pl.id, status: "cancelled" })}>Cancel plan</Button>
                </div>
              )}
            </div>
          );
        })}
        {canCreate && <div className="bg-[#f7f9f8] px-4 py-3">
          <span className={lbl}>New plan</span>
          <div className="mb-3 flex flex-wrap gap-2">
            {services.map((s) => <button key={s.id} type="button" className={chip(np.service === s.id)} onClick={() => setNp({ ...np, service: s.id })}>{s.name}</button>)}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-28"><span className={lbl}>Sessions</span><Input inputMode="numeric" value={np.sessions} onChange={(e) => setNp({ ...np, sessions: e.target.value.replace(/\D/g, "") })} /></div>
            {canPrice && <div className="w-36"><span className={lbl}>Total price (Rs)</span><Input inputMode="numeric" value={np.price} onChange={(e) => setNp({ ...np, price: e.target.value.replace(/\D/g, "") })} /></div>}
            <Button disabled={!planOk || addPlan.isPending} onClick={() => addPlan.mutate()}>Create plan</Button>
          </div>
        </div>}
      </div>

      {hasPermission(access, "invoices.view") && <WalkinList id={id} />}
      {billing && <><h2 className="mb-2 text-lg font-semibold">Payments</h2>
      <div className="overflow-hidden rounded-2xl border bg-card">
        {!q.data!.pays.length ? <p className="p-8 text-center text-sm text-muted-foreground">No payments yet.</p> : q.data!.pays.map((x) => {
          const a = apptOf(x.appointment_id);
          return (
            <div key={x.id} className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3 text-sm last:border-b-0", x.voided && "opacity-60")}>
              <div className="w-28 font-medium">{fmtDate(x.paid_at.slice(0, 10), { day: "numeric", month: "short", year: "numeric" })}</div>
              <div className="min-w-0 flex-1 text-muted-foreground">
                {a ? a.start_slot === null && a.service_id === null ? "Walk-in" : svcName(a.service_id) : "Visit"} · <span className="capitalize">{x.method.replace("_", " ")}</span>
                {x.voided && <div className="text-xs text-[#b4443a]">Voided: {x.void_reason}</div>}
              </div>
              <div className={cn("w-24 text-right font-semibold", x.voided && "line-through")}>{money(x.amount)}</div>
              {canVoid && !x.voided && (
                <Button size="sm" variant="outline" className="border-[#e9b8b0] text-[#b4443a]" onClick={() => { setVoidReason(""); setVoidId(x.id); }}>Void</Button>
              )}
            </div>
          );
        })}
      </div></>}

      <ReceivePayment target={pay} onClose={() => setPay(null)} />
      <InvoiceDialog target={inv} onClose={() => setInv(null)} />
      <ConfirmActionDialog open={deleting} title="Delete this patient?" description="Only patients without linked clinic records can be deleted."
        action={{ label: "Delete patient", run: () => removePatient.mutate() }} pending={removePatient.isPending}
        error={removePatient.error?.message ?? null} onClose={() => setDeleting(false)} />

      <AlertDialog open={!!voidId} onOpenChange={(o) => !o && setVoidId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Void this payment?</AlertDialogTitle>
            <AlertDialogDescription>Use this for a refund or a wrong entry. The payment stays in history, but it no longer counts as collected, and on an active visit the amount becomes pending again.</AlertDialogDescription>
          </AlertDialogHeader>
          <Input placeholder="Reason (required)" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
          <AlertDialogFooter>
            <AlertDialogCancel>Keep payment</AlertDialogCancel>
            <AlertDialogAction disabled={!voidReason.trim() || voidPay.isPending} onClick={(e) => { e.preventDefault(); voidPay.mutate(); }}>Void payment</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function EditPatientDetails({
  patient,
  onSaved,
}: {
  patient: { id: string; name: string; phone: string };
  onSaved: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(patient.name);
  const [phone, setPhone] = useState(patient.phone);
  const normalizedPhone = normPhone(phone);
  const validPhone = /^03\d{9}$/.test(normalizedPhone);
  const dirty = name.trim() !== patient.name || normalizedPhone !== patient.phone;
  const canSave = Boolean(name.trim()) && validPhone && dirty;
  const save = useMutation({
    mutationFn: async (details: { name: string; phone: string }) => {
      const { error } = await supabase.from("patients").update(details).eq("id", patient.id).select("id").single();
      if (error?.code === "23505") {
        throw new Error("Ye phone number kisi aur patient ke naam par registered hai.");
      }
      if (error) throw error;
    },
    onSuccess: async () => {
      await onSaved();
      setOpen(false);
      toast.success("Patient details saved");
    },
  });

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (save.isPending) return;
      if (next) {
        setName(patient.name);
        setPhone(patient.phone);
        save.reset();
      }
      setOpen(next);
    }}>
      <DialogTrigger asChild><Button size="sm" variant="outline">Edit details</Button></DialogTrigger>
      <DialogContent aria-describedby={undefined} className="sm:max-w-md">
        <DialogHeader><DialogTitle>Edit patient details</DialogTitle></DialogHeader>
        <form className="space-y-4" onSubmit={(event) => {
          event.preventDefault();
          if (canSave && !save.isPending) save.mutate({ name: name.trim(), phone: normalizedPhone });
        }}>
          <label className="grid gap-1.5 text-sm font-medium">
            Name
            <Input required value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            Phone
            <Input required type="tel" value={phone} aria-invalid={!validPhone} onChange={(event) => setPhone(event.target.value)} />
            {!validPhone && <span className="text-xs text-muted-foreground">Valid Pakistani mobile number daalein.</span>}
          </label>
          {save.error && <p role="alert" className="text-sm text-destructive">{save.error.message}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" disabled={save.isPending} onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={!canSave || save.isPending}>{save.isPending ? "Saving…" : "Save details"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function WalkinList({ id }: { id: string }) {
  const w = useQuery({
    queryKey: ["walkin", id],
    queryFn: async () => ((await (supabase as any).from("walkin_invoices").select("id,inv_date,total,items").eq("patient_id", id).order("inv_date", { ascending: false })).data ?? []) as { id: string; inv_date: string; total: number; items: { name: string }[] }[],
  });
  if (!w.data?.length) return null;
  return (
    <>
      <h2 className="mb-2 text-lg font-semibold">Walk-in invoices</h2>
      <div className="mb-6 overflow-hidden rounded-2xl border bg-card">
        {w.data.map((x) => (
          <div key={x.id} className="flex items-center gap-3 border-b px-4 py-3 text-sm last:border-b-0">
            <div className="w-20 text-muted-foreground">{fmtDate(x.inv_date, { day: "numeric", month: "short" })}</div>
            <div className="min-w-0 flex-1 truncate">{x.items.map((i) => i.name).join(", ")}</div>
            <b>{money(x.total)}</b>
          </div>
        ))}
      </div>
    </>
  );
}
