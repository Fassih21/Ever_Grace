import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { StaffSalary } from "@/components/staff-salary";
import { StaffTeam } from "@/components/staff-team";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useClinicAccess, usePermission } from "@/components/clinic-access";
import { hasPermission } from "@/lib/permissions";
import { chip } from "@/lib/shared";
import { todayPK } from "@/lib/format";
import { useStaff } from "@/lib/staff-payroll";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/_app/staff")({
  head: () => ({ meta: [{ title: "Staff · Evergrace Clinic" }] }),
  component: Staff,
});

const STATUS = [["present", "Present"], ["late", "Late"], ["half_day", "Half day"], ["absent", "Absent"], ["leave", "Leave"]] as const;
type St = (typeof STATUS)[number][0];

function Staff() {
  const access = useClinicAccess();
  const attendance = hasPermission(access, "attendance.view");
  const payroll = hasPermission(access, "payroll.view");
  return (
    <div>
      <h1 className="serif text-2xl md:text-3xl">Staff</h1>
      <Tabs className="mt-4" defaultValue={attendance ? "attendance" : payroll ? "salary" : "team"}>
        <TabsList>
          {attendance && <TabsTrigger value="attendance">Attendance</TabsTrigger>}
          {payroll && <TabsTrigger value="salary">Salary</TabsTrigger>}
          <TabsTrigger value="team">Team</TabsTrigger>
        </TabsList>
        {attendance && <TabsContent value="attendance"><Attendance /></TabsContent>}
        {payroll && <TabsContent value="salary"><StaffSalary canCreate={hasPermission(access, "payroll.create")}
          canEdit={hasPermission(access, "payroll.edit")} showAttendance={attendance} /></TabsContent>}
        <TabsContent value="team"><StaffTeam access={access} /></TabsContent>
      </Tabs>
    </div>
  );
}

function Attendance() {
  const qc = useQueryClient();
  const canCreate = usePermission("attendance.create");
  const canEdit = usePermission("attendance.edit");
  const [date, setDate] = useState(todayPK());
  const staff = useStaff().data ?? [];
  const att = useQuery({ queryKey: ["att", date], queryFn: async () => {
    const { data, error } = await supabase.from("attendance").select("staff_id,status").eq("work_date", date);
    if (error) throw error;
    return data;
  } });
  const attendance = new Map((att.data ?? []).map((row) => [row.staff_id, row.status]));
  const roster = staff.filter((member) => member.active || attendance.has(member.id));
  const mark = useMutation({
    mutationFn: async (v: { id: string; s: St; date: string; exists: boolean }) => {
      const { error } = v.exists
        ? await supabase.from("attendance").update({ status: v.s }).eq("staff_id", v.id).eq("work_date", v.date).select("id").single()
        : await supabase.from("attendance").insert({ staff_id: v.id, work_date: v.date, status: v.s });
      if (error?.code === "23505") throw new Error("Attendance was recorded by another user. Review the updated entry.");
      if (error) throw error;
    },
    onSettled: () => Promise.all([
      qc.invalidateQueries({ queryKey: ["att"] }),
      qc.invalidateQueries({ queryKey: ["dash"] }),
      qc.invalidateQueries({ queryKey: ["salary"] }),
    ]),
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className="mt-4">
      <Input type="date" className="mb-3 w-44 bg-card" max={todayPK()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
      {att.isError && <p role="alert" className="mb-3 text-sm text-destructive">Could not load attendance.</p>}
      <div className="overflow-hidden rounded-2xl border bg-card">
        {!roster.length ? <p className="p-10 text-center text-sm text-muted-foreground">No staff on this date.</p> : roster.map((s) => {
          const cur = attendance.get(s.id);
          return (
            <div key={s.id} className="flex flex-wrap items-center gap-3 border-b px-4 py-3 last:border-b-0">
              <div className="min-w-[120px] flex-1 font-semibold">{s.name}</div>
              {s.active && att.isSuccess && (cur ? canEdit : canCreate) ? (
                <div className="flex flex-wrap gap-2">{STATUS.map(([k, l]) => <button key={k} disabled={mark.isPending}
                  className={cn(chip(cur === k), "px-3 py-1.5")} onClick={() => mark.mutate({ id: s.id, s: k, date, exists: !!cur })}>{l}</button>)}</div>
              ) : (
                <span className="text-sm text-muted-foreground">
                  {STATUS.find(([key]) => key === cur)?.[1] ?? (att.isSuccess ? "Unmarked" : "—")}
                  {!s.active && " · Inactive staff"}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
