import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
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
import { Switch } from "@/components/ui/switch";
import { fmtDate, todayPK } from "@/lib/format";
import {
  formatPayrollMoney,
  MAX_PAYROLL_AMOUNT,
  refreshPayroll,
  salaryRateForMonth,
  saveStaffProfile,
  staffGenderLabel,
  useStaff,
  useStaffSalaryRates,
  type StaffProfile,
  type StaffSalaryRate,
} from "@/lib/staff-payroll";

const field = "grid gap-1.5 text-sm font-medium";

export function StaffTeam() {
  const staff = useStaff();
  const salaryRates = useStaffSalaryRates();
  const month = `${todayPK().slice(0, 7)}-01`;

  if (staff.isError || salaryRates.isError)
    return (
      <p role="alert" className="mt-4 text-sm">
        Could not load staff details.
      </p>
    );
  if (!staff.data || salaryRates.data === undefined)
    return <p className="mt-4 text-sm">Loading staff…</p>;

  const rates = salaryRates.data ?? [];
  const canSave = salaryRates.data !== null;
  return (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap items-center justify-end gap-3">
        {!canSave && (
          <p className="flex-1 text-sm text-muted-foreground">
            Staff profile and salary editing require the payroll database update.
          </p>
        )}
        <StaffProfileDialog rates={rates} disabled={!canSave} />
      </div>
      <div className="divide-y overflow-hidden rounded-2xl border bg-card">
        {staff.data.length === 0 && (
          <p className="p-10 text-center text-sm text-muted-foreground">No staff yet.</p>
        )}
        {staff.data.map((member) => {
          const memberRates = rates.filter((rate) => rate.staff_id === member.id);
          const nextRate = memberRates.filter((rate) => rate.effective_month > month).at(-1);
          const details = [
            member.designation,
            member.gender ? staffGenderLabel(member.gender) : null,
            member.age == null ? null : `Age ${member.age}`,
            member.active ? null : "Inactive",
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <div key={member.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
              <div className="min-w-36 flex-1">
                <div className="font-semibold">{member.name}</div>
                {details && <p className="text-sm text-muted-foreground">{details}</p>}
              </div>
              <div className="text-sm tabular-nums">
                <div>
                  <span className="font-semibold">
                    {formatPayrollMoney(salaryRateForMonth(member, month, memberRates))}
                  </span>{" "}
                  / month
                </div>
                {nextRate && (
                  <div className="text-xs text-muted-foreground">
                    {formatPayrollMoney(nextRate.amount)} from{" "}
                    {fmtDate(nextRate.effective_month, { month: "short", year: "numeric" })}
                  </div>
                )}
              </div>
              <StaffProfileDialog staff={member} rates={memberRates} disabled={!canSave} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function StaffProfileDialog({
  staff,
  rates,
  disabled,
}: {
  staff?: StaffProfile;
  rates: StaffSalaryRate[];
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {staff ? (
          <Button size="sm" variant="outline" aria-label={`Edit ${staff.name}`} disabled={disabled}>
            Edit
          </Button>
        ) : (
          <Button size="sm" disabled={disabled}>
            <Plus aria-hidden /> Add staff member
          </Button>
        )}
      </DialogTrigger>
      {open && (
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto"
          {...(!staff && { "aria-describedby": undefined })}
        >
          <DialogHeader>
            <DialogTitle>{staff ? `Edit ${staff.name}` : "Add staff member"}</DialogTitle>
            {staff && (
              <DialogDescription>
                A salary change starts in the selected month. Paid months keep their saved amounts.
              </DialogDescription>
            )}
          </DialogHeader>
          <StaffProfileForm staff={staff} rates={rates} close={() => setOpen(false)} />
        </DialogContent>
      )}
    </Dialog>
  );
}

function StaffProfileForm({
  staff,
  rates,
  close,
}: {
  staff: StaffProfile | undefined;
  rates: StaffSalaryRate[];
  close: () => void;
}) {
  const client = useQueryClient();
  const [id] = useState(() => staff?.id ?? crypto.randomUUID());
  const [form, setForm] = useState({
    name: staff?.name ?? "",
    gender: staff?.gender ?? "",
    age: String(staff?.age ?? ""),
    designation: staff?.designation ?? "",
    active: staff?.active ?? true,
  });
  const [month, setMonth] = useState(() => todayPK().slice(0, 7));
  const [salaryInput, setSalaryInput] = useState<string | null>(null);
  const effectiveMonth = `${month}-01`;
  const existingRate = staff ? salaryRateForMonth(staff, effectiveMonth, rates) : null;
  const salary = salaryInput ?? String(existingRate ?? "");
  const save = useMutation({
    mutationFn: saveStaffProfile,
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["staff"] }),
        client.invalidateQueries({ queryKey: ["staff-salary-rates"] }),
        refreshPayroll(client),
      ]);
      toast.success("Staff member saved");
      close();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amount = Number(salary);
    if (!form.name.trim() || save.isPending) return;
    save.mutate({
      id,
      isNew: !staff,
      name: form.name.trim(),
      gender: form.gender || null,
      age: form.age === "" ? null : Number(form.age),
      designation: form.designation.trim() || null,
      active: form.active,
      salary: amount === existingRate ? null : amount,
      effectiveMonth: staff ? effectiveMonth : null,
    });
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={`${field} sm:col-span-2`}>
          Name
          <Input
            required
            value={form.name}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </label>
        <label className={field}>
          Gender
          <select
            className="h-9 rounded-md border border-input bg-background px-3 text-base shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:text-sm"
            value={form.gender}
            onChange={(event) => setForm({ ...form, gender: event.target.value })}
          >
            <option value="">Not specified</option>
            <option value="female">Female</option>
            <option value="male">Male</option>
            <option value="other">Other</option>
          </select>
        </label>
        <label className={field}>
          Age
          <Input
            type="number"
            inputMode="numeric"
            min={0}
            value={form.age}
            onChange={(event) => setForm({ ...form, age: event.target.value })}
          />
        </label>
        <label className={`${field} sm:col-span-2`}>
          Designation
          <Input
            value={form.designation}
            onChange={(event) => setForm({ ...form, designation: event.target.value })}
          />
        </label>
        <label className={field}>
          Monthly salary (PKR)
          <Input
            required
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_PAYROLL_AMOUNT}
            value={salary}
            onChange={(event) => setSalaryInput(event.target.value)}
          />
        </label>
        {staff && (
          <label className={field}>
            Effective month
            <Input
              required
              type="month"
              value={month}
              onChange={(event) => setMonth(event.target.value)}
            />
          </label>
        )}
      </div>
      {staff && (
        <label className="flex w-fit items-center gap-2 text-sm font-medium">
          <Switch
            checked={form.active}
            onCheckedChange={(active) => setForm({ ...form, active })}
          />
          Active staff member
        </label>
      )}
      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>
          Cancel
        </Button>
        <Button disabled={!form.name.trim() || save.isPending}>
          {save.isPending ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}
