// Project journey: the stages every order goes through, the client update sent at each stage (email +
// WhatsApp), and the tasks each stage opens for the team members involved (closed again automatically
// when the next stage is reached).
import { one, q, pool, type Db } from "./db";
import { notify, idsByRole } from "./notify";
import { sendMail } from "./email";
import { sendWhatsApp, waNumber, whatsappProvider } from "./whatsapp";
import { IC_STAGES, IC_STAGE_LABEL } from "./ic-stages";

export type OrderClass = "PO" | "SUPPLY" | "WO";

export const STAGE_LABEL: Record<string, string> = {
  PO_ACCEPTED: "PO accepted", TEAM_ASSIGNED: "Team assigned", DESIGN_SUBMITTED: "Design submitted", DESIGN_COMMENTS: "Design comments received",
  DESIGN_APPROVED: "Design approved", DISPATCH_REQUESTED: "Dispatch clearance requested", DISPATCH_REJECTED: "Dispatch clearance on hold",
  DISPATCH_APPROVED: "Dispatch approved", DISPATCHED: "Dispatched", DELIVERED: "Delivered at site",
  ...Object.fromEntries(IC_STAGES.map((s) => [`IC_${s}`, IC_STAGE_LABEL[s]])),
  IC_PROGRESS: "Site progress update", HANDOVER_SENT: "Handover documents sent", COMPLETED: "Project completed",
};

/** The milestone stages shown in the tracker, by order type */
export function journeyFor(orderClass: OrderClass, woType: string): string[] {
  if (orderClass === "WO") return ["PO_ACCEPTED", "TEAM_ASSIGNED", "COMPLETED"];
  const design = ["PROJECT", "MANUFACTURING"].includes(woType) ? ["DESIGN_SUBMITTED", "DESIGN_APPROVED"] : [];
  return ["PO_ACCEPTED", "TEAM_ASSIGNED", ...design, "DISPATCH_APPROVED", "DISPATCHED", "DELIVERED",
    "IC_ERECTION", "IC_COMMISSIONING", "IC_PERFORMANCE_TEST", "HANDOVER_SENT", "COMPLETED"];
}
/** Stages reached so far, counting a later I&C stage as passing the earlier ones */
export function reachedStages(journey: string[], events: { stage: string }[]) {
  const got = new Set(events.map((e) => e.stage));
  if (got.has("COMPLETED")) return new Set(journey);
  const icOrder = IC_STAGES.map((s) => `IC_${s}`);
  const maxIc = Math.max(-1, ...[...got].map((s) => icOrder.indexOf(s)));
  return new Set(journey.filter((s) => got.has(s) || (icOrder.includes(s) && icOrder.indexOf(s) <= maxIc)
    || (s === "DELIVERED" && maxIc >= 0)));
}

// ---------------------------------------------------------------------------------------------
// Recording a stage
// ---------------------------------------------------------------------------------------------
export interface StageIn {
  stage: string; title?: string; detail?: string; refEntity?: string; refId?: string; attachmentIds?: string[];
  notifyClient?: boolean; channels?: ("EMAIL" | "WHATSAPP")[]; actorId?: string | null;
}

/** Records a stage, queues the client messages and opens/closes the stage's tasks. Call flushClientMessages() after commit. */
export async function recordStage(c: Db, woId: string, s: StageIn) {
  const wo = await one(`select w.*, c.name customer from work_order w join customer c on c.id=w.customer_id where w.id=$1`, [woId], c);
  if (!wo) return null;
  const notifyClient = s.notifyClient !== false;
  const ev = await one(`insert into wo_stage_event(wo_id, stage, title, detail, ref_entity, ref_id, attachment_ids, notify_client, created_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [woId, s.stage, s.title ?? STAGE_LABEL[s.stage] ?? s.stage, s.detail ?? null, s.refEntity ?? null, s.refId ?? null, s.attachmentIds ?? [], notifyClient, s.actorId ?? null], c);
  if (notifyClient && wo.client_updates) await queueClientMessages(c, wo, ev!, s.channels ?? ["EMAIL", "WHATSAPP"]);
  await stageTasks(c, wo, ev!, s.actorId ?? null);
  return ev!;
}

async function teamOf(c: Db, woId: string) {
  const t = await q<{ employee_id: string; team_role: string; name: string; mobile: string | null; email: string | null }>(
    `select t.employee_id, t.team_role, e.name, e.mobile, e.email from wo_team t join employee e on e.id=t.employee_id where t.wo_id=$1 and e.is_active`, [woId], c);
  const ic = await one(`select engineer_id from ic_project where wo_id=$1`, [woId], c);
  const pm = t.find((x) => x.team_role === "PM");
  return { all: t, pm, pmId: pm?.employee_id ?? null, executors: t.filter((x) => x.team_role === "EXECUTOR").map((x) => x.employee_id), icEngineer: ic?.engineer_id ?? null };
}

async function queueClientMessages(c: Db, wo: any, ev: any, channels: string[]) {
  const contacts = await q(`select * from wo_client_contact where wo_id=$1 and is_active`, [wo.id], c);
  const team = await teamOf(c, wo.id);
  const text = clientText(wo, ev, team.pm);
  for (const ct of contacts) {
    if (channels.includes("EMAIL") && ct.by_email && ct.email)
      await c.query(`insert into client_message(wo_id, event_id, channel, contact_id, to_addr, to_name, subject, body) values ($1,$2,'EMAIL',$3,$4,$5,$6,$7)`,
        [wo.id, ev.id, ct.id, ct.email, ct.name, `${wo.wo_no} · ${ev.title} — ${wo.title}`, text]);
    if (channels.includes("WHATSAPP") && ct.by_whatsapp && waNumber(ct.mobile))
      await c.query(`insert into client_message(wo_id, event_id, channel, contact_id, to_addr, to_name, body) values ($1,$2,'WHATSAPP',$3,$4,$5,$6)`,
        [wo.id, ev.id, ct.id, ct.mobile, ct.name, text]);
  }
}

/** Plain-text update used for WhatsApp and as the body of the email */
export function clientText(wo: any, ev: any, pm?: { name: string; mobile: string | null } | null) {
  const next = NEXT_STEP[ev.stage];
  return [`${ev.title}.`, ev.detail, next ? `Next: ${next}.` : null,
    pm ? `Your project manager: ${pm.name}${pm.mobile ? ` (${pm.mobile})` : ""}.` : null].filter(Boolean).join(" ");
}
const NEXT_STEP: Record<string, string> = {
  PO_ACCEPTED: "our project team will be assigned and the kick-off scheduled",
  TEAM_ASSIGNED: "design / drawings will be submitted for your approval",
  DESIGN_SUBMITTED: "please review the attached drawings and share your approval or comments",
  DESIGN_COMMENTS: "revised drawings will be submitted for your approval",
  DESIGN_APPROVED: "procurement and manufacturing as per the approved drawings",
  DISPATCH_APPROVED: "material will be dispatched to your site",
  DISPATCHED: "delivery at site; please arrange unloading and a safe storage area",
  DELIVERED: "erection & installation at site",
  IC_MATERIAL_AT_SITE: "erection & installation", IC_ERECTION: "piping & electrical works", IC_PIPING_ELECTRICAL: "pre-commissioning checks",
  IC_PRE_COMMISSIONING: "commissioning", IC_COMMISSIONING: "trial run", IC_TRIAL_RUN: "performance test", IC_PERFORMANCE_TEST: "handover",
  IC_HANDOVER: "handover documents will be shared for your signature",
  HANDOVER_SENT: "please sign and return the handover and appreciation certificates",
};

const esc = (x: unknown) => String(x ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

/** Branded email with the stage tracker */
export async function clientEmailHtml(woId: string, ev: any, toName: string | null, db: Db = pool) {
  const wo = await one(`select w.*, c.name customer from work_order w join customer c on c.id=w.customer_id where w.id=$1`, [woId], db);
  // stages up to and including this one (compared in the database: JS dates lose the microseconds)
  const events = ev.id
    ? await q(`select stage from wo_stage_event where wo_id=$1 and (id=$2 or created_at <= (select created_at from wo_stage_event where id=$2))`, [woId, ev.id], db)
    : await q(`select stage from wo_stage_event where wo_id=$1`, [woId], db);
  const team = await teamOf(db, woId);
  const journey = journeyFor(wo.order_class, wo.wo_type);
  const done = reachedStages(journey, events);
  const steps = journey.map((s) => `<td style="padding:4px 6px;text-align:center;font-size:11px;color:${done.has(s) ? "#15803d" : "#94a3b8"}">${done.has(s) ? "&#10004;" : "&#9675;"}<br>${esc(STAGE_LABEL[s])}</td>`).join("");
  const next = NEXT_STEP[ev.stage];
  return `<div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;max-width:640px">
  <p>Dear ${esc(toName || "Sir/Madam")},</p>
  <p>Greetings from Enversys. This is an update on your project <b>${esc(wo.title)}</b> (project code <b>${esc(wo.wo_no)}</b>).</p>
  <div style="border-left:4px solid #15803d;background:#f0fdf4;padding:10px 14px;margin:12px 0">
    <div style="font-size:16px;font-weight:bold">${esc(ev.title)}</div>
    ${ev.detail ? `<div style="margin-top:4px">${esc(ev.detail).replace(/\n/g, "<br>")}</div>` : ""}
    ${next ? `<div style="margin-top:6px;color:#475569">Next step: ${esc(next)}.</div>` : ""}
  </div>
  <table style="border-collapse:collapse;margin:8px 0"><tr>${steps}</tr></table>
  ${team.pm ? `<p>For any clarification please contact your project manager <b>${esc(team.pm.name)}</b>${team.pm.mobile ? `, ${esc(team.pm.mobile)}` : ""}${team.pm.email ? `, ${esc(team.pm.email)}` : ""}.</p>` : ""}
  <p>Regards,<br>Team Enversys</p></div>`;
}

// ---------------------------------------------------------------------------------------------
// Sending (after the transaction has committed)
// ---------------------------------------------------------------------------------------------
/** Sends queued (and optionally failed) client messages. Errors are stored on the message, never thrown. */
export async function flushClientMessages(woId?: string | null, opts: { retryFailed?: boolean; ids?: string[] } = {}) {
  const statuses = opts.retryFailed ? ["QUEUED", "FAILED"] : ["QUEUED"];
  const msgs = await q(`select m.*, ev.attachment_ids, ev.title ev_title, ev.detail, ev.stage, ev.created_at ev_at, w.wo_no, w.title wo_title, w.created_by wo_owner
      from client_message m join work_order w on w.id=m.wo_id left join wo_stage_event ev on ev.id=m.event_id
      where m.status = any($1) and ($2::uuid is null or m.wo_id=$2) and ($3::uuid[] is null or m.id = any($3)) order by m.created_at limit 200`,
    [statuses, woId ?? null, opts.ids ?? null]);
  let sent = 0, failed = 0;
  for (const m of msgs) {
    await pool.query(`update client_message set attempts=attempts+1 where id=$1`, [m.id]);
    try {
      if (m.channel === "EMAIL") {
        const ev = { id: m.event_id, stage: m.stage, title: m.ev_title, detail: m.detail, created_at: m.ev_at };
        const lead = await one(`select p.lead_id, p.id proposal_id from work_order w left join proposal p on p.id=w.proposal_id where w.id=$1`, [m.wo_id]);
        const mail = await sendMail({ leadId: lead?.lead_id ?? null, proposalId: lead?.proposal_id ?? null, to: m.to_addr, subject: m.subject ?? `${m.wo_no} · ${m.ev_title}`,
          html: await clientEmailHtml(m.wo_id, ev, m.to_name), attachmentIds: m.attachment_ids ?? [], sentBy: m.wo_owner });
        await pool.query(`update client_message set status='SENT', sent_at=now(), provider=$2, provider_ref=$3, error=null where id=$1`, [m.id, process.env.SMTP_HOST ? "smtp" : "outbox", mail.id]);
      } else {
        const r = await sendWhatsApp({ to: m.to_addr, name: m.to_name ?? "", project: `${m.wo_no} (${m.wo_title})`, text: m.body });
        await pool.query(`update client_message set status='SENT', sent_at=now(), provider=$2, provider_ref=$3, error=null where id=$1`, [m.id, r.provider, r.ref ?? null]);
      }
      sent++;
    } catch (e: any) {
      failed++;
      await pool.query(`update client_message set status='FAILED', error=$2 where id=$1`, [m.id, String(e?.message ?? e).slice(0, 500)]);
    }
  }
  return { sent, failed };
}

/** Safe wrapper for server actions: sending never undoes the business step that was just saved */
export async function flushQuietly(woId?: string | null) {
  try { return await flushClientMessages(woId); } catch (e) { console.error("client update delivery", e); return { sent: 0, failed: 0 }; }
}

export const channelInfo = () => ({ whatsapp: whatsappProvider(), email: process.env.SMTP_HOST ? "smtp" : "outbox" });

// ---------------------------------------------------------------------------------------------
// Tasks opened / closed by each stage
// ---------------------------------------------------------------------------------------------
async function openTask(c: Db, wo: any, key: string, assignees: (string | null | undefined)[], title: string, opt: { days?: number; priority?: string; link?: string; actorId?: string | null; description?: string } = {}) {
  const ids = [...new Set(assignees.filter(Boolean))] as string[];
  for (const a of ids) {
    const exists = await one(`select 1 from task where entity_id=$1 and auto_key=$2 and assigned_to=$3 and status not in ('DONE','CANCELLED')`, [wo.id, key, a], c);
    if (exists) continue;
    await c.query(`insert into task(title, description, entity, entity_id, link, assigned_to, created_by, due_at, priority, auto_key) values ($1,$2,'work_order',$3,$4,$5,$6,$7,$8,$9)`,
      [title, opt.description ?? null, wo.id, opt.link ?? `/work-orders/${wo.id}?tab=journey`, a, opt.actorId ?? null,
        opt.days != null ? new Date(Date.now() + opt.days * 86400000) : null, opt.priority ?? "MEDIUM", key]);
  }
  await notify(ids, title, `${wo.wo_no} · ${wo.title}`, opt.link ?? `/work-orders/${wo.id}?tab=journey`, c);
}
async function closeTasks(c: Db, woId: string, keys: string[]) {
  await c.query(`update task set status='DONE', done_at=now() where entity_id=$1 and auto_key = any($2) and status not in ('DONE','CANCELLED')`, [woId, keys]);
}

async function stageTasks(c: Db, wo: any, ev: any, actorId: string | null) {
  const t = await teamOf(c, wo.id);
  const pmOrHead = t.pmId ? [t.pmId] : await idsByRole(["BUSINESS_HEAD"], c, wo.vertical_id);
  const site = t.icEngineer ?? t.executors[0] ?? t.pmId;
  const o = { actorId };
  const designNeeded = wo.order_class !== "WO" && ["PROJECT", "MANUFACTURING"].includes(wo.wo_type);
  switch (ev.stage) {
    case "PO_ACCEPTED":
      if (!t.pmId) await openTask(c, wo, "ASSIGN_TEAM", await idsByRole(["BUSINESS_HEAD"], c, wo.vertical_id), `Assign the project team for ${wo.wo_no}`, { ...o, days: 2, priority: "HIGH" });
      if (designNeeded) await openTask(c, wo, "DESIGN_SUBMIT", pmOrHead, `Submit design / drawings to the client for ${wo.wo_no}`, { ...o, days: 10, priority: "HIGH" });
      if (!(await one(`select 1 from wo_client_contact where wo_id=$1 and is_active`, [wo.id], c)))
        await openTask(c, wo, "CLIENT_CONTACT", pmOrHead, `Add the client contact for project updates on ${wo.wo_no}`, { ...o, days: 1, priority: "HIGH" });
      break;
    case "TEAM_ASSIGNED":
      await closeTasks(c, wo.id, ["ASSIGN_TEAM"]);
      if (designNeeded && t.pmId && !(await one(`select 1 from design_submission where wo_id=$1`, [wo.id], c)))
        await openTask(c, wo, "DESIGN_SUBMIT", [t.pmId], `Submit design / drawings to the client for ${wo.wo_no}`, { ...o, days: 10, priority: "HIGH" });
      break;
    case "DESIGN_SUBMITTED":
      await closeTasks(c, wo.id, ["DESIGN_SUBMIT", "DESIGN_REVISE"]);
      await openTask(c, wo, "DESIGN_FOLLOWUP", pmOrHead, `Follow up the client's approval of the drawings for ${wo.wo_no}`, { ...o, days: 5 });
      break;
    case "DESIGN_COMMENTS":
      await closeTasks(c, wo.id, ["DESIGN_FOLLOWUP"]);
      await openTask(c, wo, "DESIGN_REVISE", pmOrHead, `Revise the drawings as per client comments for ${wo.wo_no}`, { ...o, days: 5, priority: "HIGH", description: ev.detail });
      break;
    case "DESIGN_APPROVED":
      await closeTasks(c, wo.id, ["DESIGN_FOLLOWUP", "DESIGN_REVISE", "DESIGN_SUBMIT"]);
      if (wo.has_fabrication) await openTask(c, wo, "FAB_START", await idsByRole(["FACTORY_MANAGER"], c), `Start fabrication as per approved drawings — ${wo.wo_no}`, { ...o, days: 3, link: "/manufacturing" });
      await openTask(c, wo, "PO_RELEASE", await idsByRole(["PURCHASE_MANAGER"], c), `Release purchase orders as per approved design — ${wo.wo_no}`, { ...o, days: 3, link: `/work-orders/${wo.id}?tab=purchase` });
      await openTask(c, wo, "DISPATCH_REQ", pmOrHead, `Request dispatch clearance when material is ready — ${wo.wo_no}`, { ...o, days: 30 });
      break;
    case "DISPATCH_REQUESTED":
      await closeTasks(c, wo.id, ["DISPATCH_REQ"]);
      await openTask(c, wo, "DISPATCH_APPROVE", pmOrHead, `Approve the dispatch clearance for ${wo.wo_no}`, { ...o, days: 1, priority: "HIGH" });
      break;
    case "DISPATCH_REJECTED":
      await closeTasks(c, wo.id, ["DISPATCH_APPROVE"]);
      await openTask(c, wo, "DISPATCH_REQ", [(await one(`select requested_by from dispatch_clearance where id=$1`, [ev.ref_id], c))?.requested_by, ...(await idsByRole(["DISPATCH_INCHARGE"], c))], `Resolve the dispatch clearance remarks for ${wo.wo_no}`, { ...o, days: 2, description: ev.detail });
      break;
    case "DISPATCH_APPROVED":
      await closeTasks(c, wo.id, ["DISPATCH_APPROVE", "DISPATCH_REQ"]);
      const disp = await idsByRole(["DISPATCH_INCHARGE"], c);
      await openTask(c, wo, "DISPATCH_DO", disp.length ? disp : await idsByRole(["FACTORY_MANAGER", "STOREKEEPER"], c), `Dispatch the material for ${wo.wo_no}`, { ...o, days: 2, priority: "HIGH", link: `/dispatch?project=${wo.id}` });
      await openTask(c, wo, "INVOICE_DISPATCH", await idsByRole(["ACCOUNTS_MANAGER"], c), `Raise the invoice before dispatch for ${wo.wo_no}`, { ...o, days: 2, link: "/accounts" });
      break;
    case "DISPATCHED":
      await closeTasks(c, wo.id, ["DISPATCH_DO", "FAB_START", "PO_RELEASE", "DISPATCH_REQ", "DISPATCH_APPROVE"]);
      if (wo.order_class !== "WO") await openTask(c, wo, "IC_START", [site], `Receive material at site and start I&C — ${wo.wo_no}`, { ...o, days: 3, link: "/ic" });
      break;
    case "COMPLETED":
      await c.query(`update task set status='DONE', done_at=now() where entity_id=$1 and auto_key is not null and auto_key <> 'INVOICE_FINAL' and status not in ('DONE','CANCELLED')`, [wo.id]);
      await openTask(c, wo, "INVOICE_FINAL", await idsByRole(["ACCOUNTS_MANAGER"], c), `Raise the final invoice for ${wo.wo_no}`, { ...o, days: 3, link: "/accounts" });
      break;
    case "HANDOVER_SENT":
      await closeTasks(c, wo.id, ["HANDOVER_DOCS"]);
      await openTask(c, wo, "HANDOVER_SIGNED", pmOrHead, `Collect the signed handover & appreciation certificates for ${wo.wo_no}`, { ...o, days: 7, priority: "HIGH" });
      break;
    default:
      if (ev.stage.startsWith("IC_") && ev.stage !== "IC_PROGRESS") {
        const st = ev.stage.slice(3);
        const i = IC_STAGES.indexOf(st as any);
        await closeTasks(c, wo.id, ["IC_START", "IC_NEXT"]);
        const nextSt = IC_STAGES[i + 1];
        if (nextSt) await openTask(c, wo, "IC_NEXT", [site], `Complete ${IC_STAGE_LABEL[nextSt].toLowerCase()} — ${wo.wo_no}`, { ...o, days: 7 });
        else await openTask(c, wo, "HANDOVER_DOCS", pmOrHead, `Generate and send the handover documents for ${wo.wo_no}`, { ...o, days: 2, priority: "HIGH" });
      }
  }
}
