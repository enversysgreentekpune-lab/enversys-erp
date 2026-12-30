// Import an enquiry list (Excel .xlsx or .csv): preview with checks, then create customers, contacts and leads,
// and optionally start the AI follow-up for each new lead.
import ExcelJS from "exceljs";
import { one, q, tx, type Db } from "./db";
import { nextNo } from "./numbering";
import { audit } from "./audit";
import { notify } from "./notify";
import { waNumber } from "./whatsapp";
import { BizError } from "./workflow";
import { startFollowup } from "./leadAgent";

export const IMPORT_COLUMNS = ["Company", "Contact name", "Designation", "Mobile", "Email", "City / site", "Requirement", "Capacity", "Details", "Estimated value", "Source"] as const;
const ALIASES: Record<string, string[]> = {
  company: ["company", "company name", "organisation", "organization", "client", "customer", "firm"],
  name: ["contact name", "contact", "name", "contact person", "person"],
  designation: ["designation", "title", "role"],
  mobile: ["mobile", "mobile no", "mobile number", "phone", "phone no", "contact no", "contact number", "whatsapp", "cell"],
  email: ["email", "email id", "e-mail", "mail"],
  city: ["city / site", "city", "location", "site", "site location", "place"],
  requirement: ["requirement", "category", "product", "enquiry for", "service"],
  capacity: ["capacity", "size", "kld", "flow"],
  details: ["details", "remarks", "message", "notes", "description", "scope"],
  value: ["estimated value", "value", "budget", "est value"],
  source: ["source", "lead source"],
};
export interface ImportRow {
  row: number; company: string; name: string; designation: string; mobile: string; email: string; city: string;
  requirement: string; capacity: string; details: string; value: number; source: string;
  status: "OK" | "DUPLICATE" | "ERROR"; issues: string[];
}

const cellText = (v: any): string => {
  if (v == null) return "";
  if (typeof v === "object") return String(v.text ?? v.result ?? v.richText?.map((r: any) => r.text).join("") ?? v.hyperlink ?? "").trim();
  return String(v).trim();
};
function csvRows(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cur = "", inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) { if (ch === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') inQ = false; else cur += ch; }
    else if (ch === '"') inQ = true;
    else if (ch === "," || ch === "\t") { row.push(cur); cur = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") i++; row.push(cur); rows.push(row); row = []; cur = ""; }
    else cur += ch;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export async function readSheet(fileName: string, buf: Buffer): Promise<string[][]> {
  if (/\.csv$|\.txt$/i.test(fileName)) return csvRows(buf.toString("utf8").replace(/^\uFEFF/, ""));
  if (!/\.xlsx$/i.test(fileName)) throw new BizError("Upload an Excel (.xlsx) or CSV file");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  const ws = wb.worksheets[0];
  if (!ws) throw new BizError("The workbook has no sheet");
  const out: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (r) => out.push((r.values as any[]).slice(1).map(cellText)));
  return out;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const digits10 = (m: string) => m.replace(/\D/g, "").slice(-10);

/** Map headers, validate and flag duplicates (against the database and within the file). */
export async function parseImport(fileName: string, buf: Buffer, db?: Db): Promise<ImportRow[]> {
  const rows = await readSheet(fileName, buf);
  const hi = rows.findIndex((r) => r.some((c) => ALIASES.company.includes(c.toLowerCase().trim()) || ALIASES.mobile.includes(c.toLowerCase().trim())));
  if (hi < 0) throw new BizError(`Could not find the header row. Use the columns: ${IMPORT_COLUMNS.join(", ")}`);
  const head = rows[hi].map((h) => h.toLowerCase().trim());
  const col: Record<string, number> = {};
  for (const [k, names] of Object.entries(ALIASES)) col[k] = head.findIndex((h) => names.includes(h));
  const get = (r: string[], k: string) => (col[k] >= 0 ? (r[col[k]] ?? "").trim() : "");
  const data = rows.slice(hi + 1);
  if (!data.length) throw new BizError("The file has a header but no rows");
  if (data.length > 2000) throw new BizError("Import at most 2,000 rows at a time");
  const existing = await q(`select right(regexp_replace(coalesce(mobile,''),'\\D','','g'),10) m, lower(coalesce(email,'')) e from contact`, [], db);
  const knownM = new Set(existing.map((x) => x.m).filter((x: string) => x.length === 10)), knownE = new Set(existing.map((x) => x.e).filter(Boolean));
  const seenM = new Set<string>(), seenE = new Set<string>();
  return data.map((r, i) => {
    const company = get(r, "company") || get(r, "name");
    const mobile = get(r, "mobile"), email = get(r, "email").toLowerCase();
    const issues: string[] = [];
    let status: ImportRow["status"] = "OK";
    if (!company) { issues.push("company / name missing"); status = "ERROR"; }
    if (!mobile && !email) { issues.push("no mobile or email"); status = "ERROR"; }
    if (email && !EMAIL_RE.test(email)) { issues.push("email not valid"); if (!mobile) status = "ERROR"; }
    if (mobile && !waNumber(mobile)) issues.push("mobile not usable for WhatsApp");
    const m10 = mobile ? digits10(mobile) : "";
    if (status === "OK") {
      if ((m10.length === 10 && knownM.has(m10)) || (email && knownE.has(email))) { status = "DUPLICATE"; issues.push("contact already in the ERP"); }
      else if ((m10.length === 10 && seenM.has(m10)) || (email && seenE.has(email))) { status = "DUPLICATE"; issues.push("repeated in this file"); }
    }
    if (m10.length === 10) seenM.add(m10);
    if (email) seenE.add(email);
    const value = Number(get(r, "value").replace(/[^\d.]/g, "")) || 0;
    return { row: hi + i + 2, company, name: get(r, "name") === company ? "" : get(r, "name"), designation: get(r, "designation"), mobile, email: EMAIL_RE.test(email) ? email : "",
      city: get(r, "city"), requirement: get(r, "requirement"), capacity: get(r, "capacity"), details: get(r, "details"), value, source: get(r, "source").toUpperCase().replace(/\s+/g, "_"), status, issues };
  });
}

const VERTICAL_BY_WORD: [RegExp, string][] = [
  [/\bo\s*&\s*m\b|operation|maintenance contract|amc/i, "OM"], [/tank|vessel|skid|fabricat|ducting|structure/i, "MFG"],
  [/erection|commissioning|installation/i, "IC"], [/consult|audit|design only|dpr/i, "CON"], [/spare|trading|chemical|media|membrane/i, "TRD"],
];
const SOURCES = ["MANUAL", "WEBSITE", "EMAIL", "EXCEL_IMPORT", "REFERRAL", "EXHIBITION", "INDIAMART", "TRADEINDIA", "TENDER", "EXISTING_CUSTOMER"];

export async function previewImport(fileName: string, buf: Buffer, startFollowupFlag: boolean, actorId: string) {
  const rows = await parseImport(fileName, buf);
  const r = await one(`insert into lead_import(file_name, rows, start_followup, created_by) values ($1,$2,$3,$4) returning id`, [fileName.slice(0, 200), JSON.stringify(rows), startFollowupFlag, actorId]);
  return { id: r!.id as string, rows };
}

/** Create the leads of a previewed import (only rows marked OK). */
export async function commitImport(importId: string, inp: { assignedTo: string; verticalId?: string | null }, actorId: string) {
  return tx(async (c) => {
    const imp = await one(`select * from lead_import where id=$1 for update`, [importId], c);
    if (!imp || imp.status !== "PREVIEW") throw new BizError("This import was already completed or cancelled");
    const rows: ImportRow[] = imp.rows;
    const verticals = await q(`select id, code from vertical`, [], c);
    const vid = (code: string) => verticals.find((v) => v.code === code)?.id;
    let created = 0;
    const leadIds: string[] = [];
    for (const r of rows.filter((x) => x.status === "OK")) {
      let cust = await one(`select id from customer where lower(name)=lower($1)`, [r.company], c);
      if (!cust) cust = await one(`insert into customer(code, name, phone, email, source, owner_id, created_by) values ($1,$2,$3,$4,'EXCEL_IMPORT',$5,$6) returning id`,
        [await nextNo(c, "CUSTOMER"), r.company, r.mobile || null, r.email || null, inp.assignedTo, actorId], c);
      const contact = await one(`insert into contact(customer_id, name, designation, email, mobile) values ($1,$2,$3,$4,$5) returning id`, [cust!.id, r.name || r.company, r.designation || null, r.email || null, r.mobile || null], c);
      const text = `${r.requirement} ${r.details}`;
      const vertical = inp.verticalId || vid(VERTICAL_BY_WORD.find(([re]) => re.test(text))?.[1] ?? "PRJ") || verticals[0].id;
      const no = await nextNo(c, "LEAD");
      const title = [r.requirement || "Enquiry", r.capacity, "–", r.company].filter(Boolean).join(" ");
      const l = await one(`insert into lead(enquiry_no, customer_id, contact_id, vertical_id, category, title, scope, site_location, est_value, source, assigned_to, created_by)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
        [no, cust!.id, contact!.id, vertical, r.requirement || null, title.slice(0, 200), [r.capacity && `Capacity: ${r.capacity}`, r.details].filter(Boolean).join("\n") || null,
          r.city || null, r.value, SOURCES.includes(r.source) ? r.source : "EXCEL_IMPORT", inp.assignedTo, actorId], c);
      await c.query(`insert into activity(entity, entity_id, kind, subject, body, created_by) values ('lead',$1,'SYSTEM','Enquiry imported',$2,$3)`, [l!.id, `From ${imp.file_name}, row ${r.row}`, actorId]);
      if (imp.start_followup) await startFollowup(l!.id, actorId, c).catch(() => {});
      leadIds.push(l!.id); created++;
    }
    await c.query(`update lead_import set status='IMPORTED', created_n=$2, skipped_n=$3, imported_at=now() where id=$1`, [importId, created, rows.length - created]);
    if (inp.assignedTo !== actorId) await notify([inp.assignedTo], "Enquiries imported for you", `${created} new leads from ${imp.file_name}`, "/leads/agent", c);
    await audit(actorId, "IMPORT", "lead_import", importId, null, { file: imp.file_name, created, skipped: rows.length - created }, c);
    return { created, skipped: rows.length - created, leadIds };
  });
}

/** Blank template users can fill in */
export async function importTemplate() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Enquiries");
  ws.addRow([...IMPORT_COLUMNS]);
  ws.addRow(["Sai Agro Foods Pvt Ltd", "Ramesh Patil", "Plant Head", "9822012345", "ramesh@saiagro.example", "Chakan MIDC, Pune", "Effluent Treatment", "80 KLD", "Food processing effluent, new plant", "4500000", "EXHIBITION"]);
  ws.getRow(1).font = { bold: true };
  ws.columns.forEach((c) => (c.width = 22));
  return Buffer.from(await wb.xlsx.writeBuffer());
}
