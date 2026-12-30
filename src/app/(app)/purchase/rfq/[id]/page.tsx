import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage, can } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { inr, dt, dtm, num } from "@/lib/format";
import { PageHeader, Card, Table, Badge, Empty, Field } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { rfqInviteAction, rfqQuoteAction, rfqRecommendAction, rfqAwardAction, rfqStatusAction, supplierSearchAction, addVendorAction } from "@/app/actions/agents";
import { compareQuotes, rfqLink, VENDOR_CATEGORIES } from "@/lib/rfq";
import { aiEnabled } from "@/lib/ai";

export const metadata = { title: "RFQ" };

export default async function RfqPage({ params }: { params: Promise<{ id: string }> }) {
  const u = await requirePage("purchase");
  const { id } = await params;
  const rfq = await one(`select r.*, w.wo_no, w.id wid, w.title wo_title, e.name by, po.po_no, po.status po_status from rfq r join work_order w on w.id=r.wo_id left join employee e on e.id=r.created_by left join purchase_order po on po.id=r.po_id where r.id=$1`, [id]);
  if (!rfq) notFound();
  const [cmp, invited, mails, others, files] = await Promise.all([
    compareQuotes(id),
    q(`select rv.*, v.name, v.email, v.mobile from rfq_vendor rv join vendor v on v.id=rv.vendor_id where rv.rfq_id=$1 order by v.name`, [id]),
    q(`select m.*, v.name vendor from email_message m left join vendor v on v.id=m.vendor_id where m.rfq_id=$1 order by m.created_at desc`, [id]),
    q(`select id, name from vendor where is_active and approved and id not in (select vendor_id from rfq_vendor where rfq_id=$1) order by name`, [id]),
    q(`select id, file_name from attachment where entity='rfq' and entity_id=$1`, [id]),
  ]);
  const quotes = await q(`select vq.*, v.name vendor from vendor_quote vq join vendor v on v.id=vq.vendor_id where vq.rfq_id=$1 and vq.status<>'SUPERSEDED'`, [id]);
  const qlines = quotes.length ? await q(`select * from vendor_quote_line where quote_id = any($1::uuid[])`, [quotes.map((x) => x.id)]) : [];
  const canAct = !!can(u, "purchase", "create");
  const showBudget = !!can(u, "costing", "view");
  const isOpen = rfq.status === "OPEN";
  const rec = rfq.recommendation;
  const fname = (aid: string) => files.find((f) => f.id === aid)?.file_name ?? "file";
  return (
    <div>
      <PageHeader back={{ href: "/purchase?tab=rfq", label: "RFQs" }} title={`${rfq.rfq_no} · ${rfq.title}`}
        subtitle={<span className="flex flex-wrap items-center gap-2">Project <Link className="link" href={`/work-orders/${rfq.wid}?tab=purchase`}>{rfq.wo_no}</Link> · due {dt(rfq.due_date)} · by {rfq.by} · <Badge status={rfq.status} />{rfq.po_no && <Link className="link" href={`/purchase/${rfq.po_id}`}>PO {rfq.po_no} ({rfq.po_status})</Link>}</span>}
        actions={canAct && <div className="flex gap-2">
          {isOpen && <ActionForm action={rfqInviteAction} hideSubmit><input type="hidden" name="rfq_id" value={id} /><input type="hidden" name="op" value="remind" /><button className="btn-secondary">Remind suppliers who have not quoted</button></ActionForm>}
          {rfq.status !== "AWARDED" && <ActionForm action={rfqStatusAction} hideSubmit><input type="hidden" name="rfq_id" value={id} /><input type="hidden" name="status" value={isOpen ? "CLOSED" : "OPEN"} /><button className="btn-secondary">{isOpen ? "Close for quotes" : "Reopen"}</button></ActionForm>}
        </div>} />

      <Card title="Comparison of offers" className="mb-4" bodyClass="p-0 overflow-x-auto"
        actions={canAct && cmp.rows.some((r) => r.status === "RECEIVED") && rfq.status !== "AWARDED" && <ActionForm action={rfqRecommendAction} hideSubmit><input type="hidden" name="rfq_id" value={id} /><button className="btn-primary">{rec ? "Compare again" : "Compare & recommend"}</button></ActionForm>}>
        {cmp.rows.length ? <Table head={["Supplier", "Items quoted", "Basic", "Freight + packing", "Landed (excl. GST)", "GST", ...(showBudget ? ["vs budget"] : []), "Delivery", "Payment", "Validity / warranty", "Record", "Score"]}>
          {cmp.rows.map((r) => (
            <tr key={r.quoteId} className={rec?.quoteId === r.quoteId ? "bg-emerald-50/70 dark:bg-emerald-900/20" : ""}>
              <td className="font-medium">{r.vendor}<div className="flex flex-wrap gap-1 text-xs"><Badge tone="gray">{r.source === "FORM" ? "online form" : r.source === "EMAIL" ? "email" : "entered"}</Badge>{r.status === "NEEDS_REVIEW" && <Badge tone="amber">check rates</Badge>}{rec?.quoteId === r.quoteId && <Badge tone="green">recommended</Badge>}</div>
                {r.attachmentIds.map((a) => <a key={a} className="link block text-xs" href={`/api/files/${a}`}>{fname(a)}</a>)}
                {canAct && rfq.status !== "AWARDED" && r.status === "RECEIVED" && <ActionForm action={rfqAwardAction} hideSubmit confirm={`Create a draft PO for ${r.vendor} at ${inr(r.landed)} + GST?`} className="mt-1"><input type="hidden" name="rfq_id" value={id} /><input type="hidden" name="quote_id" value={r.quoteId} /><button className={`${rec?.quoteId === r.quoteId ? "btn-primary" : "btn-secondary"} px-2 py-1 text-xs`}>Create PO</button></ActionForm>}</td>
              <td className="num">{r.quotedLines} / {r.totalLines}</td><td className="num">{inr(r.subtotal)}</td><td className="num">{inr(r.freight + r.packing)}</td><td className="num font-semibold">{inr(r.landed)}</td><td className="num">{inr(r.gst)}</td>
              {showBudget && <td className={`num ${(r.vsBudgetPct ?? 0) > 0 ? "text-rose-600" : "text-emerald-700"}`}>{r.vsBudgetPct == null ? "—" : `${r.vsBudgetPct > 0 ? "+" : ""}${r.vsBudgetPct}%`}</td>}
              <td>{r.deliveryDays ? `${r.deliveryDays} days` : "—"}</td><td className="text-xs">{r.creditDays != null ? `${r.creditDays} days credit` : "—"}{r.advancePct ? ` · ${r.advancePct}% adv.` : ""}</td>
              <td className="text-xs">{r.validityDays ? `${r.validityDays} d` : "—"} / {r.warrantyMonths ? `${r.warrantyMonths} m` : "—"}</td>
              <td className="text-xs">{r.rating ? `${r.rating}/5` : "—"}{r.onTimePct != null ? ` · ${r.onTimePct}% on time` : ""}</td>
              <td className="num font-semibold">{r.score || "—"}</td>
            </tr>))}
        </Table> : <Empty>No quotations yet. Suppliers quote on their private link, or by replying to the RFQ email — the agent reads emailed quotations from the purchase mailbox.</Empty>}
        {cmp.rows.some((r) => r.flags.length) && <ul className="border-t px-4 py-2 text-xs text-slate-600 dark:border-slate-700 dark:text-slate-300">{cmp.rows.filter((r) => r.flags.length).map((r) => <li key={r.quoteId}><b>{r.vendor}:</b> {r.flags.join(" · ")}</li>)}</ul>}
      </Card>

      {rec && (
        <Card title={<span className="flex items-center gap-2">Recommendation {rec.by_ai ? <Badge tone="purple">AI</Badge> : <Badge tone="gray">rules</Badge>}</span>} className="mb-4">
          <p className="text-sm">{rec.recommendation}</p>
          {rec.negotiation_points?.length > 0 && <><div className="mt-2 text-[11px] uppercase text-slate-500">Negotiate before ordering</div><ul className="list-disc pl-5 text-sm">{rec.negotiation_points.map((x: string) => <li key={x}>{x}</li>)}</ul></>}
          {rec.risks?.length > 0 && <><div className="mt-2 text-[11px] uppercase text-slate-500">Check</div><ul className="list-disc pl-5 text-sm">{rec.risks.map((x: string) => <li key={x}>{x}</li>)}</ul></>}
          <p className="mt-2 text-xs text-slate-500">Scoring: landed cost 55 · delivery 20 · payment terms 10 · supplier record 15; incomplete offers lose points. Compared {dtm(rec.at)}. Creating the PO makes a draft with full PO conditions; it still needs the normal approval.</p>
        </Card>
      )}

      <Card title="Rates by item" className="mb-4" bodyClass="p-0 overflow-x-auto">
        <Table head={["Sl", "Item", "Qty", ...(showBudget ? ["Budget rate"] : []), ...cmp.rows.map((r) => r.vendor)]}>
          {cmp.matrix.map((m) => (
            <tr key={m.line.id}><td>{m.line.sl}</td><td className="font-medium">{m.line.description}<div className="max-w-[280px] text-xs text-slate-500">{m.line.specification}</div></td><td className="num">{num(m.line.qty, 2)} {m.line.uom}</td>
              {showBudget && <td className="num text-slate-500">{inr(m.line.budget_rate)}</td>}
              {m.rates.map((x) => <td key={x.quoteId} className={`num ${x.quoteId === m.lowestQuoteId ? "font-semibold text-emerald-700" : ""}`}>{x.rate == null ? "—" : inr(x.rate)}{x.make && <div className="text-xs text-slate-500">{x.make}</div>}{x.remarks && <div className="text-xs text-amber-700">{x.remarks}</div>}</td>)}</tr>))}
        </Table>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={`Suppliers asked (${invited.length})`} bodyClass="p-0">
          <Table head={["Supplier", "Sent", "Status", "Link"]}>
            {invited.map((v) => (
              <tr key={v.id}><td className="font-medium">{v.name}<div className="text-xs text-slate-500">{v.match_reason}</div></td>
                <td className="text-xs">Email: {v.email_status ?? "—"}<br />WhatsApp: {v.whatsapp_status ?? "—"}{v.reminded_at && <><br />reminded {dtm(v.reminded_at)}</>}{v.error && <div className="text-rose-600">{v.error}</div>}</td>
                <td><Badge status={v.status} />{v.viewed_at && <div className="text-xs text-slate-500">opened {dtm(v.viewed_at)}</div>}{v.decline_reason && <div className="text-xs">{v.decline_reason}</div>}</td>
                <td><a className="link text-xs" href={rfqLink(v.token)} target="_blank">quote form</a></td></tr>))}
          </Table>
          {canAct && isOpen && others.length > 0 && <div className="border-t p-3 dark:border-slate-700"><ActionForm action={rfqInviteAction} submitLabel="Send RFQ to these suppliers" submitClass="btn-secondary">
            <input type="hidden" name="rfq_id" value={id} /><div className="grid gap-1 sm:grid-cols-2">{others.map((v) => <label key={v.id} className="flex items-center gap-2 text-sm"><input type="checkbox" name="vendor_id" value={v.id} />{v.name}</label>)}</div></ActionForm></div>}
        </Card>

        <Card title={`Purchase mailbox (${mails.length})`} bodyClass="p-0">
          {mails.length ? <ul className="divide-y text-sm dark:divide-slate-700">{mails.map((m) => (
            <li key={m.id} className="p-3"><div className="flex flex-wrap items-center gap-2 text-xs text-slate-500"><Badge tone={m.direction === "IN" ? "green" : "gray"}>{m.direction === "IN" ? "Received" : "Sent"}</Badge>{m.vendor ?? m.from_addr} · {dtm(m.created_at)}</div>
              <div className="font-medium">{m.subject}</div>{(m.attachment_ids ?? []).map((a: string) => <a key={a} className="link block text-xs" href={`/api/files/${a}`}>{fname(a)}</a>)}</li>))}</ul> : <Empty>No mails yet</Empty>}
        </Card>
      </div>

      {canAct && isOpen && (
        <Card title="Enter or correct a quotation" className="mt-4">
          <p className="mb-2 text-xs text-slate-500">For quotations received by phone or post, or emailed quotations the agent could not read fully. {aiEnabled() ? "" : "AI reading of emailed quotations is off until the AI key is set, so emailed quotes come here for rates."}</p>
          {invited.map((v) => {
            const qt = quotes.find((x) => x.vendor_id === v.vendor_id);
            const ql = (lid: string) => qlines.find((x) => x.quote_id === qt?.id && x.rfq_line_id === lid);
            return (
              <details key={v.id} className="mb-2 rounded-md border p-3 dark:border-slate-700" open={qt?.status === "NEEDS_REVIEW"}>
                <summary className="cursor-pointer text-sm font-medium">{v.name} {qt ? <Badge status={qt.status} /> : <Badge tone="gray">no quote</Badge>}{qt?.ai_notes && <span className="ml-2 text-xs text-slate-500">{qt.ai_notes}</span>}</summary>
                <ActionForm action={rfqQuoteAction} submitLabel="Save quotation" className="mt-2">
                  <input type="hidden" name="rfq_id" value={id} /><input type="hidden" name="vendor_id" value={v.vendor_id} />
                  <div className="overflow-x-auto"><table className="tbl min-w-[700px]"><thead><tr><th>Sl</th><th>Item</th><th>Qty</th><th>Rate ₹ / unit</th><th>GST %</th><th>Make</th><th>Remarks</th></tr></thead><tbody>
                    {cmp.lines.map((l) => (
                      <tr key={l.id}><td>{l.sl}<input type="hidden" name="rfq_line_id" value={l.id} /></td><td>{l.description}</td><td className="num">{num(l.qty, 2)} {l.uom}</td>
                        <td className="w-32"><input name={`rate_${l.id}`} defaultValue={ql(l.id)?.rate ?? ""} className="input py-1 text-right" inputMode="decimal" /></td>
                        <td className="w-20"><input name={`gst_${l.id}`} defaultValue={ql(l.id)?.gst_pct ?? 18} className="input py-1 text-right" /></td>
                        <td><input name={`make_${l.id}`} defaultValue={ql(l.id)?.make ?? ""} className="input py-1" /></td><td><input name={`remarks_${l.id}`} defaultValue={ql(l.id)?.remarks ?? ""} className="input py-1" /></td></tr>))}
                  </tbody></table></div>
                  <div className="mt-2 grid gap-2 sm:grid-cols-4">
                    <Field label="Quote ref"><input name="quote_ref" defaultValue={qt?.quote_ref ?? ""} className="input" /></Field>
                    <Field label="Quote date"><input type="date" name="quote_date" defaultValue={qt?.quote_date ?? ""} className="input" /></Field>
                    <Field label="Delivery (days)"><input name="delivery_days" defaultValue={qt?.delivery_days ?? ""} className="input" /></Field>
                    <Field label="Payment terms"><input name="payment_terms" defaultValue={qt?.payment_terms ?? ""} className="input" placeholder="e.g. 30 days credit" /></Field>
                    <Field label="Freight ₹ (0 if included)"><input name="freight" defaultValue={qt?.freight ?? 0} className="input" /></Field>
                    <Field label="Packing ₹"><input name="packing" defaultValue={qt?.packing ?? 0} className="input" /></Field>
                    <Field label="Validity (days)"><input name="validity_days" defaultValue={qt?.validity_days ?? ""} className="input" /></Field>
                    <Field label="Warranty (months)"><input name="warranty_months" defaultValue={qt?.warranty_months ?? ""} className="input" /></Field>
                    <Field label="Remarks / deviations" className="sm:col-span-4"><input name="remarks" defaultValue={qt?.remarks ?? ""} className="input" /></Field>
                  </div>
                </ActionForm>
              </details>);
          })}
        </Card>
      )}

      {canAct && rfq.status !== "AWARDED" && (
        <Card title="Find new suppliers online" className="mt-4"
          actions={<ActionForm action={supplierSearchAction} hideSubmit><input type="hidden" name="rfq_id" value={id} /><button className="btn-secondary" disabled={!aiEnabled()}>{rfq.discovered ? "Search again" : "Search the web"}</button></ActionForm>}>
          {!aiEnabled() && <p className="text-sm text-slate-500">Needs the AI key (ANTHROPIC_API_KEY). The agent then searches the web for manufacturers and dealers of these items.</p>}
          {rfq.discovered?.suppliers?.length ? <ul className="space-y-3">{rfq.discovered.suppliers.map((s: any) => (
            <li key={s.name} className="rounded-md border p-3 text-sm dark:border-slate-700"><b>{s.name}</b>{s.city && ` · ${s.city}`}<div className="text-xs text-slate-500">{s.why}</div>
              <div className="text-xs">{[s.website, s.email, s.phone].filter(Boolean).join(" · ")}</div>
              <ActionForm action={addVendorAction} submitLabel="Add as supplier (needs approval)" submitClass="btn-secondary mt-1 py-1 text-xs">
                {(["name", "city", "website", "email", "phone"] as const).map((k) => <input key={k} type="hidden" name={k} value={s[k] ?? ""} />)}
                {(s.categories ?? []).filter((c: string) => c in VENDOR_CATEGORIES).map((c: string) => <input key={c} type="hidden" name="category" value={c} />)}
              </ActionForm></li>))}</ul> : aiEnabled() && <p className="text-sm text-slate-500">Results appear here. New suppliers are added unapproved; a purchase manager approves them before they can be sent an RFQ.</p>}
        </Card>
      )}
    </div>
  );
}
