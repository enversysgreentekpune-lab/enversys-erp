// Project journey: client email + WhatsApp at every stage, design approval, dispatch clearance gate, stage tasks.
import { describe, it, expect, afterAll } from "vitest";
import { pool, one, q } from "@/lib/db";
import * as ST from "@/lib/stages";
import * as IC from "@/lib/ic";
import { createDispatch } from "@/lib/ops";
import { flushClientMessages, journeyFor, reachedStages, clientText } from "@/lib/journey";
import { waNumber } from "@/lib/whatsapp";
import { saveAttachment } from "@/lib/attachments";

afterAll(() => pool.end());
const emp = (mobile: string) => one(`select * from employee where mobile=$1`, [mobile]);
const openTasks = (woId: string, key: string) => q(`select * from task where entity_id=$1 and auto_key=$2 and status not in ('DONE','CANCELLED')`, [woId, key]);
const msgsFor = (eventId: string) => q(`select * from client_message where event_id=$1`, [eventId]);

describe("client updates at every stage", () => {
  it("every order accepted from a PO has a 'PO accepted' update sent to the client on email and WhatsApp", async () => {
    const rows = await q(`select w.id, e.id ev from work_order w join wo_stage_event e on e.wo_id=w.id and e.stage='PO_ACCEPTED'`);
    expect(rows.length).toBeGreaterThanOrEqual(5);
    for (const r of rows) {
      const m = await msgsFor(r.ev);
      expect(m.map((x) => x.channel).sort()).toEqual(expect.arrayContaining(["EMAIL", "WHATSAPP"]));
      expect(m.every((x) => x.status === "SENT")).toBe(true);
    }
  });
  it("client messages never carry internal cost or margin figures", async () => {
    const leaks = await q(`select body from client_message where body ~* '(margin|budget|cost sheet|actual cost)'`);
    expect(leaks).toHaveLength(0);
  });
  it("a WhatsApp number must be a valid Indian mobile", () => {
    expect(waNumber("98220 12345")).toBe("919822012345");
    expect(waNumber("+91 98220-12345")).toBe("919822012345");
    expect(waNumber("020 2765 1234")).toBeNull();
  });
  it("contacts are validated and not duplicated", async () => {
    const w = await one(`select id from work_order order by wo_no limit 1`);
    await expect(ST.addClientContact(w.id, { name: "X" }, null)).rejects.toThrow(/email or a mobile/);
    await expect(ST.addClientContact(w.id, { name: "X", email: "bad" }, null)).rejects.toThrow(/valid email/);
    const c = await ST.addClientContact(w.id, { name: "Plant head", email: "plant.head@client.example", mobile: "9822055501" }, null);
    await expect(ST.addClientContact(w.id, { name: "Again", mobile: "+91 98220 55501" }, null)).rejects.toThrow(/already/);
    expect(c.by_email && c.by_whatsapp).toBe(true);
  });
  it("the stage tracker counts later I&C stages as passing the earlier ones", () => {
    const j = journeyFor("PO", "PROJECT");
    expect(j).toEqual(expect.arrayContaining(["PO_ACCEPTED", "DESIGN_APPROVED", "DISPATCH_APPROVED", "IC_COMMISSIONING", "COMPLETED"]));
    const r = reachedStages(j, [{ stage: "PO_ACCEPTED" }, { stage: "IC_TRIAL_RUN" }]);
    expect(r.has("IC_ERECTION") && r.has("IC_COMMISSIONING") && r.has("DELIVERED")).toBe(true);
    expect(r.has("IC_PERFORMANCE_TEST")).toBe(false);
    expect(journeyFor("WO", "OM")).toEqual(["PO_ACCEPTED", "TEAM_ASSIGNED", "COMPLETED"]);
    expect(clientText({}, { stage: "DISPATCHED", title: "Material dispatched", detail: "Vehicle MH12" }, { name: "Kiran", mobile: "9800000012" })).toMatch(/Next: delivery at site.*Kiran \(9800000012\)/);
  });
});

describe("design submission and client approval", () => {
  it("drawings go to the client with the files; comments open a revision task; approval opens purchase / fabrication tasks", async () => {
    const pm = await emp("9800000012");
    const w = await one(`select w.* from work_order w where w.wo_type in ('PROJECT','MANUFACTURING') and w.status not in ('CLOSED','COMPLETED')
        and not exists (select 1 from design_submission d where d.wo_id=w.id and d.status='SUBMITTED') order by w.wo_no limit 1`);
    await expect(ST.submitDesign(w.id, { title: "Layout", attachmentIds: [] }, pm.id)).rejects.toThrow(/Attach/);
    const a = await saveAttachment({ entity: "work_order", entityId: w.id, fileName: "layout-r9.pdf", buf: Buffer.from("%PDF-1.4"), folder: "04 Drawings", userId: pm.id });
    const d = await ST.submitDesign(w.id, { title: "Layout", attachmentIds: [a.id] }, pm.id);
    await expect(ST.submitDesign(w.id, { title: "Layout", attachmentIds: [a.id] }, pm.id)).rejects.toThrow(/awaiting/);
    const ev = await one(`select * from wo_stage_event where ref_id=$1 and stage='DESIGN_SUBMITTED'`, [d.id]);
    expect(ev.attachment_ids).toEqual([a.id]);
    const mail = await one(`select em.* from client_message m join email_message em on em.id::text=m.provider_ref where m.event_id=$1 and m.channel='EMAIL' limit 1`, [ev.id]);
    expect(mail.attachment_ids).toEqual([a.id]);
    expect(await openTasks(w.id, "DESIGN_FOLLOWUP")).not.toHaveLength(0);
    await expect(ST.decideDesign(d.id, "RESUBMIT", "", pm.id)).rejects.toThrow(/comments/);
    await ST.decideDesign(d.id, "RESUBMIT", "Change nozzle orientation", pm.id);
    expect(await openTasks(w.id, "DESIGN_REVISE")).not.toHaveLength(0);
    const d2 = await ST.submitDesign(w.id, { title: "Layout", attachmentIds: [a.id] }, pm.id);
    expect(d2.rev_no).toBe(d.rev_no + 1);
    expect(await openTasks(w.id, "DESIGN_REVISE")).toHaveLength(0);
    await ST.decideDesign(d2.id, "APPROVED", "", pm.id);
    expect(await openTasks(w.id, "DESIGN_FOLLOWUP")).toHaveLength(0);
    expect(await openTasks(w.id, "PO_RELEASE")).not.toHaveLength(0);
  });
});

describe("dispatch clearance", () => {
  it("material cannot be dispatched until the clearance is approved; approval informs the client and tasks the dispatch in-charge", async () => {
    const pm = await emp("9800000012"), disp = await emp("9800000043");
    const w = await one(`select w.* from work_order w where w.order_class<>'WO' and w.status not in ('CLOSED','COMPLETED')
        and not exists (select 1 from dispatch_clearance d where d.wo_id=w.id and d.status in ('APPROVED','PENDING')) and exists (select 1 from wo_spec_line s where s.wo_id=w.id) order by w.wo_no limit 1`);
    const line = await one(`select * from wo_spec_line where wo_id=$1 order by sl limit 1`, [w.id]);
    await expect(createDispatch(w.id, { lines: [{ specLineId: line.id, qty: 1 }], vehicleNo: "MH12 AB 1" }, disp.id)).rejects.toThrow(/clearance/);
    const r = await ST.requestDispatchClearance(w.id, { inspection: "Hydro test OK" }, disp.id);
    await expect(ST.requestDispatchClearance(w.id, {}, disp.id)).rejects.toThrow(/pending/);
    const req = await one(`select * from wo_stage_event where ref_id=$1 and stage='DISPATCH_REQUESTED'`, [r.id]);
    expect(req.notify_client).toBe(false);
    expect(await msgsFor(req.id)).toHaveLength(0);
    expect((await openTasks(w.id, "DISPATCH_APPROVE")).length).toBeGreaterThan(0);
    await expect(ST.decideDispatchClearance(r.id, false, {}, pm.id)).rejects.toThrow(/why/);
    await expect(ST.decideDispatchClearance(r.id, true, {}, disp.id)).rejects.toThrow(/other than the requester/);
    expect(await ST.canApproveDispatch({ id: disp.id, roleCode: "DISPATCH_INCHARGE" }, w.id, false)).toBe(false);
    await ST.decideDispatchClearance(r.id, true, { clientRef: "TPI-77" }, pm.id);
    const ok = await one(`select * from wo_stage_event where ref_id=$1 and stage='DISPATCH_APPROVED'`, [r.id]);
    expect((await msgsFor(ok.id)).length).toBeGreaterThan(0);
    expect((await openTasks(w.id, "DISPATCH_DO")).map((t) => t.assigned_to)).toContain(disp.id);
    const d = await createDispatch(w.id, { lines: [{ specLineId: line.id, qty: 1 }], vehicleNo: "MH12 AB 1", transporter: "Test Roadlines" }, disp.id);
    const ev = await one(`select * from wo_stage_event where ref_id=$1 and stage='DISPATCHED'`, [d.id]);
    const html = (await one(`select em.body from client_message m join email_message em on em.id::text=m.provider_ref where m.event_id=$1 and m.channel='EMAIL' limit 1`, [ev.id]))?.body;
    if (html) expect(html).toMatch(/&#10004;<br>Dispatched/); // the email's tracker ticks the stage it announces
    expect(ev.detail).toMatch(/MH12 AB 1.*Test Roadlines/);
    expect((await msgsFor(ev.id)).every((m) => m.status === "SENT")).toBe(true);
    expect(await openTasks(w.id, "DISPATCH_DO")).toHaveLength(0);
    expect((await openTasks(w.id, "IC_START")).length).toBeGreaterThan(0);
  });
});

describe("I&C stages reach the client and move the site tasks along", () => {
  it("a new stage sends an update and opens the next stage task; repeat updates at the same stage are shared only on request", async () => {
    const pm = await emp("9800000012");
    const ic = await one(`select ic.* from ic_project ic where ic.status in ('NOT_STARTED','IN_PROGRESS') order by ic.pct limit 1`);
    const before = Number((await one(`select count(*) n from wo_stage_event where wo_id=$1`, [ic.wo_id])).n);
    await IC.addIcUpdate(ic.id, { stage: "PIPING_ELECTRICAL", pct: 60, activity: "Piping hook-up done" }, pm.id);
    const ev = await one(`select * from wo_stage_event where wo_id=$1 and stage='IC_PIPING_ELECTRICAL'`, [ic.wo_id]);
    expect(ev.detail).toMatch(/Piping hook-up done/);
    expect((await openTasks(ic.wo_id, "IC_NEXT"))[0].title).toMatch(/pre-commissioning/i);
    await IC.addIcUpdate(ic.id, { stage: "PIPING_ELECTRICAL", pct: 65, activity: "Cable tray laid" }, pm.id);
    expect(Number((await one(`select count(*) n from wo_stage_event where wo_id=$1`, [ic.wo_id])).n)).toBe(before + 1);
    await IC.addIcUpdate(ic.id, { stage: "PIPING_ELECTRICAL", pct: 70, activity: "Panel termination", shareWithClient: true }, pm.id);
    expect(await one(`select 1 from wo_stage_event where wo_id=$1 and stage='IC_PROGRESS'`, [ic.wo_id])).toBeTruthy();
  });
  it("a failed delivery is kept for retry and does not undo the stage", async () => {
    const w = await one(`select id from work_order order by wo_no limit 1`);
    const ev = await one(`insert into wo_stage_event(wo_id, stage, title) values ($1,'IC_PROGRESS','Test') returning id`, [w.id]);
    const m = await one(`insert into client_message(wo_id, event_id, channel, to_addr, body) values ($1,$2,'WHATSAPP','12345','x') returning id`, [w.id, ev.id]);
    const r = await flushClientMessages(w.id, { ids: [m.id] });
    expect(r.failed).toBe(1);
    const row = await one(`select * from client_message where id=$1`, [m.id]);
    expect(row.status).toBe("FAILED");
    expect(row.error).toMatch(/valid mobile/);
  });
});
