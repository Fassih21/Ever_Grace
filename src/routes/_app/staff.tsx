import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { StaffSalary } from "@/components/staff-salary";
import { StaffTeam } from "@/components/staff-team";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useMe } from "@/lib/auth";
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
  const owner = useMe().data?.role === "owner";
  return (
    <div>
      <h1 className="serif text-2xl md:text-3xl">Staff</h1>
      <p className="mb-5 text-sm text-muted-foreground">Attendance, salaries and team.</p>
      <Tabs defaultValue="attendance">
        <TabsList><TabsTrigger value="attendance">Attendance</TabsTrigger><TabsTrigger value="salary">Salary</TabsTrigger>{owner && <TabsTrigger value="team">Team</TabsTrigger>}</TabsList>
        <TabsContent value="attendance"><Attendance /></TabsContent>
        <TabsContent value="salary"><StaffSalary owner={owner} /></TabsContent>
        {owner && <TabsContent value="team"><StaffTeam /></TabsContent>}
      </Tabs>
    </div>
  );
}

function Attendance() {
  const qc = useQueryClient();
  const [date, setDate] = useState(todayPK());
  const staff = (useStaff().data ?? []).filter((s) => s.active);
  const att = useQuery({ queryKey: ["att", date], queryFn: async () => (await supabase.from("attendance").select("staff_id,status").eq("work_date", date)).data ?? [] });
  const mark = useMutation({
    mutationFn: async (v: { id: string; s: St }) => {
      const { error } = await supabase.from("attendance").upsert({ staff_id: v.id, work_date: date, status: v.s }, { onConflict: "staff_id,work_date" });
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["att"] }); qc.invalidateQueries({ queryKey: ["dash"] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <div className="mt-4">
      <Input type="date" className="mb-3 w-44 bg-card" max={todayPK()} value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
      <div className="overflow-hidden rounded-2xl border bg-card">
        {!staff.length ? <p className="p-10 text-center text-sm text-muted-foreground">No staff yet. The owner adds staff in the Team tab.</p> : staff.map((s) => {
          const cur = att.data?.find((a) => a.staff_id === s.id)?.status;
          return (
            <div key={s.id} className="flex flex-wrap items-center gap-3 border-b px-4 py-3 last:border-b-0">
              <div className="min-w-[120px] flex-1 font-semibold">{s.name}</div>
              <div className="flex flex-wrap gap-2">{STATUS.map(([k, l]) => <button key={k} className={cn(chip(cur === k), "px-3 py-1.5")} onClick={() => mark.mutate({ id: s.id, s: k })}>{l}</button>)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
