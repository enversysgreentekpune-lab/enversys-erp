import Link from "next/link";
import { q } from "@/lib/db";
import { dt } from "@/lib/format";
import { Card, Badge, Table, Empty } from "@/components/ui";
import { journeyFor, reachedStages, STAGE_LABEL } from "@/lib/journey";

/** Projects the employee is involved in (team or I&C engineer): stage reached, next step, their open stage tasks */
export async function MyProjects({ userId, field }: { userId: string; field?: boolean }) {
  const rows = await q(`select w.id, w.wo_no, w.title, w.order_class, w.wo_type, c.name customer,
      (select string_agg(distinct t.team_role, ', ') from wo_team t where t.wo_id=w.id and t.employee_id=$1) my_role,
      exists (select 1 from ic_project ic where ic.wo_id=w.id and ic.engineer_id=$1) ic_eng,
      (select coalesce(json_agg(json_build_object('stage', ev.stage, 'at', ev.created_at, 'title', ev.title) order by ev.created_at), '[]') from wo_stage_event ev where ev.wo_id=w.id) events,
      (select count(*)::int from task t where t.entity_id=w.id and t.assigned_to=$1 and t.auto_key is not null and t.status not in ('DONE','CANCELLED')) my_tasks,
      (select count(*)::int from task t where t.entity_id=w.id and t.assigned_to=$1 and t.auto_key is not null and t.status not in ('DONE','CANCELLED') and t.due_at < now()) my_late,
      (select count(*)::int from wo_client_contact ct where ct.wo_id=w.id and ct.is_active) contacts
    from work_order w join customer c on c.id=w.customer_id
    where w.status not in ('CLOSED','CANCELLED','COMPLETED')
      and (exists (select 1 from wo_team t where t.wo_id=w.id and t.employee_id=$1) or exists (select 1 from ic_project ic where ic.wo_id=w.id and ic.engineer_id=$1))
    order by w.wo_no desc limit 15`, [userId]);
  return (
    <Card title={`My projects — stage & next step (${rows.length})`} bodyClass="p-0">
      {rows.length ? <Table head={["Project", "My role", "Stage reached", "Next step", "My stage tasks"]}>
        {rows.map((r) => {
          const journey = journeyFor(r.order_class, r.wo_type);
          const reached = reachedStages(journey, r.events);
          const last = [...journey].reverse().find((s) => reached.has(s));
          const lastEv = [...r.events].reverse().find((e: any) => e.stage === last);
          const next = journey.find((s) => !reached.has(s));
          return (
            <tr key={r.id}>
              <td><Link className="link font-medium" href={field ? "/ic" : `/work-orders/${r.id}?tab=journey`}>{r.wo_no}</Link><div className="max-w-[220px] truncate text-xs text-slate-500">{r.customer} · {r.title}</div></td>
              <td className="text-xs">{[r.my_role?.replace("PM", "Project manager").replace("EXECUTOR", "Executor").replace("SUPPORT", "Support"), r.ic_eng && "I&C engineer"].filter(Boolean).join(", ")}</td>
              <td className="text-xs">{last ? <><Badge tone="green">{STAGE_LABEL[last]}</Badge><span className="block text-slate-500">{lastEv ? dt(lastEv.at) : ""}</span></> : "—"}</td>
              <td className="text-xs">{next ? STAGE_LABEL[next] : "—"}{!r.contacts && <span className="block text-rose-600">No client contact</span>}</td>
              <td className="num">{r.my_tasks ? <Link className={r.my_late ? "font-semibold text-rose-600" : "link"} href="/tasks">{r.my_tasks}{r.my_late ? ` (${r.my_late} late)` : ""}</Link> : "—"}</td>
            </tr>);
        })}
      </Table> : <Empty>You are not on any open project team</Empty>}
    </Card>
  );
}
