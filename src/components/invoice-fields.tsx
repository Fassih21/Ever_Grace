import { useId } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useServices } from "@/lib/shared";

export type InvoiceItemInput = { name: string; qty: string; price: string };
export const blankInvoiceItem = (): InvoiceItemInput => ({ name: "", qty: "1", price: "" });

export function isWholeRupeeAmount(amount: number) {
  return Number.isInteger(amount) && amount >= 0 && amount <= 2_147_483_647;
}

export function readInvoiceItems(rows: InvoiceItemInput[]) {
  const items = rows.filter((row) => row.name.trim() || row.price.trim() || (row.qty.trim() && row.qty.trim() !== "1"))
    .map((row) => ({ name: row.name.trim(), qty: Number(row.qty.trim() || "1"), price: Number(row.price) }));
  if (!items.length) return { items, subtotal: 0, error: "Add at least one procedure with a unit price." };
  if (items.some(({ name, qty, price }) => !name || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price <= 0)) {
    return { items, subtotal: 0, error: "Enter a procedure name, positive quantity and positive unit price for each item." };
  }
  const subtotal = items.reduce((sum, { qty, price }) => sum + qty * price, 0);
  return { items, subtotal, error: isWholeRupeeAmount(subtotal) ? "" : "Enter valid whole-rupee billing amounts." };
}

export function InvoiceItemsFields({ rows, onChange }: { rows: InvoiceItemInput[]; onChange: (rows: InvoiceItemInput[]) => void }) {
  const services = useServices().data ?? [];
  const serviceList = useId();
  const change = (index: number, key: keyof InvoiceItemInput, value: string) => {
    onChange(rows.map((row, i) => {
      if (i !== index) return row;
      const service = key === "name" && !row.price ? services.find((s) => s.name === value) : undefined;
      return { ...row, [key]: value, ...(service ? { price: String(service.default_price) } : {}) };
    }));
  };

  return (
    <div className="space-y-2">
      <datalist id={serviceList}>{services.map((service) => <option key={service.id} value={service.name} />)}</datalist>
      {rows.map((row, i) => (
        <div key={i} className="grid grid-cols-[minmax(0,1fr)_3rem_5.5rem_2rem] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_3.5rem_7rem_2.25rem]">
          <Input list={serviceList} aria-label={`Procedure ${i + 1}`} placeholder="Procedure" value={row.name} onChange={(e) => change(i, "name", e.target.value)} />
          <Input inputMode="decimal" aria-label={`Quantity ${i + 1}`} placeholder="Qty" value={row.qty} onChange={(e) => change(i, "qty", e.target.value)} />
          <Input inputMode="decimal" aria-label={`Unit price ${i + 1} (Rs)`} placeholder="Unit price" value={row.price} onChange={(e) => change(i, "price", e.target.value)} />
          <Button type="button" variant="ghost" size="icon" className="size-8 sm:size-9" aria-label={`Remove procedure ${i + 1}`} disabled={rows.length === 1} onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 /></Button>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" onClick={() => onChange([...rows, blankInvoiceItem()])}><Plus /> Add procedure</Button>
    </div>
  );
}

export function InvoiceDescriptionField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <label className="block space-y-1.5 text-sm">
      <span>Description / note</span>
      <Textarea rows={3} placeholder="Optional" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}
