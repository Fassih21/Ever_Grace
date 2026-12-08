import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { ConfirmActionDialog } from "@/components/confirm-action-dialog";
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
import { deleteClinicRecord, LinkedHistoryError } from "@/lib/clinic-records";
import { fmtDate, todayPK } from "@/lib/format";
import {
  deactivateStaff,
  formatPayrollMoney,
  MAX_PAYROLL_AMOUNT,
  refreshPayroll,
  salaryRateForMonth,
  saveStaffProfile,
  staffGenderLabel,
  useStaff,
  useStaffSalaryRates,
  type StaffFormValues,
  type StaffProfile,
  type StaffSalaryRate,
} from "@/lib/staff-payroll";

const field = "grid gap-1.5 text-sm font-medium";
type StaffAction = { member: StaffProfile; action: "delete" | "deactivate" };

export function StaffTeam() {
  const client = useQueryClient();
  const staff = useStaff();
  const salaryRates = useStaffSalaryRates();
  const month = `${todayPK().slice(0, 7)}-01`;
  const [confirm, setConfirm] = useState<StaffAction | null>(null);
  const changeStaff = useMutation({
    mutationFn: ({ member, action }: StaffAction) => action === "delete"
      ? deleteClinicRecord("staff", member.id)
      : deactivateStaff(member.id),
    onSuccess: async (_, { action }) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["staff"] }),
        client.invalidateQueries({ queryKey: ["staff-salary-rates"] }),
        refreshPayroll(client),
      ]);
      setConfirm(null);
      toast.success(action === "delete" ? "Staff member deleted" : "Staff member deactivated");
    },
  });
  const chooseAction = (next: StaffAction) => {
    changeStaff.reset();
    setConfirm(next);
  };
  const deactivating = confirm?.action === "deactivate";
  const blocked = confirm?.action === "delete" && changeStaff.error instanceof LinkedHistoryError;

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
              <div className="flex flex-wrap gap-2">
                <StaffProfileDialog staff={member} rates={memberRates} disabled={!canSave} />
                {member.active && <Button type="button" size="sm" variant="outline" aria-label={`Deactivate ${member.name}`} onClick={() => chooseAction({ member, action: "deactivate" })}>Deactivate</Button>}
                <Button type="button" size="sm" variant="outline" className="text-destructive" aria-label={`Delete ${member.name}`} onClick={() => chooseAction({ member, action: "delete" })}>Delete</Button>
              </div>
            </div>
          );
        })}
      </div>
      <ConfirmActionDialog
        open={confirm !== null}
        title={deactivating ? "Deactivate staff member?" : "Delete staff member permanently?"}
        description={confirm && (
          deactivating
            ? `${confirm.member.name} attendance roster se hat jayenge. Salary aur attendance history rahegi.`
            : `${confirm.member.name} ka record permanently delete ho jayega agar koi linked history nahi hai.`
        )}
        action={confirm && (blocked
          ? confirm.member.active ? {
              label: "Deactivate…",
              run: () => chooseAction({ member: confirm.member, action: "deactivate" }),
            } : null
          : { label: deactivating ? "Deactivate" : "Delete staff member", run: () => changeStaff.mutate(confirm) })}
        error={changeStaff.error?.message ?? null}
        pending={changeStaff.isPending}
        onClose={() => setConfirm(null)}
      />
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
  const [pendingDeactivation, setPendingDeactivation] = useState<StaffFormValues | null>(null);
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
    const changes: StaffFormValues = {
      id,
      isNew: !staff,
      name: form.name.trim(),
      gender: form.gender || null,
      age: form.age === "" ? null : Number(form.age),
      designation: form.designation.trim() || null,
      active: form.active,
      salary: amount === existingRate ? null : amount,
      effectiveMonth: staff ? effectiveMonth : null,
    };
    if (staff?.active && !changes.active) {
      save.reset();
      setPendingDeactivation(changes);
      return;
    }
    save.mutate(changes);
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
      <ConfirmActionDialog
        open={pendingDeactivation !== null}
        title="Deactivate staff member?"
        description="Staff member attendance roster se hat jayenge. Salary aur attendance history rahegi."
        action={pendingDeactivation && { label: "Save and deactivate", run: () => save.mutate(pendingDeactivation) }}
        error={save.error?.message ?? null}
        pending={save.isPending}
        onClose={() => setPendingDeactivation(null)}
      />
    </form>
  );
}
