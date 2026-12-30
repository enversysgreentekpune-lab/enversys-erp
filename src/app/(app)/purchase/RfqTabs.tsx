import Link from "next/link";
import { q } from "@/lib/db";
import { inr, dt } from "@/lib/format";
import { Card, Table, Badge, Empty, Field } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { vendorUpdateAction } from "@/app/actions/agents";
import { VENDOR_CATEGORIES } from "@/lib/rfq";

export async function RfqList({ canCreate }: { canCreate: boolean }) {
  const rows = await q(`select r.*, w.wo_no, w.id wid,
      (select count(*)::int from rfq_vendor rv where rv.rfq_id=r.id) invited,
      (select count(*)::int from rfq_vendor rv where rv.rfq_id=r.id and rv.status='QUOTED') quoted,
      (select count(*)::int from vendor_quote vq where vq.rfq_id=r.id and vq.status='NEEDS_REVIEW') review,
      (select min(landed_total) from vendor_quote vq where vq.rfq_id=r.id and vq.status='RECEIVED') best,
      (select po_no from purchase_order where id=r.po_id) po_no
    from rfq r join work_order w on w.id=r.wo_id order by r.created_at desc limit 200`);
  return (
    <Card title="Requests for quotation" actions={canCreate && <Link className="btn-primary" href="/purchase/rfq/new">+ New RFQ</Link>} bodyClass="p-0 overflow-x-auto">
      {rows.length ? <Table head={["RFQ", "Project", "Items", "Due", "Suppliers", "Quotes", "Lowest landed", "Recommended", "Status"]}>
        {rows.map((r) => (
          <tr key={r.id}><td><Link className="link font-medium" href={`/purchase/rfq/${r.id}`}>{r.rfq_no}</Link></td><td><Link className="link" href={`/work-orders/${r.wid}?tab=purchase`}>{r.wo_no}</Link></td>
            <td className="max-w-[240px] truncate">{r.title}</td><td>{dt(r.due_date)}</td><td className="num">{r.invited}</td>
            <td className="num">{r.quoted}{r.review > 0 && <Badge tone="amber">{r.review} to check</Badge>}</td><td className="num">{r.best ? inr(r.best) : "—"}</td>
            <td>{r.recommendation?.vendor ?? "—"}</td><td><Badge status={r.status} />{r.po_no && <div className="text-xs">PO {r.po_no}</div>}</td></tr>))}
      </Table> : <Empty>No RFQs yet. Start one from a project&apos;s purchase requisition.</Empty>}
    </Card>
  );
}

export async function Suppliers({ canEdit, canApprove }: { canEdit: boolean; canApprove: boolean }) {
  const rows = await q(`select v.*, (select count(*)::int from purchase_order po where po.vendor_id=v.id and po.status not in ('DRAFT','CANCELLED')) pos,
      (select count(*)::int from vendor_quote vq where vq.vendor_id=v.id and vq.status<>'SUPERSEDED') quotes from vendor v where v.is_active order by v.approved, v.name`);
  return (
    <Card title="Suppliers" bodyClass="p-0 overflow-x-auto">
      <p className="px-4 pt-3 text-xs text-slate-500">The purchase agent suggests suppliers for an RFQ from what they deal in (categories), what they supplied before and their delivery record. Keep categories up to date; add full details in Admin → Masters → Vendors.</p>
      <Table head={["Supplier", "Contact", "Deals in", "POs", "Quotes", ""]}>
        {rows.map((v) => (
          <tr key={v.id}><td className="font-medium">{v.name}<div className="text-xs text-slate-500">{v.code}{v.city ? ` · ${v.city}` : ""}{v.source === "WEB_SEARCH" ? " · found online" : ""}</div>{!v.approved && <Badge tone="amber">Needs approval</Badge>}</td>
            <td className="text-xs">{v.email}<div>{v.mobile}</div></td>
            <td className="min-w-[320px]">{canEdit ? (
              <ActionForm action={vendorUpdateAction} submitLabel="Save" submitClass="btn-secondary py-1 text-xs"><input type="hidden" name="vendor_id" value={v.id} />
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">{Object.entries(VENDOR_CATEGORIES).map(([k, l]) => <label key={k} className="flex items-center gap-1"><input type="checkbox" name="category" value={k} defaultChecked={(v.categories ?? []).includes(k)} />{l}</label>)}</div>
                <Field label="City" className="mt-1"><input name="city" defaultValue={v.city ?? ""} className="input py-1 text-xs" /></Field>
              </ActionForm>) : (v.categories ?? []).map((c: string) => VENDOR_CATEGORIES[c] ?? c).join(", ")}</td>
            <td className="num">{v.pos}</td><td className="num">{v.quotes}</td>
            <td>{!v.approved && canApprove && <ActionForm action={vendorUpdateAction} hideSubmit><input type="hidden" name="vendor_id" value={v.id} /><input type="hidden" name="op" value="approve" /><button className="btn-primary">Approve</button></ActionForm>}</td></tr>))}
      </Table>
    </Card>
  );
}
