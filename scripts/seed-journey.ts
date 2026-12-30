// Demo data for the project journey: a design awaiting the client's approval, a dispatch clearance awaiting
// the PM, and realistic dates on the stage events and client messages created while seeding.
import fs from "node:fs";
import path from "node:path";
import { pool, q, one } from "../src/lib/db";
import { saveAttachment } from "../src/lib/attachments";
import { submitDesign, decideDesign, requestDispatchClearance, addClientContact } from "../src/lib/stages";
import { flushClientMessages } from "../src/lib/journey";

const img = (f: string) => fs.readFileSync(path.join(process.cwd(), "templates", "demo", `${f}.jpg`));

export async function seedJourney(E: any) {
  // live project / manufacturing orders that have not been dispatched yet
  const live = await q(`select w.*, (select employee_id from wo_team t where t.wo_id=w.id and t.team_role='PM' limit 1) pm from work_order w
      where w.wo_type in ('PROJECT','MANUFACTURING') and w.status not in ('CLOSED','COMPLETED','CANCELLED')
        and not exists (select 1 from dispatch d where d.wo_id=w.id) and not exists (select 1 from design_submission s where s.wo_id=w.id) order by w.wo_no`);
  const drawing = async (wo: any, rev: number) => (await saveAttachment({ entity: "work_order", entityId: wo.id, fileName: `GA drawing ${wo.wo_no.replace(/\//g, "-")} R${rev}.jpg`, buf: img("service-report"), folder: "04 Drawings", docType: "DESIGN_SUBMISSION", userId: wo.pm ?? E.md.id })).id;
  if (live[0]) { // drawings with the client, awaiting approval (after one round of comments)
    const pm = live[0].pm ?? E.md.id;
    const d0 = await submitDesign(live[0].id, { title: "GA drawing & P&ID", attachmentIds: [await drawing(live[0], 0)] }, pm);
    await decideDesign(d0.id, "RESUBMIT", "Shift the blower room door to the north side; show the cable trench.", pm);
    await submitDesign(live[0].id, { title: "GA drawing & P&ID", notes: "Revised as per your comments of last week.", attachmentIds: [await drawing(live[0], 1)] }, pm);
    await pool.query(`update design_submission set submitted_at=now() - (case rev_no when 0 then 9 else 2 end) * interval '1 day', decided_at=case when rev_no=0 then now() - 6 * interval '1 day' end where wo_id=$1`, [live[0].id]);
  }
  if (live[1]) { // design approved, material ready: dispatch clearance waiting for the PM
    const pm = live[1].pm ?? E.md.id;
    const d = await submitDesign(live[1].id, { title: "Fabrication drawings", attachmentIds: [await drawing(live[1], 0)] }, pm);
    await decideDesign(d.id, "APPROVED", "", pm);
    await pool.query(`update design_submission set submitted_at=now() - interval '20 days', decided_at=now() - interval '15 days' where id=$1`, [d.id]);
    await requestDispatchClearance(live[1].id, { inspection: "Hydro test at 1.5x design pressure passed; client TPI booked", remarks: "2 of 3 items ready and packed" }, E.disp?.id ?? E.fm.id);
  }
  // an O&M order whose client contact also wants WhatsApp only
  const om = await one(`select w.id from work_order w where w.order_class='WO' and w.status not in ('CLOSED','CANCELLED') order by w.wo_no limit 1`);
  if (om) await addClientContact(om.id, { name: "Site EHS officer", designation: "EHS", mobile: "9823011223", byEmail: false }, E.md.id).catch(() => null);

  // ---- realistic dates for everything recorded while seeding (never before the PO, never in the future)
  await pool.query(`update design_submission d set submitted_at = greatest(d.submitted_at, cp.po_date + interval '1 day 10 hours'), decided_at = case when d.decided_at is null then null else least(now(), greatest(d.decided_at, cp.po_date + interval '2 days 15 hours')) end
      from work_order w join customer_po cp on cp.id=w.customer_po_id where d.wo_id=w.id`);
  await pool.query(`update dispatch_clearance d set requested_at = greatest(d.requested_at, cp.po_date + interval '3 days'), decided_at = case when d.decided_at is null then null else greatest(d.decided_at, cp.po_date + interval '3 days 4 hours') end
      from work_order w join customer_po cp on cp.id=w.customer_po_id where d.wo_id=w.id`);
  const at = async (sql: string) => pool.query(sql);
  await at(`update wo_stage_event e set created_at = (cp.po_date + time '11:00') from customer_po cp where e.ref_entity='customer_po' and cp.id=e.ref_id`);
  await at(`update wo_stage_event e set created_at = (cp.po_date + time '11:05') + interval '1 day' * least(2, greatest(0, current_date - cp.po_date))
      from work_order w join customer_po cp on cp.id=w.customer_po_id where e.stage='TEAM_ASSIGNED' and e.wo_id=w.id`);
  await at(`update wo_stage_event e set created_at = case when e.stage='DESIGN_SUBMITTED' then d.submitted_at else coalesce(d.decided_at, d.submitted_at) end from design_submission d where e.ref_entity='design_submission' and d.id=e.ref_id`);
  await at(`update wo_stage_event e set created_at = case when e.stage='DISPATCH_REQUESTED' then d.requested_at else coalesce(d.decided_at, d.requested_at) end from dispatch_clearance d where e.ref_entity='dispatch_clearance' and d.id=e.ref_id`);
  await at(`update wo_stage_event e set created_at = case when e.stage='DELIVERED' then coalesce(d.delivered_date, d.dispatch_date) + time '16:30' else d.dispatch_date + time '15:00' end from dispatch d where e.ref_entity='dispatch' and d.id=e.ref_id`);
  await at(`update wo_stage_event e set created_at = u.update_date + time '18:00' from ic_update u where e.ref_entity='ic_update' and u.id=e.ref_id`);
  await at(`update wo_stage_event e set created_at = coalesce(case when e.stage='COMPLETED' then ic.completed_at else ic.docs_sent_at end, e.created_at) from ic_project ic where e.ref_entity='ic_project' and ic.id=e.ref_id`);
  await at(`update wo_stage_event set created_at = now() where created_at > now()`);
  await flushClientMessages(null, { retryFailed: true });
  await at(`update client_message m set created_at = e.created_at, sent_at = case when m.sent_at is not null then e.created_at + interval '2 minutes' end from wo_stage_event e where e.id=m.event_id`);
  await at(`update email_message em set created_at = m.sent_at from client_message m where m.channel='EMAIL' and m.provider_ref = em.id::text and m.sent_at is not null`);
}
