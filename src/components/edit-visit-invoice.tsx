import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { blankInvoiceItem, InvoiceDescriptionField, InvoiceItemsFields, isWholeRupeeAmount, readInvoiceItems } from "@/components/invoice-fields";
import { PatientGenderSelect } from "@/components/patient-gender-select";
import { supabase } from "@/integrations/supabase/client";
import { money } from "@/lib/format";
import { updateVisitInvoice, type VisitInvoice, type VisitInvoicePatient } from "@/lib/visit-invoices";

export type EditInvoiceTarget = { invoice: VisitInvoice; patient: VisitInvoicePatient };

export function EditVisitInvoice({ target, onClose }: { target: EditInvoiceTarget | null; onClose: () => void }) {
  return (
    <Dialog open={!!target} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto" aria-describedby={undefined}>
        <DialogHeader><DialogTitle>Edit invoice</DialogTitle></DialogHeader>
        {target && <EditForm key={target.invoice.id} target={target} onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function EditForm({ target: { invoice, patient }, onClose }: { target: EditInvoiceTarget; onClose: () => void }) {
  const qc = useQueryClient();
  const initialTime = invoice.inv_time?.slice(0, 5) ?? "";
  const [name, setName] = useState(patient.name);
  const [gender, setGender] = useState(patient.gender ?? "");
  const [date, setDate] = useState(invoice.inv_date);
  const [time, setTime] = useState(initialTime);
  const [rows, setRows] = useState(() => invoice.items.length
    ? invoice.items.map((item) => ({ name: item.name, qty: String(item.qty), price: String(item.price) }))
    : [blankInvoiceItem()]);
  const [discountInput, setDiscount] = useState(invoice.discount ? String(invoice.discount) : "");
  const [description, setDescription] = useState(invoice.description ?? "");
  const [submitted, setSubmitted] = useState(false);
  const { items, subtotal, error: itemError } = readInvoiceItems(rows);
  const discount = Number(discountInput);
  const validDiscount = isWholeRupeeAmount(discount) && discount <= subtotal;
  const total = subtotal - discount;

  const { data: paid, isFetching: loadingPaid } = useQuery({
    queryKey: ["invoice-paid", invoice.appointment_id],
    refetchOnMount: "always",
    queryFn: async () => {
      const { data, error } = await supabase.from("appointment_balance").select("paid_total").eq("id", invoice.appointment_id).single();
      if (error) throw error;
      return data.paid_total ?? 0;
    },
  });
  const paymentError = paid !== undefined && !itemError && validDiscount && total < paid
    ? `Total cannot be less than the amount already paid (${money(paid)}).` : "";
  const error = !name.trim() ? "Enter a patient name." : !date ? "Enter an invoice date."
    : itemError || (validDiscount ? paymentError : "Enter a whole-rupee discount between zero and the subtotal.");

  const save = useMutation({
    mutationFn: () => updateVisitInvoice({
      id: invoice.id,
      inv_date: date,
      inv_time: time === initialTime ? invoice.inv_time : (time || null),
      items,
      discount,
      description,
    }, { name: name.trim(), gender }),
    onSuccess: async () => {
      await qc.invalidateQueries();
      toast.success("Invoice updated");
      onClose();
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitted(true);
    if (!error && !save.isPending && !loadingPaid) save.mutate();
  }

  const feedback = (submitted && error) || paymentError || save.error?.message;
  return (
    <form className="space-y-4" onSubmit={submit}>
      <fieldset className="space-y-4" disabled={save.isPending}>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <label className="space-y-1.5"><span>Patient name</span><Input value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="space-y-1.5"><span>Gender</span><PatientGenderSelect className="w-full" value={gender} onChange={(e) => setGender(e.target.value)} /></label>
          <label className="space-y-1.5"><span>Invoice date</span><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          <label className="space-y-1.5"><span>Invoice time (PKT)</span><Input type="time" value={time} onChange={(e) => setTime(e.target.value)} /></label>
        </div>
        <InvoiceItemsFields rows={rows} onChange={setRows} />
        <label className="block space-y-1.5 text-sm">
          <span>Discount (Rs)</span><Input inputMode="numeric" value={discountInput} onChange={(e) => setDiscount(e.target.value)} />
        </label>
        <InvoiceDescriptionField value={description} onChange={setDescription} />
      </fieldset>
      <dl className="space-y-1 border-t pt-3 text-sm">
        <div className="flex justify-between"><dt>Subtotal</dt><dd>{itemError ? "–" : money(subtotal)}</dd></div>
        <div className="flex justify-between font-semibold"><dt>Total</dt><dd>{itemError || !validDiscount ? "–" : money(total)}</dd></div>
        <div className="flex justify-between"><dt>Already paid</dt><dd>{paid === undefined ? "–" : money(paid)}</dd></div>
        <div className="flex justify-between"><dt>Pending</dt><dd>{paid === undefined || itemError || !validDiscount ? "–" : money(Math.max(total - paid, 0))}</dd></div>
      </dl>
      {feedback && <p role="alert" className="text-sm text-destructive">{feedback}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
        <Button type="submit" disabled={save.isPending || loadingPaid}>{save.isPending ? "Saving…" : "Save changes"}</Button>
      </div>
    </form>
  );
}
