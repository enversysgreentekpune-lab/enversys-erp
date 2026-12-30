import Link from "next/link";
import { requirePage } from "@/lib/auth";
import { q } from "@/lib/db";
import { inr, num } from "@/lib/format";
import { PageHeader, Card, Table, Badge, Field, Empty } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { rfqCreateAction } from "@/app/actions/agents";
import { suggestVendors } from "@/lib/rfq";
import { waNumber } from "@/lib/whatsapp";

export const metadata = { title: "New RFQ" };

export default async function NewRfq({ searchParams }: { searchParams: Promise<{ wo?: string }> }) {
  const u = await requirePage("purchase", "create");
  const { wo } = await searchParams;
  const projects = await q(`select w.id, w.wo_no, w.title, (select count(*)::int from pr_line l join purchase_requisition pr on pr.id=l.pr_id where pr.wo_id=w.id and l.route='VENDOR') n
    from work_order w where w.status not in ('CLOSED','COMPLETED','CANCELLED') and w.order_class<>'WO' order by w.wo_no`);
  const lines = wo ? await q(`select l.*, pr.pr_no, pr.kind,
      (select string_agg(r.rfq_no, ', ') from rfq_line rl join rfq r on r.id=rl.rfq_id where rl.pr_line_id=l.id and r.status in ('OPEN','AWARDED')) in_rfq,
      (select string_agg(po.po_no, ', ') from po_line pl join purchase_order po on po.id=pl.po_id where po.wo_id=pr.wo_id and po.status not in ('DRAFT','CANCELLED') and lower(pl.description)=lower(l.description)) ordered
    from pr_line l join purchase_requisition pr on pr.id=l.pr_id where pr.wo_id=$1 and l.route='VENDOR' and pr.status not in ('REJECTED','PENDING_APPROVAL') order by pr.pr_no, l.description`, [wo]) : [];
  const open = lines.filter((l) => !l.in_rfq && !l.ordered);
  const sugg = open.length ? await suggestVendors(open) : [];
  const others = await q(`select id, name, email, mobile, approved from vendor where is_active and not (id = any($1::uuid[])) order by name`, [sugg.map((s) => s.id)]);
  const due = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  return (
    <div>
      <PageHeader back={{ href: "/purchase?tab=rfq", label: "RFQs" }} title="New request for quotation" subtitle="Pick the items, check the suggested suppliers, and the agent sends each one an email and WhatsApp message with a private link to quote online." />
      <form className="card mb-4 flex flex-wrap items-end gap-2 p-3">
        <Field label="Project"><select name="wo" defaultValue={wo ?? ""} className="input min-w-[320px]"><option value="">— select project —</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.wo_no} · {p.title} ({p.n} items)</option>)}</select></Field>
        <button className="btn-secondary">Show items</button>
      </form>
      {wo && (lines.length === 0 ? <Empty>This project has no bought-out items on its requisitions.</Empty> : (
        <ActionForm action={rfqCreateAction} submitLabel="Create RFQ and send to suppliers">
          <input type="hidden" name="wo_id" value={wo} />
          <Card title="1 · Items" bodyClass="p-0 overflow-x-auto">
            <Table head={["", "Item", "Specification", "Qty", "Budget rate", "Requisition", "Status"]}>
              {lines.map((l) => (
                <tr key={l.id}><td><input type="checkbox" name="line_id" value={l.id} defaultChecked={!l.in_rfq && !l.ordered} /></td><td className="font-medium">{l.description}<div className="text-xs text-slate-500">{l.item_code}</div></td>
                  <td className="max-w-[260px] text-xs">{l.specification}</td><td className="num">{num(l.qty, 2)} {l.uom}</td><td className="num">{inr(l.budget_rate)}</td><td className="text-xs">{l.pr_no}{l.kind === "ADDITIONAL" ? " (additional)" : ""}</td>
                  <td>{l.ordered ? <Badge tone="green">PO {l.ordered}</Badge> : l.in_rfq ? <Badge tone="blue">In {l.in_rfq}</Badge> : <Badge tone="gray">Not yet asked</Badge>}</td></tr>))}
            </Table>
          </Card>
          <Card title="2 · Suppliers" className="mt-4">
            {sugg.length > 0 && <><div className="mb-2 text-sm font-medium">Suggested by the purchase agent</div>
              <ul className="space-y-2">{sugg.map((v, i) => (
                <li key={v.id} className="flex items-start gap-2 text-sm"><input type="checkbox" name="vendor_id" value={v.id} defaultChecked={i < 4 && v.approved} disabled={!v.approved} className="mt-1" />
                  <div><b>{v.name}</b> <span className="text-xs text-slate-500">covers {v.covers} of {open.length} items · score {v.score}</span>
                    <div className="text-xs text-slate-500">{v.reasons.join(" · ")}</div>
                    <div className="text-xs">{[v.email && "email", waNumber(v.mobile) && "WhatsApp"].filter(Boolean).join(" + ") || <span className="text-amber-600">no email or mobile</span>}</div></div></li>))}</ul></>}
            <details className="mt-3"><summary className="cursor-pointer text-sm text-slate-600">Other suppliers ({others.length})</summary>
              <div className="mt-2 grid gap-1 sm:grid-cols-2">{others.map((v) => <label key={v.id} className="flex items-center gap-2 text-sm"><input type="checkbox" name="vendor_id" value={v.id} disabled={!v.approved} />{v.name}{!v.approved && <Badge tone="amber">needs approval</Badge>}</label>)}</div>
            </details>
            <p className="mt-2 text-xs text-slate-500">Need new suppliers? After creating the RFQ, use “Find new suppliers online” on the RFQ page, or add them in <Link className="link" href="/admin/masters?tab=vendor">Admin → Masters → Vendors</Link>.</p>
          </Card>
          <Card title="3 · Details" className="mt-4">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Quotes due by"><input type="date" name="due_date" defaultValue={due} required className="input" /></Field>
              <Field label="Delivery at"><input name="delivery_place" defaultValue="Markal factory, Pune" className="input" /></Field>
              <Field label="Title (optional)"><input name="title" className="input" placeholder="e.g. Pumps & valves" /></Field>
              <Field label="Note to suppliers (optional)" className="sm:col-span-3"><textarea name="notes" className="input" rows={2} placeholder="e.g. Quote with test certificates and GA drawings. TPI by client." /></Field>
            </div>
            <p className="mt-2 text-xs text-slate-500">Suppliers never see our budget rates. A reminder goes automatically one day before the due date to those who have not quoted.</p>
          </Card>
        </ActionForm>
      ))}
    </div>
  );
}
