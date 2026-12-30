import Link from "next/link";
import { requirePage, can } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { dt } from "@/lib/format";
import { PageHeader, Card, Table, Badge, Empty, Field, Stat } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { importPreviewAction, importCommitAction, importCancelAction } from "@/app/actions/agents";
import { IMPORT_COLUMNS, type ImportRow } from "@/lib/leadImport";

export const metadata = { title: "Import enquiries" };

export default async function ImportLeads({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const u = await requirePage("leads", "create");
  const { id } = await searchParams;
  const imp = id ? await one(`select * from lead_import where id=$1 and (created_by=$2 or $3)`, [id, u.id, !!can(u, "leads", "approve")]) : null;
  const [recent, people, verts] = await Promise.all([
    q(`select i.*, e.name by from lead_import i left join employee e on e.id=i.created_by order by i.created_at desc limit 10`),
    q(`select e.id, e.name, r.name role from employee e join role r on r.id=e.role_id where e.is_active and r.code in ('SALES_MANAGER','SALES_ENGINEER','BUSINESS_HEAD','MD') order by e.name`),
    q(`select id, name from vertical order by sort`),
  ]);
  const rows: ImportRow[] = imp?.rows ?? [];
  const ok = rows.filter((r) => r.status === "OK").length, dup = rows.filter((r) => r.status === "DUPLICATE").length, bad = rows.filter((r) => r.status === "ERROR").length;
  return (
    <div>
      <PageHeader back={{ href: "/leads", label: "Leads" }} title="Import enquiries" subtitle="Upload a list of enquiries from Excel or CSV. New leads can be followed up automatically by the AI agent on WhatsApp and email."
        actions={<Link className="btn-secondary" href="/leads/agent">AI follow-up dashboard</Link>} />
      {!imp || imp.status !== "PREVIEW" ? (
        <div className="grid gap-4 lg:grid-cols-3">
          <Card title="1 · Upload the list" className="lg:col-span-2">
            <ActionForm action={importPreviewAction} submitLabel="Check the file">
              <Field label="Excel (.xlsx) or CSV file"><input type="file" name="file" accept=".xlsx,.csv" required className="input" /></Field>
              <label className="mt-3 flex items-start gap-2 text-sm"><input type="checkbox" name="start_followup" value="1" defaultChecked className="mt-1" />
                <span>Start AI follow-up for the new leads <span className="block text-xs text-slate-500">The agent messages each contact on WhatsApp and email (Mon–Sat 9 am–7 pm), asks about current and future requirements, and hands interested clients to the sales person. Contacts who reply STOP are never messaged again.</span></span></label>
            </ActionForm>
          </Card>
          <Card title="File format">
            <p className="text-sm text-slate-600 dark:text-slate-300">First row = column names. Recognised columns:</p>
            <ul className="mt-2 list-disc pl-5 text-sm">{IMPORT_COLUMNS.map((c) => <li key={c}>{c}</li>)}</ul>
            <p className="mt-2 text-xs text-slate-500">Company and a mobile or email are required. Common names like &quot;Phone&quot;, &quot;Contact person&quot; or &quot;Location&quot; also work.</p>
            <a className="btn-secondary mt-3 inline-block" href="/api/leads/import-template">Download template</a>
          </Card>
          <Card title="Recent imports" className="lg:col-span-3" bodyClass="p-0">
            {recent.length ? <Table head={["File", "By", "Date", "Status", "Created", "Skipped"]}>{recent.map((r) => (
              <tr key={r.id}><td>{r.status === "PREVIEW" ? <Link className="link" href={`/leads/import?id=${r.id}`}>{r.file_name}</Link> : r.file_name}</td><td>{r.by}</td><td>{dt(r.created_at)}</td><td><Badge status={r.status} /></td><td className="num">{r.created_n}</td><td className="num">{r.skipped_n}</td></tr>))}</Table> : <Empty>No imports yet</Empty>}
          </Card>
        </div>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Rows in file" value={rows.length} /><Stat label="Will be created" value={ok} tone="green" /><Stat label="Duplicates (skipped)" value={dup} tone={dup ? "amber" : undefined} /><Stat label="Errors (skipped)" value={bad} tone={bad ? "red" : undefined} />
          </div>
          <Card title={`2 · Check ${imp.file_name}`} bodyClass="p-0 overflow-x-auto">
            <Table head={["Row", "Company", "Contact", "Mobile", "Email", "City / site", "Requirement", "Capacity", "Check"]}>
              {rows.map((r) => (
                <tr key={r.row}><td className="num">{r.row}</td><td className="font-medium">{r.company || "—"}</td><td>{r.name}{r.designation && <div className="text-xs text-slate-500">{r.designation}</div>}</td><td>{r.mobile}</td><td>{r.email}</td><td>{r.city}</td><td>{r.requirement}</td><td>{r.capacity}</td>
                  <td><Badge tone={r.status === "OK" ? "green" : r.status === "DUPLICATE" ? "amber" : "red"}>{r.status === "OK" ? "New" : r.status === "DUPLICATE" ? "Duplicate" : "Error"}</Badge>{r.issues.length > 0 && <div className="text-xs text-slate-500">{r.issues.join("; ")}</div>}</td></tr>))}
            </Table>
          </Card>
          <Card title="3 · Create the leads" className="mt-4 max-w-2xl">
            <ActionForm action={importCommitAction} submitLabel={`Create ${ok} leads${imp.start_followup ? " and start follow-up" : ""}`}>
              <input type="hidden" name="id" value={imp.id} />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Assign to"><select name="assigned_to" className="input" defaultValue={u.id}>{people.some((p) => p.id === u.id) ? null : <option value={u.id}>Me</option>}{people.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.role}</option>)}</select></Field>
                <Field label="Business vertical" hint="Automatic picks from the requirement text"><select name="vertical_id" className="input"><option value="">Automatic</option>{verts.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
              </div>
              <p className="mt-2 text-xs text-slate-500">AI follow-up: {imp.start_followup ? "on for the new leads" : "off — start it later per lead or from the dashboard"}.</p>
            </ActionForm>
            <ActionForm action={importCancelAction} submitLabel="Cancel this import" submitClass="btn-secondary"><input type="hidden" name="id" value={imp.id} /></ActionForm>
          </Card>
        </>
      )}
    </div>
  );
}
