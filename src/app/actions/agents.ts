"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireUser, need, can, Forbidden } from "@/lib/auth";
import { one, pool } from "@/lib/db";
import { safe, s, n, opt } from "@/lib/action";
import { loadLead } from "@/lib/access";
import { BizError } from "@/lib/workflow";
import { previewImport, commitImport } from "@/lib/leadImport";
import { startFollowup, setAgentStatus, sendFollowup, handleLeadReply, runFollowups } from "@/lib/leadAgent";
import * as R from "@/lib/rfq";

// ---------- enquiries ----------
export async function importPreviewAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "leads", "create");
    const f = fd.get("file");
    if (!(f instanceof File) || !f.size) throw new BizError("Choose an Excel or CSV file");
    if (f.size > 5 * 1024 * 1024) throw new BizError("The file is larger than 5 MB");
    const r = await previewImport(f.name, Buffer.from(await f.arrayBuffer()), s(fd, "start_followup") === "1", u.id);
    return { ok: true, redirect: `/leads/import?id=${r.id}` };
  });
}
export async function importCommitAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "leads", "create");
    const assigned = s(fd, "assigned_to") || u.id;
    if (assigned !== u.id && !can(u, "leads", "approve")) throw new BizError("Only a sales manager can assign imported leads to someone else");
    const r = await commitImport(s(fd, "id"), { assignedTo: assigned, verticalId: opt(fd, "vertical_id") }, u.id);
    revalidatePath("/leads");
    redirect(`/leads/agent?created=${r.created}`);
  });
}
export async function importCancelAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "leads", "create");
    await pool.query(`update lead_import set status='CANCELLED' where id=$1 and status='PREVIEW' and created_by=$2`, [s(fd, "id"), u.id]);
    redirect("/leads/import");
  });
}

export async function followupAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    const lead = await loadLead(u, s(fd, "lead_id"), "edit");
    const op = s(fd, "op");
    if (op === "start") await startFollowup(lead.id, u.id);
    else if (op === "pause") await setAgentStatus(lead.id, "PAUSED", u.id);
    else if (op === "stop") await setAgentStatus(lead.id, "DONE", u.id);
    else if (op === "send") {
      const a = await one(`select status from lead_agent where lead_id=$1`, [lead.id]);
      if (a?.status !== "ACTIVE") await startFollowup(lead.id, u.id);
      const r = await sendFollowup(lead.id);
      revalidatePath(`/leads/${lead.id}`);
      return { ok: true, message: r.sent ? `Follow-up sent (${r.sent} message${r.sent > 1 ? "s" : ""})` : "Nothing could be sent — check the contact's email and mobile" };
    } else throw new BizError("Unknown action");
    revalidatePath(`/leads/${lead.id}`);
  });
}
export async function leadReplyAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    const lead = await loadLead(u, s(fd, "lead_id"), "edit");
    const r = await handleLeadReply(lead.id, s(fd, "channel") === "EMAIL" ? "EMAIL" : "WHATSAPP", s(fd, "text"), { actorId: u.id });
    revalidatePath(`/leads/${lead.id}`);
    return { ok: true, message: `Read as: ${r.summary}` };
  });
}
export async function runFollowupsAction() {
  const u = await requireUser();
  return safe(async () => {
    if (!can(u, "leads", "approve")) throw new Forbidden();
    const r: any = await runFollowups();
    revalidatePath("/leads/agent");
    return { ok: true, message: r.skipped ? `Not sent: ${r.skipped}` : `${r.due} due, ${r.sent} messages sent` };
  });
}

// ---------- purchase ----------
const ids = (fd: FormData, k: string) => fd.getAll(k).map(String).filter(Boolean);

export async function rfqCreateAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "purchase", "create");
    const r = await R.createRfq({ woId: s(fd, "wo_id"), prId: opt(fd, "pr_id"), prLineIds: ids(fd, "line_id"), vendorIds: ids(fd, "vendor_id"), dueDate: s(fd, "due_date"),
      notes: s(fd, "notes"), deliveryPlace: s(fd, "delivery_place"), title: s(fd, "title") }, u.id);
    return { ok: true, redirect: `/purchase/rfq/${r.id}` };
  });
}
export async function rfqInviteAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "purchase", "create");
    const rfqId = s(fd, "rfq_id");
    const add = ids(fd, "vendor_id");
    if (add.length) {
      await R.addRfqVendors(rfqId, add);
    }
    const r = await R.inviteVendors(rfqId, u.id, add.length ? { vendorIds: add } : { reminder: s(fd, "op") === "remind" });
    revalidatePath(`/purchase/rfq/${rfqId}`);
    return { ok: true, message: `${r.sent} messages sent to ${r.vendors} supplier(s)` };
  });
}
export async function rfqQuoteAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "purchase", "create");
    const rfqId = s(fd, "rfq_id");
    await R.saveManualQuote(rfqId, s(fd, "vendor_id"), quoteFromForm(fd), u.id);
    revalidatePath(`/purchase/rfq/${rfqId}`);
    return { ok: true, message: "Quotation saved" };
  });
}
export async function rfqRecommendAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "purchase", "view");
    const r = await R.recommend(s(fd, "rfq_id"), u.id);
    revalidatePath(`/purchase/rfq/${s(fd, "rfq_id")}`);
    return { ok: true, message: `Recommended: ${r.vendor}` };
  });
}
export async function rfqAwardAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "purchase", "create");
    const po = await R.awardQuote(s(fd, "rfq_id"), s(fd, "quote_id"), u.id);
    redirect(`/purchase/${po.id}`);
  });
}
export async function rfqStatusAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "purchase", "edit");
    const st = s(fd, "status");
    if (!["CLOSED", "CANCELLED", "OPEN"].includes(st)) throw new BizError("Unknown status");
    await pool.query(`update rfq set status=$2 where id=$1 and status <> 'AWARDED'`, [s(fd, "rfq_id"), st]);
    revalidatePath(`/purchase/rfq/${s(fd, "rfq_id")}`);
  });
}
export async function supplierSearchAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "purchase", "create");
    const r = await R.discoverSuppliers(s(fd, "rfq_id"), u.id);
    revalidatePath(`/purchase/rfq/${s(fd, "rfq_id")}`);
    return { ok: true, message: `${r.length} suppliers found — check them before adding` };
  });
}
export async function addVendorAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "purchase", "create");
    const v = await R.addDiscoveredVendor({ name: s(fd, "name"), city: opt(fd, "city"), website: opt(fd, "website"), email: opt(fd, "email"), phone: opt(fd, "phone"), categories: ids(fd, "category") }, u.id);
    revalidatePath("/purchase");
    return { ok: true, message: `${v.name} added — a purchase manager must approve it before it can be sent RFQs` };
  });
}
export async function vendorUpdateAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    need(u, "purchase", "edit");
    const id = s(fd, "vendor_id");
    if (s(fd, "op") === "approve") {
      if (!["PURCHASE_MANAGER", "MD", "SUPER_ADMIN", "BUSINESS_HEAD"].includes(u.roleCode)) throw new BizError("Only a purchase manager can approve a new supplier");
      await R.approveVendor(id, u.id);
    } else await pool.query(`update vendor set categories=$2, city=$3 where id=$1`, [id, ids(fd, "category").filter((c) => c in R.VENDOR_CATEGORIES), opt(fd, "city")]);
    revalidatePath("/purchase");
  });
}

function quoteFromForm(fd: FormData): R.QuoteIn {
  const lines = ids(fd, "rfq_line_id").map((id) => {
    const rate = s(fd, `rate_${id}`);
    return { rfqLineId: id, rate: rate === "" ? null : Number(rate.replace(/,/g, "")), gstPct: s(fd, `gst_${id}`) === "" ? 18 : n(fd, `gst_${id}`), make: s(fd, `make_${id}`), deliveryDays: s(fd, `days_${id}`) ? n(fd, `days_${id}`) : null, remarks: s(fd, `remarks_${id}`) };
  });
  for (const l of lines) if (l.rate != null && !Number.isFinite(l.rate)) throw new BizError("Enter rates as numbers");
  return { quoteRef: s(fd, "quote_ref"), quoteDate: opt(fd, "quote_date") ?? undefined, validityDays: n(fd, "validity_days") || undefined, deliveryDays: n(fd, "delivery_days") || undefined,
    paymentTerms: s(fd, "payment_terms"), freight: n(fd, "freight"), freightBasis: s(fd, "freight_basis"), packing: n(fd, "packing"), warrantyMonths: n(fd, "warranty_months") || null,
    remarks: s(fd, "remarks"), submittedBy: s(fd, "submitted_by"), lines };
}

// ---------- public supplier form (no login; the private link is the key) ----------
export async function publicQuoteAction(_: any, fd: FormData) {
  return safe(async () => {
    const token = s(fd, "token");
    if (s(fd, "op") === "decline") { await R.declineByToken(token, s(fd, "decline_reason")); return { ok: true, message: "Thank you — we have noted that you will not quote." }; }
    const files = await Promise.all((fd.getAll("files") as File[]).filter((f) => f instanceof File && f.size > 0).map(async (f) => ({ name: f.name.slice(0, 120), buf: Buffer.from(await f.arrayBuffer()) })));
    await R.submitQuoteByToken(token, quoteFromForm(fd), files);
    return { ok: true, message: "Thank you — your quotation is submitted. You can revise it on this page until the due date." };
  });
}
