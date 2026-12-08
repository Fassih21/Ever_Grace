import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { FileText, Plus, Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EditVisitInvoice, type EditInvoiceTarget } from "@/components/edit-visit-invoice";
import { MakeInvoice, type InvTarget } from "@/components/make-invoice";
import { useClinicAccess } from "@/components/clinic-access";
import { canDownloadVisitInvoice, hasPermission } from "@/lib/permissions";
import { toast } from "sonner";
import { fetchByIds, useDayAppts } from "@/lib/shared";
import { buildInvoicePdf, downloadBlob } from "@/lib/invoice";
import { fetchVisitInvoices, invoiceItemLine, invoicePayment, makeSavedVisitInvoicePdf, visitInvoicePatient, VISIT_INVOICES_PAGE_SIZE, type InvoiceItem, type VisitInvoice } from "@/lib/visit-invoices";
import { DEFAULTS, useAppSettings } from "@/lib/settings";
import { fmtDate, initials, money, todayPK } from "@/lib/format";

export const Route = createFileRoute("/_app/invoices")({
  head: () => ({ meta: [{ title: "Invoices · Evergrace Clinic" }] }),
  component: Invoices,
});

function Invoices() {
  const access = useClinicAccess();
  const canCreate = hasPermission(access, "invoices.create");
  const canReadPatients = hasPermission(access, "patients.view");
  const canEdit = hasPermission(access, "invoices.edit") && hasPermission(access, "billing.view");
  const canDownload = canDownloadVisitInvoice(access);
  const canSearch = canCreate && canReadPatients;
  const [inv, setInv] = useState<InvTarget | null>(null);
  const [editing, setEditing] = useState<EditInvoiceTarget | null>(null);
  const [find, setFind] = useState("");
  const term = find.trim().replace(/[%,()]/g, "");
  const today = useDayAppts(todayPK(), canSearch).data ?? [];
  const hide = (useAppSettings().data ?? DEFAULTS).invoice_hide_discount;
  type W = { id: string; inv_date: string; total: number; discount: number; paid: number; method: string; items: InvoiceItem[]; name: string; phone: string; gender: string | null };
  const walk = useQuery({
    queryKey: ["walkin-all"],
    queryFn: async (): Promise<W[]> => {
      const { data } = await (supabase as any).from("walkin_invoices").select("id,patient_id,inv_date,total,discount,paid,method,items").order("created_at", { ascending: false }).limit(40);
      const rows = (data ?? []) as (Omit<W, "name" | "phone" | "gender"> & { patient_id: string })[];
      const pts = canReadPatients ? await fetchByIds([...new Set(rows.map((r) => r.patient_id))], (c) => supabase.from("patients").select("id,name,phone,gender").in("id", c)) : [];
      return rows.map((r) => {
        const p = pts.find((p) => p.id === r.patient_id);
        return { ...r, name: p?.name ?? "—", phone: p?.phone ?? "", gender: p?.gender ?? null };
      });
    },
  });
  async function reprint(w: W) {
    try {
      const d = fmtDate(w.inv_date, { day: "numeric", month: "long", year: "numeric" });
      const blob = await buildInvoicePdf({
        number: `EVG-${w.inv_date.replaceAll("-", "")}-${w.id.slice(0, 4).toUpperCase()}`, date: d, patient: { name: w.name, phone: w.phone, gender: w.gender }, extraDiscount: w.discount, hideDiscount: hide,
        lines: w.items.map(invoiceItemLine),
        payments: w.paid > 0 ? [invoicePayment(w.inv_date, w.method, w.paid)] : [],
      });
      downloadBlob(blob, `Invoice-${w.name.replace(/\s+/g, "-")}.pdf`);
    } catch (e) { toast.error((e as Error).message); }
  }
  const found = useQuery({
    queryKey: ["inv-find", term],
    enabled: canSearch && term.length >= 2,
    queryFn: async () => (await supabase.from("patients").select("id,name,phone,gender").or(`name.ilike.%${term}%,phone.ilike.%${term}%`).limit(8)).data ?? [],
  });
  const list = term.length >= 2 ? found.data ?? [] : [];
  const todays = [...new Map(today.map((r) => [r.phone, { id: r.id!, name: r.patient!, phone: r.phone! }])).values()];
  const saved = useInfiniteQuery({
    queryKey: ["visit-invoices"],
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const rows = await fetchVisitInvoices(pageParam);
      const patients = canReadPatients ? await fetchByIds([...new Set(rows.map((r) => r.patient_id))], (ids) =>
        supabase.from("patients").select("id,name,phone,gender").in("id", ids),
      ) : [];
      return rows.map((invoice) => ({
        invoice,
        patient: visitInvoicePatient(invoice, patients.find((p) => p.id === invoice.patient_id) ?? { name: "", phone: "" }),
      }));
    },
    getNextPageParam: (last, pages) => last.length === VISIT_INVOICES_PAGE_SIZE ? pages.length * VISIT_INVOICES_PAGE_SIZE : undefined,
  });
  const savedRows = saved.data?.pages.flat() ?? [];
  async function again(r: VisitInvoice) {
    try {
      const { blob, filename } = await makeSavedVisitInvoicePdf(r, hide);
      downloadBlob(blob, filename);
    } catch (e) { toast.error((e as Error).message); }
  }
  const row = ({ id, ...p }: InvTarget & { id: string }) => (
    <div key={id} className="flex items-center gap-3 border-b px-4 py-3 last:border-b-0">
      <div className="grid size-9 shrink-0 place-items-center rounded-full bg-[#e3f1ed] text-xs font-semibold text-[#2f7d6b]">{initials(p.name)}</div>
      <div className="min-w-0 flex-1 text-sm"><div className="truncate font-semibold">{p.name}</div><div className="text-xs text-muted-foreground">{p.phone}</div></div>
      <Button size="sm" variant="outline" onClick={() => setInv(p)}><FileText /> Invoice</Button>
    </div>
  );
  return (
    <div className="max-w-2xl">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div><h1 className="serif text-2xl md:text-3xl">Invoices</h1>{canSearch && <p className="text-sm text-muted-foreground">Select a patient to make an invoice.</p>}</div>
        {canCreate && <Button onClick={() => setInv({ name: "", phone: "" })}><Plus /> New invoice</Button>}
      </div>
      {canSearch && <div className="relative mb-4">
        <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input className="pl-9" placeholder="Search name or phone" value={find} onChange={(e) => setFind(e.target.value)} />
      </div>}
      {canSearch && (term.length >= 2 ? (
        <div className="overflow-hidden rounded-2xl border bg-card">{list.length ? list.map(row) : <p className="p-6 text-center text-sm text-muted-foreground">No patient found.</p>}</div>
      ) : hasPermission(access, "appointments.view") && (
        <>
          <div className="mb-2 text-xs font-semibold uppercase text-muted-foreground">Today</div>
          <div className="overflow-hidden rounded-2xl border bg-card">{todays.length ? todays.map(row) : <p className="p-6 text-center text-sm text-muted-foreground">No appointments today.</p>}</div>
        </>
      ))}
      {term.length < 2 && !!walk.data?.length && (
        <>
          <div className="mb-2 mt-6 text-xs font-semibold uppercase text-muted-foreground">Walk-in invoices</div>
          <div className="overflow-hidden rounded-2xl border bg-card">
            {walk.data.map((w) => (
              <div key={w.id} className="flex items-center gap-3 border-b px-4 py-3 text-sm last:border-b-0">
                <div className="min-w-0 flex-1"><div className="truncate font-semibold">{w.name}</div><div className="text-xs text-muted-foreground">{fmtDate(w.inv_date, { day: "numeric", month: "short" })} · {w.items.map((i) => i.name).join(", ")}</div></div>
                <b>{money(w.total)}</b>
                {canDownload && <Button size="sm" variant="outline" onClick={() => reprint(w)}>Download</Button>}
              </div>
            ))}
          </div>
        </>
      )}
      {!!savedRows.length && term.length < 2 && (
        <>
          <div className="mb-2 mt-6 text-xs font-semibold uppercase text-muted-foreground">Saved visit invoices</div>
          <div className="overflow-hidden rounded-2xl border bg-card">
            {savedRows.map(({ invoice: r, patient }) => (
              <div key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 text-sm last:border-b-0">
                <div className="w-16 text-muted-foreground">{fmtDate(r.inv_date, { day: "numeric", month: "short" })}</div>
                <div className="min-w-20 flex-1"><div className="truncate font-semibold">{patient.name || "—"}</div><div className="truncate text-xs text-muted-foreground">{r.items.map((i) => i.name).join(", ")}</div></div>
                <b>{money(r.total)}</b>
                <div className="ml-auto flex gap-2">
                  {canEdit && <Button size="sm" variant="outline" onClick={() => setEditing({ invoice: r, patient })}>Edit</Button>}
                  {canDownload && <Button size="sm" variant="outline" onClick={() => again(r)}>Download</Button>}
                </div>
              </div>
            ))}
          </div>
          {saved.hasNextPage && <Button className="mt-2" size="sm" variant="outline" disabled={saved.isFetching} onClick={() => void saved.fetchNextPage()}>Load older invoices</Button>}
        </>
      )}
      <MakeInvoice target={inv} onClose={() => setInv(null)} />
      <EditVisitInvoice target={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
