"use server";
import { revalidatePath } from "next/cache";
import { requireUser, can, Forbidden } from "@/lib/auth";
import { one } from "@/lib/db";
import { safe, s } from "@/lib/action";
import { loadWo } from "@/lib/access";
import { saveUploads } from "@/lib/attachments";
import { BizError } from "@/lib/workflow";
import { flushClientMessages } from "@/lib/journey";
import * as ST from "@/lib/stages";

const files = (fd: FormData, k = "files") => fd.getAll(k).filter((f): f is File => typeof f !== "string" && f.size > 0);
const done = (woId: string) => { revalidatePath(`/work-orders/${woId}`); revalidatePath("/me"); revalidatePath("/dispatch"); };

export async function clientContactAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    const wo = await loadWo(u, s(fd, "wo_id"), "edit");
    await ST.addClientContact(wo.id, { name: s(fd, "name"), designation: s(fd, "designation"), email: s(fd, "email"), mobile: s(fd, "mobile"), byEmail: fd.get("by_email") !== null, byWhatsapp: fd.get("by_whatsapp") !== null }, u.id);
    done(wo.id);
    return { ok: true, message: "Contact added — they will receive every project update" };
  });
}

export async function clientContactToggleAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    const ct = await one(`select * from wo_client_contact where id=$1`, [s(fd, "id")]);
    if (!ct) throw new BizError("Contact not found");
    await loadWo(u, ct.wo_id, "edit");
    const f = s(fd, "field"), v = s(fd, "value") === "1";
    await ST.setClientContact(ct.id, f === "email" ? { byEmail: v } : f === "whatsapp" ? { byWhatsapp: v } : { active: v }, u.id);
    done(ct.wo_id);
    return { ok: true, message: "Updated" };
  });
}

export async function designSubmitAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    const wo = await loadWo(u, s(fd, "wo_id"), "edit");
    const att = await saveUploads(files(fd), { entity: "work_order", entityId: wo.id, folder: "04 Drawings", userId: u.id, docType: "DESIGN_SUBMISSION" });
    const d = await ST.submitDesign(wo.id, { title: s(fd, "title"), notes: s(fd, "notes"), attachmentIds: att.map((a) => a.id) }, u.id);
    done(wo.id);
    return { ok: true, message: `Rev ${d.rev_no} sent to the client for approval` };
  });
}

export async function designDecisionAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    const d = await one(`select wo_id from design_submission where id=$1`, [s(fd, "id")]);
    if (!d) throw new BizError("Submission not found");
    await loadWo(u, d.wo_id, "edit");
    await ST.decideDesign(s(fd, "id"), s(fd, "decision") as any, s(fd, "remarks"), u.id);
    done(d.wo_id);
    return { ok: true, message: "Client decision recorded and shared" };
  });
}

export async function dispatchClearanceRequestAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    const woId = s(fd, "wo_id");
    if (!can(u, "inspection", "create")) await loadWo(u, woId, "edit"); else await loadWo(u, woId);
    const att = await saveUploads(files(fd), { entity: "work_order", entityId: woId, folder: "07 Inspection & Test Certificates", userId: u.id, docType: "DISPATCH_CLEARANCE" });
    await ST.requestDispatchClearance(woId, { remarks: s(fd, "remarks"), inspection: s(fd, "inspection"), attachmentIds: att.map((a) => a.id) }, u.id);
    done(woId);
    return { ok: true, message: "Dispatch clearance requested — the project manager has a task to approve it" };
  });
}

export async function dispatchClearanceDecideAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    const d = await one(`select wo_id from dispatch_clearance where id=$1`, [s(fd, "id")]);
    if (!d) throw new BizError("Request not found");
    await loadWo(u, d.wo_id);
    if (!(await ST.canApproveDispatch(u, d.wo_id, can(u, "work_orders", "approve") === "company"))) throw new Forbidden("Only the project manager, a business head or the MD can approve dispatch");
    const approve = s(fd, "decision") === "APPROVE";
    await ST.decideDispatchClearance(s(fd, "id"), approve, { remarks: s(fd, "remarks"), clientRef: s(fd, "client_ref") }, u.id);
    done(d.wo_id);
    return { ok: true, message: approve ? "Dispatch approved — client informed, dispatch in-charge has a task" : "Dispatch put on hold" };
  });
}

export async function retryClientMessagesAction(_: any, fd: FormData) {
  const u = await requireUser();
  return safe(async () => {
    const wo = await loadWo(u, s(fd, "wo_id"), "edit");
    const r = await flushClientMessages(wo.id, { retryFailed: true });
    done(wo.id);
    return r.failed ? { ok: false, error: `${r.sent} sent, ${r.failed} still failing — check the error shown on each message` } : { ok: true, message: `${r.sent} message(s) sent` };
  });
}
