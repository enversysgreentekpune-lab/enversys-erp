// Stage steps that did not exist before the project journey: client contacts, design submission and
// client approval, and dispatch clearance (material is dispatched only after it is approved).
import { one, q, tx, pool, type Db } from "./db";
import { audit } from "./audit";
import { BizError } from "./workflow";
import { recordStage, flushQuietly } from "./journey";
import { waNumber } from "./whatsapp";

const isEmail = (x: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x);

// ---------------- Client contacts --------------------------------------------------------------
export async function addClientContact(woId: string, inp: { name: string; designation?: string; email?: string; mobile?: string; byEmail?: boolean; byWhatsapp?: boolean }, actorId: string | null, db: Db = pool) {
  const name = inp.name?.trim(), email = inp.email?.trim() || null, mobile = inp.mobile?.trim() || null;
  if (!name) throw new BizError("Enter the client contact's name");
  if (!email && !mobile) throw new BizError("Enter an email or a mobile number");
  if (email && !isEmail(email)) throw new BizError(`Not a valid email address: ${email}`);
  if (mobile && !waNumber(mobile)) throw new BizError(`Not a valid Indian mobile number: ${mobile}`);
  const dup = await one(`select id from wo_client_contact where wo_id=$1 and is_active and (lower(email)=lower($2) or regexp_replace(mobile,'\\D','','g') like '%'||right(regexp_replace($3,'\\D','','g'),10))`, [woId, email ?? "-", mobile ?? "-"], db);
  if (dup) throw new BizError("This contact is already receiving updates for the project");
  const row = await one(`insert into wo_client_contact(wo_id, name, designation, email, mobile, by_email, by_whatsapp, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`,
    [woId, name, inp.designation?.trim() || null, email, mobile, inp.byEmail !== false && !!email, inp.byWhatsapp !== false && !!mobile, actorId], db);
  await db.query(`update task set status='DONE', done_at=now() where entity_id=$1 and auto_key='CLIENT_CONTACT' and status not in ('DONE','CANCELLED')`, [woId]);
  if (actorId) await audit(actorId, "CLIENT_CONTACT_ADD", "work_order", woId, null, { name, email, mobile }, db);
  return row!;
}

export async function setClientContact(contactId: string, inp: { byEmail?: boolean; byWhatsapp?: boolean; active?: boolean }, actorId: string) {
  const ct = await one(`update wo_client_contact set by_email=coalesce($2,by_email) and email is not null, by_whatsapp=coalesce($3,by_whatsapp) and mobile is not null, is_active=coalesce($4,is_active) where id=$1 returning *`,
    [contactId, inp.byEmail ?? null, inp.byWhatsapp ?? null, inp.active ?? null]);
  if (!ct) throw new BizError("Contact not found");
  await audit(actorId, "CLIENT_CONTACT_EDIT", "work_order", ct.wo_id, null, inp);
  return ct;
}

/** Copies the enquiry contact (and the customer's general email) onto a new order */
export async function seedClientContacts(c: Db, woId: string) {
  const r = await one(`select ct.name, ct.designation, ct.email, ct.mobile, cu.email cu_email, cu.name cu_name, cu.phone
      from work_order w join customer cu on cu.id=w.customer_id left join proposal p on p.id=w.proposal_id left join lead l on l.id=p.lead_id left join contact ct on ct.id=l.contact_id where w.id=$1`, [woId], c);
  if (!r) return;
  const add = async (name: string, designation: string | null, email: string | null, mobile: string | null) => {
    const e = email && isEmail(email) ? email : null, m = waNumber(mobile) ? mobile : null;
    if (e || m) await addClientContact(woId, { name, designation: designation ?? undefined, email: e ?? undefined, mobile: m ?? undefined }, null, c).catch(() => null);
  };
  if (r.name) await add(r.name, r.designation, r.email, r.mobile);
  if (r.cu_email && r.cu_email.toLowerCase() !== (r.email ?? "").toLowerCase()) await add(r.cu_name, "Company email", r.cu_email, null);
}

// ---------------- Design submission & client approval ------------------------------------------
export async function submitDesign(woId: string, inp: { title: string; notes?: string; attachmentIds: string[] }, actorId: string) {
  if (!inp.title?.trim()) throw new BizError("Enter what is being submitted (e.g. GA drawing, P&ID, layout)");
  if (!inp.attachmentIds.length) throw new BizError("Attach the drawings / design documents");
  const out = await tx(async (c) => {
    const wo = await one(`select * from work_order where id=$1`, [woId], c);
    if (!wo) throw new BizError("Project not found");
    if (await one(`select 1 from design_submission where wo_id=$1 and status='SUBMITTED'`, [woId], c)) throw new BizError("A submission is already awaiting the client's decision — record that first");
    const rev = Number((await one(`select coalesce(max(rev_no),-1)+1 r from design_submission where wo_id=$1`, [woId], c))!.r);
    const d = await one(`insert into design_submission(wo_id, rev_no, title, notes, attachment_ids, submitted_by) values ($1,$2,$3,$4,$5,$6) returning *`,
      [woId, rev, inp.title.trim(), inp.notes?.trim() || null, inp.attachmentIds, actorId], c);
    await recordStage(c, woId, { stage: "DESIGN_SUBMITTED", title: `Design submitted for your approval — ${inp.title.trim()} (Rev ${rev})`,
      detail: inp.notes?.trim() || `${inp.attachmentIds.length} document(s) attached.`, refEntity: "design_submission", refId: d!.id, attachmentIds: inp.attachmentIds, actorId });
    await audit(actorId, "DESIGN_SUBMIT", "work_order", woId, null, { rev, title: inp.title }, c);
    return d!;
  });
  await flushQuietly(woId);
  return out;
}

export async function decideDesign(designId: string, decision: "APPROVED" | "APPROVED_WITH_COMMENTS" | "RESUBMIT", remarks: string, actorId: string) {
  if (!["APPROVED", "APPROVED_WITH_COMMENTS", "RESUBMIT"].includes(decision)) throw new BizError("Choose the client's decision");
  if (decision !== "APPROVED" && !remarks?.trim()) throw new BizError("Enter the client's comments");
  const out = await tx(async (c) => {
    const d = await one(`update design_submission set status=$2, client_remarks=$3, decided_at=now(), decision_recorded_by=$4 where id=$1 and status='SUBMITTED' returning *`,
      [designId, decision, remarks?.trim() || null, actorId], c);
    if (!d) throw new BizError("Submission not found or already decided");
    const approved = decision !== "RESUBMIT";
    await recordStage(c, d.wo_id, approved
      ? { stage: "DESIGN_APPROVED", title: `Design approved — ${d.title} (Rev ${d.rev_no})`, detail: remarks?.trim() ? `Your comments, noted for execution: ${remarks.trim()}` : "Thank you for approving the drawings.", refEntity: "design_submission", refId: d.id, actorId }
      : { stage: "DESIGN_COMMENTS", title: `Your comments on ${d.title} (Rev ${d.rev_no}) are received`, detail: remarks.trim(), refEntity: "design_submission", refId: d.id, actorId });
    await audit(actorId, "DESIGN_DECISION", "work_order", d.wo_id, null, { rev: d.rev_no, decision, remarks }, c);
    return d;
  });
  await flushQuietly(out.wo_id);
  return out;
}

// ---------------- Dispatch clearance ------------------------------------------------------------
export async function requestDispatchClearance(woId: string, inp: { remarks?: string; inspection?: string; attachmentIds?: string[] }, actorId: string) {
  const out = await tx(async (c) => {
    const wo = await one(`select * from work_order where id=$1`, [woId], c);
    if (!wo) throw new BizError("Project not found");
    if (wo.order_class === "WO") throw new BizError("Service work orders have no material dispatch");
    if (await one(`select 1 from dispatch_clearance where wo_id=$1 and status='PENDING'`, [woId], c)) throw new BizError("A dispatch clearance request is already pending");
    const d = await one(`insert into dispatch_clearance(wo_id, remarks, inspection, attachment_ids, requested_by) values ($1,$2,$3,$4,$5) returning *`,
      [woId, inp.remarks?.trim() || null, inp.inspection?.trim() || null, inp.attachmentIds ?? [], actorId], c);
    await recordStage(c, woId, { stage: "DISPATCH_REQUESTED", detail: [inp.remarks, inp.inspection && `Inspection: ${inp.inspection}`].filter(Boolean).join(" · ") || undefined, refEntity: "dispatch_clearance", refId: d!.id, notifyClient: false, actorId });
    await audit(actorId, "DISPATCH_CLEARANCE_REQUEST", "work_order", woId, null, inp, c);
    return d!;
  });
  return out;
}

/** May this user approve dispatch for the project: its PM, a business head / MD, or anyone with approval rights on orders */
export async function canApproveDispatch(user: { id: string; roleCode: string }, woId: string, canApproveOrders: boolean) {
  if (canApproveOrders || ["MD", "BUSINESS_HEAD", "SUPER_ADMIN"].includes(user.roleCode)) return true;
  return !!(await one(`select 1 from wo_team where wo_id=$1 and employee_id=$2 and team_role='PM'`, [woId, user.id]));
}

export async function decideDispatchClearance(id: string, approve: boolean, inp: { remarks?: string; clientRef?: string }, actorId: string) {
  if (!approve && !inp.remarks?.trim()) throw new BizError("Enter why the dispatch is on hold");
  const out = await tx(async (c) => {
    const d = await one(`update dispatch_clearance set status=$2, decision_remarks=$3, client_ref=$4, decided_by=$5, decided_at=now() where id=$1 and status='PENDING' returning *`,
      [id, approve ? "APPROVED" : "REJECTED", inp.remarks?.trim() || null, inp.clientRef?.trim() || null, actorId], c);
    if (!d) throw new BizError("Request not found or already decided");
    if (d.requested_by === actorId && !(await one(`select 1 from wo_team where wo_id=$1 and employee_id=$2 and team_role='PM'`, [d.wo_id, actorId], c))
      && !(await one(`select 1 from employee e join role r on r.id=e.role_id where e.id=$1 and r.code in ('MD','BUSINESS_HEAD')`, [actorId], c)))
      throw new BizError("The dispatch clearance must be approved by someone other than the requester");
    await recordStage(c, d.wo_id, approve
      ? { stage: "DISPATCH_APPROVED", title: "Material cleared for dispatch", detail: [d.inspection && `Inspection: ${d.inspection}`, inp.clientRef && `Clearance ref: ${inp.clientRef}`, inp.remarks].filter(Boolean).join(" · ") || "Inspection completed and the material is cleared for dispatch.", refEntity: "dispatch_clearance", refId: d.id, attachmentIds: d.attachment_ids, actorId }
      : { stage: "DISPATCH_REJECTED", detail: inp.remarks, refEntity: "dispatch_clearance", refId: d.id, notifyClient: false, actorId });
    await audit(actorId, approve ? "DISPATCH_CLEARANCE_APPROVE" : "DISPATCH_CLEARANCE_REJECT", "work_order", d.wo_id, null, inp, c);
    return d;
  });
  await flushQuietly(out.wo_id);
  return out;
}

/** Dispatch is allowed only once a clearance is approved */
export async function assertDispatchCleared(woId: string, db: Db = pool) {
  if (!(await one(`select 1 from dispatch_clearance where wo_id=$1 and status='APPROVED'`, [woId], db)))
    throw new BizError("Dispatch clearance is not approved yet for this project — request it on the project's Stages & client updates tab");
}

export async function journeyData(woId: string, db: Db = pool) {
  const [events, msgs, contacts, designs, clearances] = await Promise.all([
    q(`select ev.*, e.name by_name from wo_stage_event ev left join employee e on e.id=ev.created_by where ev.wo_id=$1 order by ev.created_at desc`, [woId], db),
    q(`select * from client_message where wo_id=$1 order by created_at`, [woId], db),
    q(`select * from wo_client_contact where wo_id=$1 order by is_active desc, created_at`, [woId], db),
    q(`select d.*, e.name by_name from design_submission d left join employee e on e.id=d.submitted_by where wo_id=$1 order by rev_no desc`, [woId], db),
    q(`select d.*, a.name requested_name, b.name decided_name from dispatch_clearance d left join employee a on a.id=d.requested_by left join employee b on b.id=d.decided_by where wo_id=$1 order by requested_at desc`, [woId], db),
  ]);
  return { events, msgs, contacts, designs, clearances };
}
