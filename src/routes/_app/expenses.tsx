import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Calendar } from "@/components/ui/calendar";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { usePermission } from "@/components/clinic-access";
import { cn } from "@/lib/utils";
import { deactivateExpense, deleteClinicRecord, LinkedHistoryError } from "@/lib/clinic-records";
import { METHODS, chip, type Method } from "@/lib/shared";
import { fmtDate, monthRange, money, todayPK } from "@/lib/format";

export const Route = createFileRoute("/_app/expenses")({
  head: () => ({ meta: [{ title: "Expenses · Evergrace Clinic" }] }),
  component: Expenses,
});

const CATS = ["Rent", "Utilities", "Stock / Products", "Staff", "Maintenance", "Misc"];
const lbl = "mb-1.5 mt-4 block text-sm text-muted-foreground";
type Expense = Tables<"expenses"> & { deactivated_at?: string | null };
type ExpenseAction = { expense: Expense; action: "delete" | "deactivate" };

function refreshExpenses(client: QueryClient) {
  return Promise.all([
    client.invalidateQueries({ queryKey: ["expenses"] }),
    client.invalidateQueries({ queryKey: ["dash"] }),
  ]);
}

function Expenses() {
  const qc = useQueryClient();
  const canView = usePermission("expenses.view");
  const canCreate = usePermission("expenses.create");
  const canEdit = usePermission("expenses.edit");
  const canDelete = usePermission("expenses.delete");
  const [month, setMonth] = useState(todayPK().slice(0, 7));
  const [day, setDay] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ExpenseAction | null>(null);
  const monthDate = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1);

  const pickMonth = (ym: string) => {
    if (!ym) return;
    setMonth(ym);
    setDay(null);
  };

  const list = useQuery({
    queryKey: ["expenses", month],
    enabled: canView,
    queryFn: async () => {
      const r = monthRange(month);
      const { data, error } = await supabase
        .from("expenses")
        .select("*")
        .gte("spent_on", r.start)
        .lte("spent_on", r.end)
        .order("spent_on", { ascending: false });
      if (error) throw error;
      return data as Expense[];
    },
  });
  const changeExpense = useMutation({
    mutationFn: ({ expense, action }: ExpenseAction) => action === "delete"
      ? deleteClinicRecord("expenses", expense.id)
      : deactivateExpense(expense.id),
    onSuccess: async (_, { action }) => {
      await refreshExpenses(qc);
      setConfirm(null);
      toast.success(action === "delete" ? "Expense deleted" : "Expense deactivated");
    },
  });
  const chooseAction = (next: ExpenseAction) => {
    changeExpense.reset();
    setConfirm(next);
  };
  const expense = confirm?.expense;
  const deactivating = confirm?.action === "deactivate";
  const blocked = confirm?.action === "delete" && changeExpense.error instanceof LinkedHistoryError;

  const all = list.data ?? [];
  const shown = day ? all.filter((e) => e.spent_on === day) : all;
  const total = shown.reduce((t, e) => t + e.amount, 0);
  const dots = new Set(all.map((e) => e.spent_on));
  const dayLbl = day ? fmtDate(day, { weekday: "short", day: "numeric", month: "short" }) : "";

  return (
    <div>
      <h1 className="serif text-2xl md:text-3xl">Expenses</h1>
      <div className={cn("mt-5 grid gap-5", canView && canCreate && "lg:grid-cols-[380px_1fr]")}>
        {canCreate && <div className="w-full max-w-xl self-start rounded-2xl border bg-card p-5">
          <h2 className="text-lg font-semibold">Add expense</h2>
          <ExpenseForm />
        </div>}
        {canView && (
          <div className="self-start overflow-hidden rounded-2xl border bg-card">
            <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
              <Input
                type="month"
                className="w-44"
                value={month}
                onChange={(e) => pickMonth(e.target.value)}
              />
              <div className="text-sm font-semibold">
                {day ? `${dayLbl} · ` : "Total "}
                {money(total)}
              </div>
            </div>
            <div className="border-b p-3">
              <Calendar
                mode="single"
                month={monthDate}
                selected={
                  day
                    ? new Date(
                        Number(day.slice(0, 4)),
                        Number(day.slice(5, 7)) - 1,
                        Number(day.slice(8, 10)),
                      )
                    : undefined
                }
                onMonthChange={(d) => pickMonth(format(d, "yyyy-MM"))}
                onSelect={(d) => setDay(d ? format(d, "yyyy-MM-dd") : null)}
                modifiers={{ hasExpense: (d) => dots.has(format(d, "yyyy-MM-dd")) }}
                modifiersClassNames={{
                  hasExpense:
                    "after:absolute after:bottom-1 after:left-1/2 after:size-1 after:-translate-x-1/2 after:rounded-full after:bg-[#2f7d6b]",
                }}
              />
            </div>
            {day && (
              <div className="flex items-center justify-between border-b bg-[#f3f8f6] px-4 py-2 text-sm">
                <span>
                  {shown.length} expense{shown.length === 1 ? "" : "s"} on <b>{dayLbl}</b>
                </span>
                <button
                  type="button"
                  className="font-semibold text-[#2f7d6b]"
                  onClick={() => setDay(null)}
                >
                  Show whole month
                </button>
              </div>
            )}
            {list.isLoading ? (
              <p className="p-10 text-center text-sm text-muted-foreground">Loading expenses…</p>
            ) : list.isError ? (
              <p role="alert" className="p-10 text-center text-sm text-destructive">
                {list.error.message}
              </p>
            ) : !shown.length ? (
              <p className="p-10 text-center text-sm text-muted-foreground">
                {day ? "No expenses on this day." : "No expenses this month."}
              </p>
            ) : (
              shown.map((e) => (
                <div
                  key={e.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 text-sm last:border-b-0"
                >
                  <div className="w-20 text-muted-foreground">
                    {fmtDate(e.spent_on, { day: "numeric", month: "short" })}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{e.category}</div>
                    {e.deactivated_at && <div className="text-xs text-muted-foreground">Inactive</div>}
                    {e.note && (
                      <div className="truncate text-xs text-muted-foreground">{e.note}</div>
                    )}
                  </div>
                  <div className="text-xs capitalize text-muted-foreground">
                    {e.method.replace("_", " ")}
                  </div>
                  <div className="w-24 text-right font-semibold">{money(e.amount)}</div>
                  {(canEdit || canDelete) && <div className="ml-auto flex flex-wrap gap-2">
                    {canEdit && <EditExpense expense={e} />}
                    {canEdit && !e.deactivated_at && <Button type="button" size="sm" variant="outline" aria-label={`Deactivate expense ${e.category}`} onClick={() => chooseAction({ expense: e, action: "deactivate" })}>Deactivate</Button>}
                    {canDelete && <Button type="button" size="sm" variant="outline" className="text-destructive" aria-label={`Delete expense ${e.category}`} onClick={() => chooseAction({ expense: e, action: "delete" })}>
                      Delete
                    </Button>}
                  </div>}
                </div>
              ))
            )}
          </div>
        )}
      </div>
      {(canEdit || canDelete) && (
        <ConfirmActionDialog
          open={confirm !== null}
          title={deactivating ? "Deactivate expense?" : "Delete expense permanently?"}
          description={expense && (
            <>
              {expense.category} · {money(expense.amount)} · {fmtDate(expense.spent_on, { day: "numeric", month: "short", year: "numeric" })}.{" "}
              {deactivating ? "Expense history aur reports mein rahega." : "Expense history aur totals se hat jayega."}
            </>
          )}
          action={confirm && (blocked
            ? confirm.expense.deactivated_at || !canEdit ? null : {
                label: "Deactivate…",
                run: () => chooseAction({ expense: confirm.expense, action: "deactivate" }),
              }
            : { label: deactivating ? "Deactivate expense" : "Delete expense", run: () => changeExpense.mutate(confirm) })}
          error={changeExpense.error?.message ?? null}
          pending={changeExpense.isPending}
          onClose={() => setConfirm(null)}
        />
      )}
    </div>
  );
}

function EditExpense({ expense }: { expense: Expense }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button type="button" size="sm" variant="outline" aria-label={`Edit expense ${expense.category}`}>Edit</Button></DialogTrigger>
      <DialogContent aria-describedby={undefined} className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader><DialogTitle>Edit expense</DialogTitle></DialogHeader>
        {open && <ExpenseForm expense={expense} onClose={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function ExpenseForm({ expense, onClose }: { expense?: Expense; onClose?: () => void }) {
  const client = useQueryClient();
  const [values, setValues] = useState(() => ({
    category: expense?.category ?? "",
    amount: String(expense?.amount ?? ""),
    method: expense?.method ?? ("cash" as Method),
    date: expense?.spent_on ?? todayPK(),
    note: expense?.note ?? "",
  }));
  const amount = Number(values.amount);
  const valid = Boolean(values.category.trim() && values.date) && Number.isInteger(amount) && amount > 0 && amount <= 2_147_483_647;
  const save = useMutation({
    mutationFn: async () => {
      const row = {
        category: values.category.trim(),
        amount,
        method: values.method,
        spent_on: values.date,
        note: values.note.trim() || null,
      };
      const { error } = expense
        ? await supabase.from("expenses").update(row).eq("id", expense.id).select("id").single()
        : await supabase.from("expenses").insert(row);
      if (error) throw error;
    },
    onSuccess: async () => {
      await refreshExpenses(client);
      toast.success(expense ? "Expense updated" : "Expense added");
      if (onClose) onClose();
      else setValues((current) => ({ ...current, category: "", amount: "", note: "" }));
    },
  });

  return (
    <form onSubmit={(event) => {
      event.preventDefault();
      if (valid && !save.isPending) save.mutate();
    }}>
      <span className={lbl}>Category</span>
      <div className="mb-2 flex flex-wrap gap-2">
        {CATS.map((category) => (
          <button key={category} type="button" className={chip(values.category === category)} aria-pressed={values.category === category}
            onClick={() => setValues({ ...values, category })}>{category}</button>
        ))}
      </div>
      <Input aria-label="Category" placeholder="or type a category" value={values.category}
        onChange={(event) => setValues({ ...values, category: event.target.value })} />
      <div className="grid grid-cols-2 gap-3">
        <label>
          <span className={lbl}>Amount (Rs)</span>
          <Input inputMode="numeric" value={values.amount}
            onChange={(event) => setValues({ ...values, amount: event.target.value.replace(/\D/g, "") })} />
        </label>
        <label>
          <span className={lbl}>Date</span>
          <Input type="date" max={values.date === expense?.spent_on ? undefined : todayPK()} value={values.date}
            onChange={(event) => setValues({ ...values, date: event.target.value })} />
        </label>
      </div>
      <span className={lbl}>Paid by</span>
      <div className="flex flex-wrap gap-2">
        {METHODS.map((method) => (
          <button key={method.v} type="button" className={chip(values.method === method.v)} aria-pressed={values.method === method.v}
            onClick={() => setValues({ ...values, method: method.v })}>{method.l}</button>
        ))}
      </div>
      <label>
        <span className={lbl}>Note (optional)</span>
        <Input value={values.note} onChange={(event) => setValues({ ...values, note: event.target.value })} />
      </label>
      {save.error && <p role="alert" className="mt-3 text-sm text-destructive">{save.error.message}</p>}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        {onClose && <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>}
        <Button type="submit" className={onClose ? undefined : "w-full"} disabled={!valid || save.isPending}>
          {save.isPending ? "Saving…" : expense ? "Save changes" : "Save expense"}
        </Button>
      </div>
    </form>
  );
}
