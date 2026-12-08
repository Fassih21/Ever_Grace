import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, Printer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { fmtDate, monthRange, todayPK } from "@/lib/format";
import { downloadSalarySlip, printSalarySlip, type SalarySlip } from "@/lib/salary-slip";
import {
  createSalaryEntry,
  formatPayrollMoney,
  markSalaryPaid,
  MAX_PAYROLL_AMOUNT,
  recordStaffAdvance,
  refreshPayroll,
  salaryAmounts,
  salaryRateForMonth,
  usePayrollMonth,
  useStaff,
  useStaffSalaryRates,
  type SalaryEntry,
  type StaffAdvance,
  type StaffProfile,
} from "@/lib/staff-payroll";

const labelStyle = "text-xs text-muted-foreground";
const dateFormat = { day: "numeric", month: "short", year: "numeric" } as const;

export function StaffSalary({ canCreate, canEdit, showAttendance }: {
  canCreate: boolean;
  canEdit: boolean;
  showAttendance: boolean;
}) {
  const [month, setMonth] = useState(() => todayPK().slice(0, 7));
  const staff = useStaff(true);
  const rates = useStaffSalaryRates();
  const payroll = usePayrollMonth(month, showAttendance);
  const { start, end } = monthRange(month);
  const data = payroll.data;
  const monthlyRates = rates.data;
  const upgraded = monthlyRates != null && data?.advances != null;
  return (
    <div className="mt-4 space-y-3">
      <label className="grid w-44 gap-1.5 text-sm font-medium">
        Salary month
        <Input
          type="month"
          className="bg-card"
          value={month}
          onChange={(event) => event.target.value && setMonth(event.target.value)}
        />
      </label>
      {staff.isError || rates.isError || payroll.isError ? (
        <p role="alert" className="text-sm">
          Could not load staff payroll for this month.
        </p>
      ) : !staff.data || !data || monthlyRates === undefined ? (
        <p className="text-sm text-muted-foreground">Loading payroll…</p>
      ) : (
        <div className="divide-y overflow-hidden rounded-2xl border bg-card">
          {staff.data.length === 0 && (
            <p className="p-10 text-center text-sm text-muted-foreground">No staff yet.</p>
          )}
          {staff.data.map((member) => {
            const entry = data.salaries.find((row) => row.staff_id === member.id);
            const advances =
              data.advances?.filter((advance) => advance.staff_id === member.id) ?? [];
            const base = entry?.base ?? salaryRateForMonth(member, start, monthlyRates ?? []);
            const lost = data.attendance?.reduce((days, record) => {
              if (record.staff_id !== member.id) return days;
              if (record.status === "absent") return days + 1;
              return record.status === "half_day" ? days + 0.5 : days;
            }, 0) ?? null;
            return (
              <SalaryRow
                key={`${member.id}-${month}`}
                staff={member}
                entry={entry}
                start={start}
                end={end}
                base={base}
                lost={lost}
                advances={advances}
                upgraded={upgraded}
                canCreate={canCreate}
                canEdit={canEdit}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

function SalaryRow({
  staff,
  entry,
  start,
  end,
  base,
  lost,
  advances,
  upgraded,
  canCreate,
  canEdit,
}: {
  staff: StaffProfile;
  entry: SalaryEntry | undefined;
  start: string;
  end: string;
  base: number;
  lost: number | null;
  advances: StaffAdvance[];
  upgraded: boolean;
  canCreate: boolean;
  canEdit: boolean;
}) {
  const client = useQueryClient();
  const [deductionInput, setDeductionInput] = useState<string | null>(null);
  const [advanceInput, setAdvanceInput] = useState("0");
  const [exporting, setExporting] = useState<"print" | "download" | null>(null);
  const deducted = deductionInput ?? String(Math.round((base / 30) * (lost ?? 0)));
  const recordedAdvance = advances.reduce((total, advance) => total + advance.amount, 0);
  const paid = entry?.status === "paid";
  const canCreateEntry = canCreate && (staff.active || advances.length > 0);
  const canRecord = canCreate && !paid && (canCreateEntry || !!entry);
  const amounts = salaryAmounts(
    entry,
    base,
    Number(deducted),
    upgraded ? recordedAdvance : Number(advanceInput),
  );
  const invalidDraft =
    !entry &&
    [amounts.deductions, amounts.advance].some(
      (value) => !Number.isInteger(value) || value < 0 || value > MAX_PAYROLL_AMOUNT,
    );

  const create = useMutation({
    mutationFn: () => createSalaryEntry(staff.id, start, amounts, upgraded),
    onSuccess: async () => {
      await refreshPayroll(client);
      toast.success("Salary entry created");
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const markPaid = useMutation({
    mutationFn: (pending: SalaryEntry) => markSalaryPaid(pending, upgraded),
    onSuccess: async () => {
      await refreshPayroll(client);
      toast.success("Marked paid");
    },
    onError: (error: Error) => toast.error(error.message),
  });

  async function exportSlip(action: "print" | "download") {
    setExporting(action);
    const slip: SalarySlip = {
      ...amounts,
      staff,
      month: start,
      status: entry?.status ?? "draft",
      paidOn: entry?.paid_on ?? null,
    };
    try {
      if (action === "print") await printSalarySlip(slip);
      else await downloadSalarySlip(slip);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create the salary slip");
    } finally {
      setExporting(null);
    }
  }

  const saving = create.isPending || markPaid.isPending;
  const exportDisabled = invalidDraft || saving || exporting !== null;
  return (
    <section aria-label={staff.name} className="space-y-3 px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{staff.name}</h2>
          <p className={labelStyle}>
            {[
              staff.designation,
              staff.active ? null : "Inactive",
              lost === null ? null : `${lost} day${lost === 1 ? "" : "s"} lost`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {paid ? (
          <span className="rounded-full bg-[#e3f1ed] px-2.5 py-1 text-xs font-semibold text-[#2f7d6b]">
            Paid{entry.paid_on ? ` ${fmtDate(entry.paid_on, dateFormat)}` : ""}
          </span>
        ) : entry ? (
          <span className="rounded-full bg-[#fdf3dc] px-2.5 py-1 text-xs font-semibold text-[#8c560a]">
            Pending
          </span>
        ) : (
          <span className="rounded-full bg-muted px-2.5 py-1 text-xs font-semibold text-muted-foreground">
            Draft
          </span>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3 rounded-xl bg-muted/40 p-3 tabular-nums sm:grid-cols-4">
        <div>
          <div className={labelStyle}>Total salary</div>
          <div className="mt-1 font-semibold">{formatPayrollMoney(amounts.base)}</div>
        </div>
        <div>
          {entry || !canCreateEntry ? (
            <>
              <div className={labelStyle}>Deductions</div>
              <div className="mt-1 font-semibold">{formatPayrollMoney(amounts.deductions)}</div>
            </>
          ) : (
            <label className={labelStyle}>
              Deductions (PKR)
              <Input
                className="mt-1 bg-background text-foreground"
                type="number"
                inputMode="numeric"
                min={0}
                max={MAX_PAYROLL_AMOUNT}
                value={deducted}
                onChange={(event) => setDeductionInput(event.target.value)}
              />
            </label>
          )}
        </div>
        <div>
          {upgraded || entry || !canCreateEntry ? (
            <>
              <div className={labelStyle}>Advance deducted</div>
              <div className="mt-1 font-semibold">{formatPayrollMoney(amounts.advance)}</div>
            </>
          ) : (
            <label className={labelStyle}>
              Advance deducted (PKR)
              <Input
                className="mt-1 bg-background text-foreground"
                type="number"
                inputMode="numeric"
                min={0}
                max={MAX_PAYROLL_AMOUNT}
                value={advanceInput}
                onChange={(event) => setAdvanceInput(event.target.value)}
              />
            </label>
          )}
        </div>
        <div>
          <div className={labelStyle}>Net payable</div>
          <div className="mt-1 font-semibold text-primary">
            {invalidDraft ? "—" : formatPayrollMoney(amounts.net)}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={exportDisabled}
          onClick={() => void exportSlip("download")}
        >
          <Download aria-hidden /> {exporting === "download" ? "Preparing PDF…" : "Download PDF"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={exportDisabled}
          onClick={() => void exportSlip("print")}
        >
          <Printer aria-hidden /> {exporting === "print" ? "Preparing print…" : "Print"}
        </Button>
        {upgraded && (canRecord || advances.length > 0 || amounts.advance > 0) && (
          <AdvanceDialog
            staff={staff}
            start={start}
            end={end}
            advances={advances}
            legacyAmount={Math.max(amounts.advance - recordedAdvance, 0)}
            canRecord={canRecord}
            disabled={saving}
          />
        )}
        {!entry && canCreateEntry && (
          <Button
            type="button"
            size="sm"
            className="sm:ml-auto"
            disabled={invalidDraft || saving}
            onClick={() => create.mutate()}
          >
            Create entry
          </Button>
        )}
        {entry?.status === "pending" && canEdit && (
          <Button
            type="button"
            size="sm"
            className="sm:ml-auto"
            disabled={saving}
            onClick={() => markPaid.mutate(entry)}
          >
            Mark paid
          </Button>
        )}
      </div>
    </section>
  );
}

function AdvanceDialog({
  staff,
  start,
  end,
  advances,
  legacyAmount,
  canRecord,
  disabled,
}: {
  staff: StaffProfile;
  start: string;
  end: string;
  advances: StaffAdvance[];
  legacyAmount: number;
  canRecord: boolean;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline" disabled={disabled}>
          {canRecord ? "Record advance" : "View advances"}
        </Button>
      </DialogTrigger>
      {open && (
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{canRecord ? "Record salary advance" : "Salary advances"}</DialogTitle>
            <DialogDescription>
              {staff.name} · {fmtDate(start, { month: "long", year: "numeric" })}
            </DialogDescription>
          </DialogHeader>
          {(advances.length > 0 || legacyAmount > 0) && (
            <ul className="divide-y rounded-lg border text-sm">
              {legacyAmount > 0 && (
                <li className="flex justify-between gap-3 px-3 py-2">
                  <span>Advance saved on salary entry</span>
                  <strong>{formatPayrollMoney(legacyAmount)}</strong>
                </li>
              )}
              {advances.map((advance) => (
                <li key={advance.id} className="flex items-start justify-between gap-3 px-3 py-2">
                  <div>
                    {fmtDate(advance.advance_date, dateFormat)}
                    {advance.note && (
                      <p className="break-words text-muted-foreground">{advance.note}</p>
                    )}
                  </div>
                  <strong className="whitespace-nowrap">
                    {formatPayrollMoney(advance.amount)}
                  </strong>
                </li>
              ))}
            </ul>
          )}
          {canRecord && (
            <AdvanceForm staffId={staff.id} start={start} end={end} close={() => setOpen(false)} />
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}

function AdvanceForm({
  staffId,
  start,
  end,
  close,
}: {
  staffId: string;
  start: string;
  end: string;
  close: () => void;
}) {
  const client = useQueryClient();
  const [id] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(() => {
    const today = todayPK();
    return today >= start && today <= end ? today : "";
  });
  const [note, setNote] = useState("");
  const save = useMutation({
    mutationFn: recordStaffAdvance,
    onSuccess: async () => {
      await refreshPayroll(client);
      toast.success("Advance recorded");
      close();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    save.mutate({
      id,
      staff_id: staffId,
      amount: Number(amount),
      advance_date: date,
      note: note.trim() || null,
    });
  }
  return (
    <form className="space-y-4" onSubmit={submit}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5 text-sm font-medium">
          Amount (PKR)
          <Input
            required
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_PAYROLL_AMOUNT}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
          />
        </label>
        <label className="grid gap-1.5 text-sm font-medium">
          Advance date
          <Input
            required
            type="date"
            min={start}
            max={end}
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
        </label>
      </div>
      <label className="grid gap-1.5 text-sm font-medium">
        Note (optional)
        <Textarea value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>
          Cancel
        </Button>
        <Button disabled={save.isPending}>{save.isPending ? "Saving…" : "Save advance"}</Button>
      </DialogFooter>
    </form>
  );
}
