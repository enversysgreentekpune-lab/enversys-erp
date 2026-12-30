// Demo data for the AI agents: supplier categories, an imported enquiry list being followed up (with client
// replies), an RFQ with quotes from the online form and the purchase mailbox, and an awarded RFQ with its draft PO.
import ExcelJS from "exceljs";
import { pool, q, one } from "../src/lib/db";
import { previewImport, commitImport } from "../src/lib/leadImport";
import { sendFollowup, handleLeadReply } from "../src/lib/leadAgent";
import { createRfq, submitQuoteByToken, handlePurchaseEmail, recommend, awardQuote } from "../src/lib/rfq";

const CATS: Record<string, [string[], string]> = {
  V001: [["STEEL", "PIPES_VALVES"], "Pune"], V002: [["PUMPS"], "Pune"], V003: [["ELECTRICAL", "INSTRUMENTS"], "Pune"],
  V004: [["PIPES_VALVES"], "Pimpri-Chinchwad"], V005: [["PAINT"], "Mumbai"], V006: [["ELECTRICAL"], "Pune"],
};

export async function seedAgents(E: any) {
  for (const [code, [cats, city]] of Object.entries(CATS)) await pool.query(`update vendor set categories=$2, city=$3, rating=coalesce(rating, 4) where code=$1`, [code, cats, city]);
  await pool.query(`insert into vendor(code, name, contact_name, email, mobile, city, payment_terms, rating, categories) values
      ('V007','Deccan Pipes & Valves','Sunil Kadam','sales@deccanvalves.example','9822061234','Bhosari, Pune','30 days',4.2,'{PIPES_VALVES}'),
      ('V008','Indus Blowers & Pumps','Arvind Rao','quotes@indusblowers.example','9822067788','Ahmednagar','45 days',3.8,'{BLOWERS,PUMPS}'),
      ('V009','Aqua Media Solutions','Fatima Shaikh','info@aquamedia.example','9822069911','Navi Mumbai','Advance',null,'{MEDIA_CHEMICALS}')`);
  await pool.query(`insert into vendor(code, name, email, website, city, categories, source, approved) values ('V010','Maharashtra Flow Controls','enquiry@mhflow.example','mhflow.example','Nashik','{PIPES_VALVES,INSTRUMENTS}','WEB_SEARCH',false)`);
  const days = (n: number) => `now() - interval '${n} days'`;

  // ---------- enquiry list from an exhibition, imported and followed up ----------
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Leads");
  ws.addRow(["Company Name", "Contact Person", "Designation", "Phone", "Email ID", "Location", "Requirement", "Capacity", "Remarks"]);
  const list = [
    ["Shivneri Dairy Products", "Mahesh Jadhav", "Plant Head", "9881012001", "mahesh@shivneridairy.example", "Narayangaon", "Effluent Treatment", "120 KLD", "Met at IFAT India"],
    ["Greenfield Residency CHS", "Anil Kulkarni", "Secretary", "9881012002", "", "Wakad, Pune", "Sewage Treatment", "", "Existing STP not working"],
    ["Kalyani Forge Components", "Priya Deshmukh", "EHS Manager", "9881012003", "priya.d@kalyaniforge.example", "Chakan MIDC", "Water Treatment", "50 m3/day", "ETP + RO for process water"],
    ["Hotel Sahyadri Grand", "Rakesh Mehta", "Chief Engineer", "9881012004", "engg@sahyadrigrand.example", "Lonavala", "Sewage Treatment", "80 KLD", "STP upgrade and O&M"],
    ["Omkar Textiles", "Sachin Pawar", "Director", "98810 12005", "sachin@omkartex.example", "Ichalkaranji", "Effluent Treatment / ZLD", "200 KLD", ""],
    ["Vishwa Pharma Pvt Ltd", "Dr. Meena Rao", "Plant Manager", "9881012006", "meena.rao@vishwapharma.example", "Kurkumbh MIDC", "Effluent Treatment", "", "Asked for O&M proposal too"],
    ["Sai Agro Foods", "Ramesh Patil", "Owner", "9881012007", "not-an-email", "Baramati", "Storage Tanks", "2 x 50 KL SS tanks", ""],
    ["Shivneri Dairy Products", "Mahesh Jadhav", "Plant Head", "9881012001", "", "Narayangaon", "Effluent Treatment", "", "duplicate row"],
    ["", "", "", "", "", "", "Sewage Treatment", "", "blank company"],
  ];
  for (const r of list) ws.addRow(r);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const imp = await previewImport("IFAT India 2026 visitors.xlsx", buf, true, E.sm.id);
  const res = await commitImport(imp.id, { assignedTo: E.se1.id }, E.sm.id);
  await pool.query(`update lead_import set created_at=${days(6)}, imported_at=${days(6)} where id=$1`, [imp.id]);
  for (const id of res.leadIds) await sendFollowup(id);
  const leads = await q(`select l.id, c.name from lead l join customer c on c.id=l.customer_id where l.id = any($1::uuid[]) order by l.enquiry_no`, [res.leadIds]);
  const byName = (n: string) => leads.find((l) => l.name.startsWith(n))?.id;
  // second follow-up for those who did not reply
  for (const n of ["Greenfield", "Omkar"]) { const id = byName(n); if (id) await sendFollowup(id); }
  const replies: [string, "EMAIL" | "WHATSAPP", string][] = [
    ["Shivneri", "EMAIL", "Dear Sir, yes we are planning a new ETP of about 120 KLD for our milk processing unit at Narayangaon, to be commissioned by June. Please send your budgetary quotation and arrange a site visit next week. Our GM (Projects) Mr. Kale will take the final decision."],
    ["Hotel Sahyadri", "WHATSAPP", "Not now. We will take up the STP upgrade after monsoon, maybe in 4 months. Contact me then."],
    ["Kalyani", "WHATSAPP", "STOP"],
    ["Vishwa", "EMAIL", "Thank you. We already placed the order for the ETP last month, so no requirement at present."],
  ];
  for (const [n, ch, text] of replies) { const id = byName(n); if (id) await handleLeadReply(id, ch, text); }
  // spread the messages over the last week
  await pool.query(`update lead_message set created_at = created_at - interval '5 days' where lead_id = any($1::uuid[]) and attempt=1`, [res.leadIds]);
  await pool.query(`update lead_message set created_at = created_at - interval '2 days' where lead_id = any($1::uuid[]) and attempt=2`, [res.leadIds]);
  await pool.query(`update lead_message set created_at = created_at - interval '1 day' where lead_id = any($1::uuid[]) and direction='IN'`, [res.leadIds]);
  await pool.query(`update lead_agent set last_sent_at = last_sent_at - interval '2 days', last_reply_at = last_reply_at - interval '1 day', started_at = ${days(6)} where lead_id = any($1::uuid[])`, [res.leadIds]);
  await pool.query(`update activity set created_at = created_at - interval '2 days' where entity='lead' and entity_id = any($1::uuid[])`, [res.leadIds]);

  // ---------- purchase agent ----------
  const wo = await one(`select id, wo_no from work_order where wo_no like 'ENV/PC/%/0001'`);
  if (!wo) return;
  const prLines = await q(`select l.* from pr_line l join purchase_requisition pr on pr.id=l.pr_id where pr.wo_id=$1 and l.route='VENDOR'`, [wo.id]);
  const lineIds = (re: RegExp) => prLines.filter((l) => re.test(l.description)).map((l) => l.id);
  const vid = async (code: string) => (await one(`select id from vendor where code=$1`, [code]))!.id;
  const tokenOf = async (rfqId: string, code: string) => (await one(`select token from rfq_vendor rv join vendor v on v.id=rv.vendor_id where rv.rfq_id=$1 and v.code=$2`, [rfqId, code]))!.token;
  const due = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

  // 1) PLC panel: quoted, compared and awarded -> draft PO with full conditions
  const r1 = await createRfq({ woId: wo.id, prLineIds: lineIds(/PLC/), vendorIds: [await vid("V003"), await vid("V006")], dueDate: due(1), deliveryPlace: "Site – Ranjangaon MIDC", title: "PLC control panel", notes: "Panel as per the approved I/O list; FAT at your works." }, E.pe.id);
  const panel = (await q(`select id from rfq_line where rfq_id=$1`, [r1.id]))[0].id;
  await submitQuoteByToken(await tokenOf(r1.id, "V003"), { quoteRef: "SAP/Q/2611", quoteDate: due(-3), deliveryDays: 42, validityDays: 30, paymentTerms: "30 days credit from delivery", freight: 0, freightBasis: "FOR site", warrantyMonths: 18, submittedBy: "Nitin (9822082417)",
    lines: [{ rfqLineId: panel, rate: 1385000, gstPct: 18, make: "Siemens S7-1200 / Rittal", deliveryDays: 42 }] }, []);
  await submitQuoteByToken(await tokenOf(r1.id, "V006"), { quoteRef: "BE-778", quoteDate: due(-2), deliveryDays: 56, validityDays: 15, paymentTerms: "50% advance, balance against delivery", freight: 18000, packing: 6500, warrantyMonths: 12,
    lines: [{ rfqLineId: panel, rate: 1349000, gstPct: 18, make: "Allen-Bradley Micro850", deliveryDays: 56, remarks: "HMI 7 inch instead of 10 inch" }] }, []);
  await recommend(r1.id, E.pe.id);
  const best = await one(`select recommendation->>'quoteId' q from rfq where id=$1`, [r1.id]);
  await awardQuote(r1.id, best!.q, E.pm_pur.id);
  await pool.query(`update rfq set created_at=${days(8)} where id=$1`, [r1.id]);
  await pool.query(`update vendor_quote set created_at=${days(4)} where rfq_id=$1`, [r1.id]);

  // 2) valves & flanges: open, quotes from the form and the purchase mailbox
  const r2 = await createRfq({ woId: wo.id, prLineIds: lineIds(/valve|flange/i), vendorIds: [await vid("V004"), await vid("V007"), await vid("V001")], dueDate: due(2), deliveryPlace: "Markal factory, Pune", title: "Valves & flanges" }, E.pe.id);
  const rl = await q(`select * from rfq_line where rfq_id=$1 order by sl`, [r2.id]);
  const valve = rl.find((l) => /valve/i.test(l.description))!, flange = rl.find((l) => /flange/i.test(l.description))!;
  await submitQuoteByToken(await tokenOf(r2.id, "V004"), { quoteRef: "SVF/Q/1093", quoteDate: due(-1), deliveryDays: 10, validityDays: 30, paymentTerms: "30 days", freight: 0, freightBasis: "FOR Pune", warrantyMonths: 12,
    lines: [{ rfqLineId: valve.id, rate: 13650, make: "Audco" }, { rfqLineId: flange.id, rate: 2350, make: "Forged, ASTM A182" }] }, []);
  await submitQuoteByToken(await tokenOf(r2.id, "V001"), { quoteRef: "JST-4471", deliveryDays: 7, validityDays: 7, paymentTerms: "Against delivery", freight: 1500,
    lines: [{ rfqLineId: flange.id, rate: 2080, make: "Jindal" }, { rfqLineId: valve.id, rate: null, remarks: "We do not deal in valves" }] }, []);
  // emailed quotation to the purchase mailbox (read by Claude when the AI key is set; otherwise waits for the buyer to enter rates)
  const pdf = Buffer.from("%PDF-1.4\n% Deccan Pipes & Valves quotation DPV/2026/552\n");
  await handlePurchaseEmail({ from: "Sunil Kadam <sales@deccanvalves.example>", to: "purchase@enversys.com", subject: `RE: [${r2.rfq_no}] Request for quotation – ${wo.wo_no}`,
    text: "Dear Sir,\nPlease find attached our best offer for the butterfly valves and SS flanges. Delivery 2 weeks, payment 45 days.\nRegards, Sunil Kadam", attachments: [{ filename: "DPV-2026-552 quotation.pdf", mime: "application/pdf", buf: pdf }] });
  await pool.query(`update rfq set created_at=${days(3)} where id=$1`, [r2.id]);
  await pool.query(`update rfq_vendor set invited_at=${days(3)}, viewed_at=case when viewed_at is not null then ${days(2)} end where rfq_id=$1`, [r2.id]);
  await pool.query(`update rfq_vendor set viewed_at=${days(2)}, status='VIEWED' where rfq_id=$1 and vendor_id=$2 and status='INVITED'`, [r2.id, await vid("V007")]);
  await recommend(r2.id, E.pe.id);
}
