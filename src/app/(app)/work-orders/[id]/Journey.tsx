import Link from "next/link";
import { can, type CurrentUser } from "@/lib/auth";
import { q } from "@/lib/db";
import { dt, dtm, label } from "@/lib/format";
import { Card, Badge, Table, Field, Empty } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { journeyFor, reachedStages, STAGE_LABEL, channelInfo } from "@/lib/journey";
import { journeyData, canApproveDispatch } from "@/lib/stages";
import * as A from "@/app/actions/journey";

/** Project tab: stage tracker, client contacts, design approval, dispatch clearance and every client message */
export async function Journey({ u, woId, edit }: { u: CurrentUser; woId: string; edit: boolean }) {
  const w = (await q(`select * from work_order where id=$1`, [woId]))[0];
  const { events, msgs, contacts, designs, clearances } = await journeyData(w.id);
  const journey = journeyFor(w.order_class, w.wo_type);
  const reached = reachedStages(journey, events);
  const at = (s: string) => [...events].reverse().find((e) => e.stage === s)?.created_at;
  const nextStage = journey.find((s) => !reached.has(s));
  const tasks = await q(`select t.*, e.name assignee from task t join employee e on e.id=t.assigned_to where t.entity_id=$1 and t.auto_key is not null and t.status not in ('DONE','CANCELLED') order by t.due_at nulls last`, [w.id]);
  const approveDispatch = await canApproveDispatch(u, w.id, can(u, "work_orders", "approve") === "company");
  const requestDispatch = edit || !!can(u, "inspection", "create");
  const pendingDesign = designs.find((d) => d.status === "SUBMITTED");
  const pendingClear = clearances.find((d) => d.status === "PENDING");
  const cleared = clearances.some((d) => d.status === "APPROVED");
  const designNeeded = journey.includes("DESIGN_SUBMITTED");
  const ch = channelInfo();
  const failed = msgs.filter((m) => m.status === "FAILED").length;
  const byEvent = new Map<string, any[]>();
  for (const m of msgs) byEvent.set(m.event_id, [...(byEvent.get(m.event_id) ?? []), m]);
  const activeContacts = contacts.filter((c) => c.is_active);

  return (
    <div className="space-y-4">
      <Card title="Project stages" actions={nextStage && <span className="text-xs text-slate-500">Next: <b>{STAGE_LABEL[nextStage]}</b></span>}>
        <ol className="flex flex-wrap gap-2">
          {journey.map((s, i) => (
            <li key={s} className={`rounded-lg border px-2.5 py-1.5 text-xs ${reached.has(s) ? "border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-900/20" : s === nextStage ? "border-navy-700 text-navy-800 dark:text-slate-200" : "border-slate-200 text-slate-400 dark:border-slate-700"}`}>
              <span className="font-semibold">{reached.has(s) ? "✓" : i + 1}</span> {STAGE_LABEL[s]}
              {at(s) && <span className="block text-[10px] text-slate-500">{dt(at(s))}</span>}
            </li>))}
        </ol>
        {!w.client_updates && <p className="mt-2 text-xs text-amber-700">Client updates are switched off for this order.</p>}
        {!activeContacts.length && <p className="mt-2 text-sm font-medium text-rose-600">No client contact yet — add one below so the client receives the stage updates on email and WhatsApp.</p>}
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        {designNeeded && (
          <Card title="Design / drawings — client approval">
            {designs.length ? <ul className="mb-3 space-y-2">{designs.map((d) => (
              <li key={d.id} className="rounded border border-slate-100 p-2 text-sm dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2"><b>Rev {d.rev_no} · {d.title}</b><Badge status={d.status}>{label(d.status)}</Badge></div>
                <div className="text-xs text-slate-500">Submitted {dt(d.submitted_at)} by {d.by_name} · {d.attachment_ids.length} file(s){d.decided_at ? ` · decided ${dt(d.decided_at)}` : ""}</div>
                {d.client_remarks && <div className="mt-1 text-xs">Client: {d.client_remarks}</div>}
                {edit && d.status === "SUBMITTED" && (
                  <ActionForm action={A.designDecisionAction} className="mt-2 grid gap-2 sm:grid-cols-[180px_minmax(0,1fr)_auto]" hideSubmit reset>
                    <input type="hidden" name="id" value={d.id} />
                    <select name="decision" className="input py-1" aria-label="Client decision"><option value="APPROVED">Approved</option><option value="APPROVED_WITH_COMMENTS">Approved with comments</option><option value="RESUBMIT">Revise & resubmit</option></select>
                    <input name="remarks" placeholder="Client comments" className="input py-1" />
                    <button className="btn-primary btn-sm">Record decision</button>
                  </ActionForm>)}
              </li>))}</ul> : <p className="mb-3 text-sm text-slate-500">Nothing submitted yet.</p>}
            {edit && !pendingDesign && (
              <ActionForm action={A.designSubmitAction} className="space-y-2" submitLabel={designs.length ? "Submit revised drawings" : "Submit to client"} reset>
                <input type="hidden" name="wo_id" value={w.id} />
                <input name="title" required placeholder="What is submitted, e.g. GA drawing & P&ID" className="input" />
                <textarea name="notes" rows={2} placeholder="Note to the client (optional)" className="input" />
                <input type="file" name="files" multiple required className="text-sm" aria-label="Drawings" />
                <p className="text-xs text-slate-500">The files are emailed to the client contacts and a WhatsApp update is sent.</p>
              </ActionForm>)}
          </Card>)}

        {w.order_class !== "WO" && (
          <Card title="Dispatch clearance" actions={cleared ? <Badge tone="green">Cleared</Badge> : pendingClear ? <Badge status="PENDING">Pending approval</Badge> : <Badge tone="gray">Not requested</Badge>}>
            {clearances.length ? <ul className="mb-3 space-y-2">{clearances.map((d) => (
              <li key={d.id} className="rounded border border-slate-100 p-2 text-sm dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2"><span>Requested {dt(d.requested_at)} by {d.requested_name}</span><Badge status={d.status} /></div>
                {(d.remarks || d.inspection) && <div className="text-xs text-slate-600 dark:text-slate-400">{[d.remarks, d.inspection && `Inspection: ${d.inspection}`].filter(Boolean).join(" · ")}</div>}
                {d.decided_at && <div className="text-xs text-slate-500">{d.status === "APPROVED" ? "Approved" : "On hold"} by {d.decided_name} on {dt(d.decided_at)}{d.client_ref ? ` · ref ${d.client_ref}` : ""}{d.decision_remarks ? ` — ${d.decision_remarks}` : ""}</div>}
                {approveDispatch && d.status === "PENDING" && (
                  <ActionForm action={A.dispatchClearanceDecideAction} className="mt-2 grid gap-2 sm:grid-cols-2" hideSubmit reset>
                    <input type="hidden" name="id" value={d.id} />
                    <input name="client_ref" placeholder="Client clearance / inspection ref (optional)" className="input py-1" />
                    <input name="remarks" placeholder="Remarks (required to put on hold)" className="input py-1" />
                    <div className="flex gap-2 sm:col-span-2"><button name="decision" value="APPROVE" className="btn-primary btn-sm">Approve dispatch</button><button name="decision" value="HOLD" className="btn-secondary btn-sm">Put on hold</button></div>
                  </ActionForm>)}
              </li>))}</ul> : <p className="mb-3 text-sm text-slate-500">Material can be dispatched only after the dispatch clearance is approved.</p>}
            {requestDispatch && !pendingClear && !cleared && (
              <ActionForm action={A.dispatchClearanceRequestAction} className="space-y-2" submitLabel="Request dispatch clearance" reset>
                <input type="hidden" name="wo_id" value={w.id} />
                <input name="inspection" placeholder="Inspection done (e.g. hydro test, client TPI on 12 Jan)" className="input" />
                <input name="remarks" placeholder="Remarks (material ready, packing, etc.)" className="input" />
                <input type="file" name="files" multiple className="text-sm" aria-label="Inspection reports" />
              </ActionForm>)}
            {cleared && <Link className="link text-sm" href={`/dispatch?project=${w.id}`}>Go to dispatch →</Link>}
          </Card>)}

        <Card title={`Client contacts for updates (${activeContacts.length})`}>
          {contacts.length ? <ul className="mb-3 divide-y divide-slate-100 text-sm dark:divide-slate-800">{contacts.map((c) => (
            <li key={c.id} className={`flex flex-wrap items-center justify-between gap-2 py-2 ${c.is_active ? "" : "opacity-50"}`}>
              <span><b>{c.name}</b>{c.designation && <span className="text-xs text-slate-500"> · {c.designation}</span>}<br /><span className="text-xs text-slate-500">{[c.email, c.mobile].filter(Boolean).join(" · ")}</span></span>
              {edit ? <span className="flex flex-wrap gap-1">
                {c.email && <Toggle id={c.id} field="email" on={c.by_email} label="Email" />}
                {c.mobile && <Toggle id={c.id} field="whatsapp" on={c.by_whatsapp} label="WhatsApp" />}
                <Toggle id={c.id} field="active" on={c.is_active} label={c.is_active ? "Remove" : "Restore"} plain />
              </span> : <span className="text-xs">{[c.by_email && "Email", c.by_whatsapp && "WhatsApp"].filter(Boolean).join(" + ")}</span>}
            </li>))}</ul> : null}
          {edit && (
            <ActionForm action={A.clientContactAction} className="grid gap-2 sm:grid-cols-2" submitLabel="Add contact" reset>
              <input type="hidden" name="wo_id" value={w.id} />
              <input name="name" required placeholder="Name" className="input" />
              <input name="designation" placeholder="Designation" className="input" />
              <input name="email" type="email" placeholder="Email" className="input" />
              <input name="mobile" inputMode="tel" placeholder="Mobile (WhatsApp)" className="input" />
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="by_email" defaultChecked /> Email updates</label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="by_whatsapp" defaultChecked /> WhatsApp updates</label>
            </ActionForm>)}
        </Card>

        <Card title={`Open stage tasks (${tasks.length})`} bodyClass="p-0">
          {tasks.length ? <Table head={["Task", "Assigned to", "Due"]}>{tasks.map((t) => (
            <tr key={t.id}><td><Link className="link" href={`/tasks/${t.id}`}>{t.title}</Link></td><td>{t.assignee}</td>
              <td className={t.due_at && new Date(t.due_at) < new Date() ? "text-rose-600" : ""}>{t.due_at ? dt(t.due_at) : "—"}</td></tr>))}</Table>
            : <Empty>No open stage tasks</Empty>}
        </Card>
      </div>

      <Card title="Client updates sent" actions={<span className="flex items-center gap-2 text-xs text-slate-500">Email: {ch.email === "smtp" ? "live" : "demo outbox"} · WhatsApp: {ch.whatsapp === "meta" ? "live" : "demo"}
        {edit && failed > 0 && <ActionForm action={A.retryClientMessagesAction} hideSubmit><input type="hidden" name="wo_id" value={w.id} /><button className="btn-secondary btn-sm">Retry {failed} failed</button></ActionForm>}</span>}>
        {events.length ? <ol className="space-y-3">{events.map((e) => {
          const m = byEvent.get(e.id) ?? [];
          return (
            <li key={e.id} className="border-l-2 border-brand-600 pl-3">
              <div className="flex flex-wrap items-baseline gap-x-2"><b className="text-sm">{e.title}</b><span className="text-xs text-slate-500">{dtm(e.created_at)}{e.by_name ? ` · ${e.by_name}` : ""}</span></div>
              {e.detail && <p className="text-sm text-slate-600 dark:text-slate-400">{e.detail}</p>}
              <div className="mt-1 flex flex-wrap gap-1">
                {!e.notify_client ? <Badge tone="gray">Internal only</Badge>
                  : m.length ? m.map((x) => <span key={x.id} title={x.error ?? (x.sent_at ? `Sent ${dtm(x.sent_at)}` : "")}><Badge status={x.status}>{x.channel === "EMAIL" ? "✉" : "WhatsApp"} {x.to_name ?? x.to_addr} · {label(x.status)}</Badge></span>)
                  : <Badge tone="amber">Not sent — no client contact</Badge>}
              </div>
              {m.filter((x) => x.status === "FAILED").map((x) => <p key={x.id} className="text-xs text-rose-600">{x.channel} to {x.to_addr}: {x.error}</p>)}
            </li>);
        })}</ol> : <Empty>No stage recorded yet</Empty>}
      </Card>
    </div>
  );
}

function Toggle({ id, field, on, label: text, plain }: { id: string; field: string; on: boolean; label: string; plain?: boolean }) {
  return (
    <ActionForm action={A.clientContactToggleAction} hideSubmit>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="field" value={field} /><input type="hidden" name="value" value={on ? "0" : "1"} />
      <button className={plain ? "btn-secondary btn-sm" : `btn-sm rounded-full border px-2 ${on ? "border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-900/20" : "border-slate-300 text-slate-400"}`} title={plain ? undefined : on ? `Stop ${text} updates` : `Send ${text} updates`}>{plain ? text : `${on ? "✓ " : ""}${text}`}</button>
    </ActionForm>
  );
}
