// AI agents (phase 1). AI is off in tests (no ANTHROPIC_API_KEY), so the built-in rules are exercised.
import { describe, it, expect, afterAll } from "vitest";
import ExcelJS from "exceljs";
import { pool, one, q } from "@/lib/db";
import { parseImport, previewImport, commitImport, importTemplate } from "@/lib/leadImport";
import { readReplyByRules, handleLeadReply, startFollowup, sendFollowup, inSendWindow, nextWindow } from "@/lib/leadAgent";
import * as R from "@/lib/rfq";
import { submitPoForApproval } from "@/lib/workflow";

afterAll(() => pool.end());
const emp = (mobile: string) => one(`select * from employee where mobile=$1`, [mobile]);
async function sheet(rows: string[][]) {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("x");
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe("enquiry import", () => {
  it("maps common column names, flags errors and duplicates (in the ERP and within the file)", async () => {
    const buf = await sheet([["Organisation", "Contact Person", "Phone", "E-mail", "Location", "Product"],
      ["Acme Foods", "Raj", "98220 77001", "raj@acme.example", "Pune", "ETP"],
      ["Acme Foods", "Raj", "+91 9822077001", "", "Pune", "ETP"],
      ["", "", "9822077002", "", "", ""],
      ["Beta Hotels", "Ina", "", "", "", "STP"],
      ["Gamma Steel", "Om", "9881012001", "", "", "WTP"]]);
    const rows = await parseImport("list.xlsx", buf);
    expect(rows.map((r) => r.status)).toEqual(["OK", "DUPLICATE", "ERROR", "ERROR", "DUPLICATE"]);
    expect(rows[0]).toMatchObject({ company: "Acme Foods", name: "Raj", city: "Pune", requirement: "ETP" });
    expect(rows[4].issues.join()).toMatch(/already in the ERP/);
  });
  it("reads CSV too, and the downloadable template parses cleanly", async () => {
    const rows = await parseImport("a.csv", Buffer.from(`Company,Mobile,Email\n"Delta, Pvt Ltd",9822077101,\n`));
    expect(rows[0]).toMatchObject({ company: "Delta, Pvt Ltd", status: "OK" });
    const t = await parseImport("t.xlsx", await importTemplate());
    expect(t[0].status).toBe("OK");
  });
  it("creates customers, contacts and leads and starts the follow-up agent", async () => {
    const se = await emp("9800000007");
    const imp = await previewImport("x.xlsx", await sheet([["Company", "Mobile", "Email", "Requirement", "Capacity"], ["Zeta Tanks Ltd", "9822077201", "z@zeta.example", "SS storage tanks", "2 x 50 KL"]]), true, se.id);
    const r = await commitImport(imp.id, { assignedTo: se.id }, se.id);
    expect(r.created).toBe(1);
    const l = await one(`select l.*, v.code vcode, a.status agent from lead l join vertical v on v.id=l.vertical_id join lead_agent a on a.lead_id=l.id where l.id=$1`, [r.leadIds[0]]);
    expect(l).toMatchObject({ source: "EXCEL_IMPORT", vcode: "MFG", agent: "ACTIVE" });
    await expect(commitImport(imp.id, { assignedTo: se.id }, se.id)).rejects.toThrow(/already/);
  });
});

describe("follow-up agent", () => {
  it("only messages Mon–Sat 09:00–19:00 India time", () => {
    expect(inSendWindow(new Date("2027-01-04T05:00:00Z"))).toBe(true);   // Mon 10:30 IST
    expect(inSendWindow(new Date("2027-01-03T05:00:00Z"))).toBe(false);  // Sunday
    expect(inSendWindow(new Date("2027-01-04T14:00:00Z"))).toBe(false);  // Mon 19:30 IST
    expect(inSendWindow(nextWindow(new Date("2027-01-03T05:00:00Z")))).toBe(true);
  });
  it("reads replies by rules when AI is off", () => {
    expect(readReplyByRules("STOP").intent).toBe("OPT_OUT");
    expect(readReplyByRules("Please don't message me again").intent).toBe("OPT_OUT");
    expect(readReplyByRules("We have no requirement right now, already placed order").intent).toBe("NOT_INTERESTED");
    expect(readReplyByRules("Send your quotation for 60 KLD STP").capacity).toBe("60 KLD");
    const later = readReplyByRules("Maybe in 3 months");
    expect(later.intent).toBe("NOT_NOW");
    expect(new Date(later.follow_up_on!).getTime()).toBeGreaterThan(Date.now() + 80 * 86400000);
  });
  it("an interested reply hands the lead to sales with a task; STOP opts the contact out for good", async () => {
    const lead = await one(`select l.* from lead l join lead_agent a on a.lead_id=l.id where a.status='ACTIVE' order by l.enquiry_no limit 1`);
    const r = await handleLeadReply(lead.id, "WHATSAPP", "Yes please quote for a 75 KLD ETP, site at Ranjangaon");
    expect(r.status).toBe("HANDED_OVER");
    expect(await one(`select 1 from task where entity_id=$1 and title like 'Client replied%' and status not in ('DONE','CANCELLED')`, [lead.id])).toBeTruthy();
    expect((await one(`select scope from lead where id=$1`, [lead.id])).scope).toMatch(/75 KLD/);
    await handleLeadReply(lead.id, "WHATSAPP", "stop");
    expect((await one(`select opted_out from contact where id=$1`, [lead.contact_id])).opted_out).toBe(true);
    await expect(startFollowup(lead.id, null)).rejects.toThrow(/not to be contacted/);
    expect((await sendFollowup(lead.id)).sent).toBe(0);
  });
  it("messages never contain prices and always carry the opt-out line", async () => {
    const out = await q(`select body from lead_message where direction='OUT'`);
    expect(out.length).toBeGreaterThan(5);
    for (const m of out) { expect(m.body).toMatch(/Reply STOP/); expect(m.body).not.toMatch(/₹|Rs\.?\s?\d|INR/); }
  });
});

describe("purchase agent", () => {
  it("suggests suppliers who deal in the items or supplied them before", async () => {
    const s = await R.suggestVendors([{ description: "Butterfly valve DN100" }, { description: "SS 304 flange DN100" }]);
    expect(s[0].covers).toBe(2);
    expect(s.map((v) => v.name)).toEqual(expect.arrayContaining(["Shree Valves & Fittings", "Jindal Stainless Traders"]));
    expect(R.parsePayment("50% advance, balance against delivery")).toEqual({ creditDays: null, advancePct: 50 });
    expect(R.parsePayment("45 days credit")).toEqual({ creditDays: 45, advancePct: 0 });
  });
  it("suppliers found online cannot be sent an RFQ until a purchase manager approves them", async () => {
    const wo = await one(`select id from work_order where wo_no like '%0001'`);
    const v = await one(`select id from vendor where not approved limit 1`);
    await expect(R.createRfq({ woId: wo.id, lines: [{ description: "Gate valve", qty: 1, uom: "NOS" }], vendorIds: [v.id], dueDate: new Date().toISOString().slice(0, 10) }, null as any)).rejects.toThrow(/Approve/);
  });
  it("the supplier's link never shows our budget, and quotes are refused once the RFQ is closed", async () => {
    const rv = await one(`select rv.token, rv.rfq_id from rfq_vendor rv join rfq r on r.id=rv.rfq_id where r.status='OPEN' limit 1`);
    const ctx = (await R.rfqByToken(rv.token))!;
    expect(ctx.lines.length).toBeGreaterThan(0);
    for (const l of ctx.lines) expect(l).not.toHaveProperty("budget_rate");
    expect(await R.rfqByToken("x".repeat(32))).toBeNull();
    await pool.query(`update rfq set status='CLOSED' where id=$1`, [rv.rfq_id]);
    await expect(R.submitQuoteByToken(rv.token, { lines: [{ rfqLineId: ctx.lines[0].id, rate: 10 }] }, [])).rejects.toThrow(/closed/);
    await pool.query(`update rfq set status='OPEN' where id=$1`, [rv.rfq_id]);
  });
  it("a partial offer is not recommended over a complete one just because its total is smaller", async () => {
    const r = await one(`select * from rfq where title='Valves & flanges'`);
    const cmp = await R.compareQuotes(r.id);
    expect(cmp.best!.vendor).toBe("Shree Valves & Fittings");
    const partial = cmp.rows.find((x) => x.vendor === "Jindal Stainless Traders")!;
    expect(partial.flags.join()).toMatch(/quoted 1 of 2/);
    expect(cmp.matrix.find((m) => /flange/i.test(m.line.description))!.lowestQuoteId).toBe(partial.quoteId);
  });
  it("an emailed quotation is matched to the supplier and RFQ; without AI it waits for the buyer, who enters the rates", async () => {
    const r = await one(`select * from rfq where title='Valves & flanges'`);
    const v = await one(`select * from vendor where code='V007'`);
    const qt = await one(`select * from vendor_quote where rfq_id=$1 and vendor_id=$2 and status<>'SUPERSEDED'`, [r.id, v.id]);
    expect(qt).toMatchObject({ source: "EMAIL", status: "NEEDS_REVIEW" });
    expect(qt.attachment_ids).toHaveLength(1);
    const lines = await q(`select * from rfq_line where rfq_id=$1 order by sl`, [r.id]);
    await R.saveManualQuote(r.id, v.id, { deliveryDays: 14, paymentTerms: "45 days", lines: lines.map((l) => ({ rfqLineId: l.id, rate: /valve/i.test(l.description) ? 12900 : 2150 })) }, null as any);
    const now = await one(`select * from vendor_quote where rfq_id=$1 and vendor_id=$2 and status<>'SUPERSEDED'`, [r.id, v.id]);
    expect(now).toMatchObject({ status: "RECEIVED", source: "EMAIL", credit_days: 45 });
    expect(now.attachment_ids).toEqual(qt.attachment_ids);
    const unknown: any = await R.handlePurchaseEmail({ from: "someone@unknown.example", to: "purchase@enversys.com", subject: "Our catalogue", attachments: [] });
    expect(unknown.matched).toBe(false);
  });
  it("awarding creates a draft PO with full conditions, takes the items out of auto-drafted POs, and passes material control", async () => {
    const pm = await emp("9800000010");
    const r = await one(`select * from rfq where title='Valves & flanges'`);
    await R.recommend(r.id, pm.id);
    const rec = (await one(`select recommendation from rfq where id=$1`, [r.id])).recommendation;
    const po = await R.awardQuote(r.id, rec.quoteId, pm.id);
    expect(po.terms).toMatch(/Liquidated damages/);
    expect(po.terms).toMatch(/Jurisdiction/);
    expect(po.rfq_id).toBe(r.id);
    const dupes = await q(`select pl.* from po_line pl join purchase_order p on p.id=pl.po_id where p.wo_id=$1 and p.status='DRAFT' and p.id<>$2 and (pl.description ilike '%valve%' or pl.description ilike '%flange%')`, [r.wo_id, po.id]);
    expect(dupes).toHaveLength(0);
    await expect(R.awardQuote(r.id, rec.quoteId, pm.id)).rejects.toThrow(/already/);
    await submitPoForApproval(po.id, pm.id);
    expect((await one(`select status from purchase_order where id=$1`, [po.id])).status).toBe("PENDING_APPROVAL");
  });
});
