import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { DayCalendar } from "@/components/day-calendar";
import { clinicDb } from "@/lib/clinic-db";
import { useClinicAccess } from "@/components/clinic-access";
import { canBookAppointment, canDownloadVisitInvoice, hasPermission } from "@/lib/permissions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useIsMobile } from "@/hooks/use-mobile";
import { cn } from "@/lib/utils";
import { BookForm } from "@/components/book-form";
import { InvoiceDialog, type InvoiceTarget } from "@/components/invoice-dialog";
import { STATUS, type Status, calcMaxDur, useDayAppts, useServices, useSlots, useSvcLabel, useCancelled } from "@/lib/shared";
import { addDays, fmtDate, fmtTime, money, todayPK } from "@/lib/format";

export const Route = createFileRoute("/_app/appointments/")({
  head: () => ({ meta: [{ title: "Appointments · Evergrace Clinic" }] }),
  component: Appointments,
});

function Appointments() {
  const access = useClinicAccess();
  const canBook = canBookAppointment(access);
  const canEdit = hasPermission(access, "appointments.edit");
  const canCancel = hasPermission(access, "appointments.delete");
  const canInvoice = canDownloadVisitInvoice(access);
  const canCreateInvoice = hasPermission(access, "invoices.create");
  const nav = useNavigate();
  const qc = useQueryClient();
  const isMobile = useIsMobile();
  const today = todayPK();
  const [date, setDate] = useState(today);
  const [sel, setSel] = useState<number | null>(null);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [inv, setInv] = useState<InvoiceTarget | null>(null);
  const [reason, setReason] = useState("");
  const slots = useSlots().data ?? [];
  const services = useServices().data ?? [];
  const past = date < today;

  const day = useDayAppts(date);
  const label = useSvcLabel();
  const canc = useCancelled(date).data ?? [];
  const rows = day.data ?? [];
  const startAt = (order: number) => rows.find((r) => r.start_slot === order);
  const occupied = (order: number) =>
    rows.some((r) => order >= r.start_slot! && order < r.start_slot! + r.slots_count!);

  const maxDur = (start: number) => calcMaxDur(slots, rows, start);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["appts"] });
    qc.invalidateQueries({ queryKey: ["week"] });
  };
  const setStatus = useMutation({
    mutationFn: async (v: { id: string; status: "completed" | "cancelled"; reason?: string }) => {
      const { error } = await clinicDb.rpc("clinic_set_appointment_status", {
        p_appointment_id: v.id, p_status: v.status, p_reason: v.reason?.trim() || null,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      refresh();
      toast.success("Updated");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const cancelAppt = rows.find((r) => r.id === cancelId);
  const selSlot = slots.find((s) => s.sort_order === sel);
  const form = canBook && selSlot ? (
    <BookForm
      key={`${date}-${sel}`}
      date={date}
      start={selSlot.sort_order}
      label={`${fmtTime(selSlot.start_time)} – ${fmtTime(selSlot.end_time)}`}
      maxDur={maxDur(selSlot.sort_order)}
      slots={slots}
      services={services}
      onDone={() => {
        setSel(null);
        refresh();
      }}
    />
  ) : null;

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="serif text-2xl md:text-3xl">Appointments</h1>
          {canBook && <p className="text-sm text-muted-foreground">Pick a free slot to book a visit.</p>}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" onClick={() => setDate(addDays(date, -1))}><ChevronLeft /></Button>
          <div className="rounded-md border bg-card px-3 py-2 text-sm font-semibold">
            {fmtDate(date, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
          </div>
          <Button variant="outline" size="icon" onClick={() => setDate(addDays(date, 1))}><ChevronRight /></Button>
          <Button onClick={() => { setDate(today); setSel(null); }}>Today</Button>
        </div>
      </div>

      <div className="mb-5 rounded-2xl border bg-card p-3">
        <DayCalendar value={date} onSelect={(d) => { setDate(d); setSel(null); }} />
      </div>

      <div className={cn("grid gap-5", canBook && "lg:grid-cols-[1fr_380px]")}>
        <div className="self-start overflow-hidden rounded-2xl border bg-card">
          {day.isError ? (
            <p role="alert" className="p-5 text-sm text-destructive">Could not load the schedule.</p>
          ) : day.isLoading || !slots.length ? (
            <div className="space-y-3 p-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-14" />)}</div>
          ) : (
            slots.map((s) => {
              const a = startAt(s.sort_order);
              const invoiced = a && "has_invoice" in a && a.has_invoice === true;
              const cs = canc.filter((x) => x.start_slot === s.sort_order);
              if (!a && occupied(s.sort_order)) return null;
              const end = a ? slots.find((x) => x.sort_order === a.start_slot! + a.slots_count! - 1) ?? s : s;
              const time = `${fmtTime(s.start_time)} – ${fmtTime(end.end_time)}`;
              return (
                <Fragment key={s.id}>
                <div className={cn("flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-3.5 last:border-b-0", sel === s.sort_order && "bg-[#f3f8f6]")}>
                  <div className="w-28 shrink-0">
                    <div className="text-sm font-semibold tabular-nums">{time}</div>
                    <span className={cn("mt-1 inline-block rounded-full px-2.5 py-0.5 text-[11px] font-semibold",
                      a ? STATUS[a.status as Status].cls : "border border-dashed text-muted-foreground")}>
                      {a ? STATUS[a.status as Status].label : "Free"}
                    </span>
                  </div>
                  {a ? (
                    <>
                      <div className="min-w-0 flex-1 cursor-pointer" role="button" onClick={() => nav({ to: "/appointments/$id", params: { id: a.id! } })}>
                        <div className="truncate font-semibold">{a.patient}</div>
                        <div className="truncate text-sm text-muted-foreground">
                          {label(a.id, a.service_id)}{a.slots_count! > 1 ? ` · ${a.slots_count} slots` : ""}
                        </div>
                      </div>
                      {a.total_amount !== null && <div className="text-right text-sm">
                        {invoiced || a.total_amount! > 0 ? (
                          <>
                            <div className="font-semibold">{money(a.total_amount!)}</div>
                            {(a.discount_amount ?? 0) > 0 && <div className="text-xs text-muted-foreground">Discount {money(a.discount_amount!)}</div>}
                            {a.balance ? <div className="whitespace-nowrap text-[#b4443a]">Pending {money(a.balance)}</div> : <div className="text-[#2f7d6b]">Paid in full</div>}
                          </>
                        ) : <div className="text-xs text-muted-foreground">Price not set</div>}
                      </div>}
                      {canInvoice && (invoiced || (canCreateInvoice && a.status === "completed")) && <Button size="sm" variant="outline" onClick={() => setInv({ patientId: a.patient_id!, date: a.appt_date!, appointmentId: a.id! })}>Invoice</Button>}
                      {a.status === "booked" && (canEdit || canCancel) && (
                        <div className="flex gap-2">
                          {canEdit && <Button size="sm" variant="outline" onClick={() => setStatus.mutate({ id: a.id!, status: "completed" })}>Mark completed</Button>}
                          {canCancel && <Button size="sm" variant="outline" className="border-[#e9b8b0] text-[#b4443a]" onClick={() => { setReason(""); setCancelId(a.id!); }}>Cancel</Button>}
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1 text-sm text-muted-foreground">
                        {sel === s.sort_order ? "Selected for booking" : "Open slot"}
                      </div>
                      {canBook && !past && <Button size="sm" onClick={() => setSel(s.sort_order)}>Book</Button>}
                    </>
                  )}
                </div>
                {cs.map((c) => {
                  const ce = slots.find((x) => x.sort_order === c.start_slot! + (c.slots_count ?? 1) - 1) ?? s;
                  return (
                    <div key={c.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b bg-[#fdf3f1] px-4 py-3.5 last:border-b-0">
                      <div className="w-28 shrink-0">
                        <div className="text-sm font-semibold tabular-nums">{fmtTime(s.start_time)} – {fmtTime(ce.end_time)}</div>
                        <span className={cn("mt-1 inline-block rounded-full px-2.5 py-0.5 text-[11px] font-semibold", STATUS.cancelled.cls)}>Cancelled</span>
                      </div>
                      <div className="min-w-0 flex-1 cursor-pointer" role="button" onClick={() => nav({ to: "/appointments/$id", params: { id: c.id! } })}>
                        <div className="truncate font-semibold text-[#b4443a]">{c.patient}</div>
                        <div className="truncate text-sm text-[#b4443a]/70">{label(c.id, c.service_id)}</div>
                      </div>
                      {(c.total_amount ?? 0) > 0 && (
                        <div className="text-right text-sm text-[#b4443a]">
                          <div className="font-semibold">{money(c.total_amount!)}</div>
                          {(c.discount_amount ?? 0) > 0 && <div className="text-xs opacity-70">Discount {money(c.discount_amount!)}</div>}
                        </div>
                      )}
                      <span className="rounded-md border border-[#e9b8b0] px-3 py-1.5 text-sm font-medium text-[#b4443a]">Cancelled</span>
                    </div>
                  );
                })}
                </Fragment>
              );
            })
          )}
        </div>
        {canBook && !isMobile && (
          <div className="self-start rounded-2xl border bg-card p-5">
            {form ?? <p className="py-10 text-center text-sm text-muted-foreground">{past ? "Past dates can only be viewed." : "Select a free slot to book."}</p>}
          </div>
        )}
      </div>

      <Sheet open={!!isMobile && !!form} onOpenChange={(o) => !o && setSel(null)}>
        <SheetContent side="bottom" className="max-h-[92vh] overflow-y-auto rounded-t-3xl px-5 pb-8">
          <SheetHeader className="sr-only"><SheetTitle>Book slot</SheetTitle></SheetHeader>
          {form}
        </SheetContent>
      </Sheet>

      <AlertDialog open={!!cancelId} onOpenChange={(o) => !o && setCancelId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this booking?</AlertDialogTitle>
            <AlertDialogDescription>
              The slot becomes free. The record stays in history.
              {(cancelAppt?.paid_total ?? 0) > 0 && ` ${money(cancelAppt!.paid_total!)} was already paid on this booking. If it is refunded, a user with permission to void payments can update the ledger.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Input placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
          <AlertDialogFooter>
            <AlertDialogCancel>Keep booking</AlertDialogCancel>
            <AlertDialogAction onClick={() => cancelId && setStatus.mutate({ id: cancelId, status: "cancelled", reason })}>Cancel booking</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <InvoiceDialog target={inv} onClose={() => setInv(null)} />
    </div>
  );
}
