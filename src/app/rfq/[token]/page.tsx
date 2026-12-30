// Supplier quote form. No login: the private link in the RFQ email / WhatsApp is the key. Budget rates are never shown.
import { notFound } from "next/navigation";
import { rfqByToken, markViewed } from "@/lib/rfq";
import { ActionForm } from "@/components/ActionForm";
import { publicQuoteAction } from "@/app/actions/agents";

export const metadata = { title: "Submit quotation", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const fmt = (d: string) => new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });

export default async function SupplierQuote({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const ctx = await rfqByToken(token);
  if (!ctx) notFound();
  await markViewed(token);
  const { rv, lines, quote, qlines, open } = ctx;
  const ql = (id: string) => qlines.find((x: any) => x.rfq_line_id === id);
  const inp = "w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-900";
  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-8">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/enversys-logo.png" alt="Enversys" width={180} height={35} className="mb-6 h-auto w-44" />
      <h1 className="text-xl font-bold">Request for quotation {rv.rfq_no}</h1>
      <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">For <b>{rv.vendor}</b> · project {rv.wo_no} · please quote by <b>{fmt(rv.due_date)}</b>{rv.delivery_place ? ` · delivery at ${rv.delivery_place}` : ""}</p>
      {rv.notes && <p className="mt-2 rounded-md bg-slate-50 p-3 text-sm dark:bg-slate-800">{rv.notes}</p>}
      {quote && <p className="mt-3 rounded-md bg-emerald-50 p-3 text-sm text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200">We received your quotation{quote.quote_ref ? ` ${quote.quote_ref}` : ""} on {fmt(quote.created_at)}. {open ? "You can revise it below until the due date." : ""}</p>}
      {rv.status === "DECLINED" && <p className="mt-3 rounded-md bg-slate-100 p-3 text-sm">You told us you will not quote for this RFQ.</p>}
      {!open ? <p className="mt-6 rounded-md bg-amber-50 p-4 text-sm text-amber-800">This RFQ is closed for quotations. For any query, please write to the Enversys purchase team.</p> : (
        <>
          <ActionForm action={publicQuoteAction} submitLabel={quote ? "Submit revised quotation" : "Submit quotation"} className="mt-6">
            <input type="hidden" name="token" value={token} />
            <div className="space-y-3">{lines.map((l: any) => (
              <div key={l.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
                <input type="hidden" name="rfq_line_id" value={l.id} />
                <div className="flex flex-wrap items-baseline justify-between gap-2"><div><span className="mr-2 text-slate-400">{l.sl}.</span><b>{l.description}</b></div><div className="text-sm font-semibold">{Number(l.qty)} {l.uom}</div></div>
                {l.specification && <div className="mt-1 text-xs text-slate-500">{l.specification}</div>}
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {[["rate", "Rate ₹ / unit (excl. GST)", ql(l.id)?.rate ?? "", "blank = not quoting"], ["gst", "GST %", ql(l.id)?.gst_pct ?? 18], ["make", "Make / brand", ql(l.id)?.make ?? ""], ["days", "Delivery (days)", ql(l.id)?.delivery_days ?? ""], ["remarks", "Remarks / deviation", ql(l.id)?.remarks ?? ""]].map(([k, lab, v, ph]) => (
                    <label key={k as string} className={`block ${k === "remarks" ? "col-span-2 sm:col-span-1" : ""}`}><span className="mb-0.5 block text-[11px] text-slate-500">{lab}</span>
                      <input name={`${k}_${l.id}`} defaultValue={v as any} placeholder={(ph as string) ?? ""} inputMode={k === "rate" || k === "gst" || k === "days" ? "decimal" : undefined} className={inp} /></label>))}
                </div>
              </div>))}
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-4">
              {[["quote_ref", "Your quotation no.", quote?.quote_ref], ["quote_date", "Quotation date", quote?.quote_date, "date"], ["delivery_days", "Overall delivery (days from PO)", quote?.delivery_days], ["validity_days", "Offer valid for (days)", quote?.validity_days ?? 30],
                ["payment_terms", "Payment terms", quote?.payment_terms ?? "", "text", "e.g. 30 days credit from delivery"], ["freight", "Freight ₹ (0 if included)", quote?.freight ?? 0], ["packing", "Packing & forwarding ₹", quote?.packing ?? 0], ["warranty_months", "Warranty (months)", quote?.warranty_months ?? 12],
                ["freight_basis", "Price basis", quote?.freight_basis ?? "", "text", "e.g. FOR Pune / Ex-works"], ["submitted_by", "Your name & mobile", quote?.submitted_by_name ?? ""]].map(([n, l, v, t, ph]) => (
                <label key={n as string} className="block text-sm"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">{l}</span><input name={n as string} type={(t as string) ?? "text"} defaultValue={(v as any) ?? ""} placeholder={(ph as string) ?? ""} className={inp} /></label>))}
              <label className="block text-sm sm:col-span-2"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Remarks, exclusions or deviations</span><input name="remarks" defaultValue={quote?.remarks ?? ""} className={inp} /></label>
              <label className="block text-sm sm:col-span-4"><span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Attach your quotation, datasheets, drawings (PDF / Excel / images, up to 6 files, 15 MB each)</span><input type="file" name="files" multiple accept=".pdf,.xlsx,.xls,.csv,.png,.jpg,.jpeg,.doc,.docx" className="text-sm" /></label>
            </div>
          </ActionForm>
          {rv.status !== "QUOTED" && (
            <details className="mt-6 text-sm"><summary className="cursor-pointer text-slate-500">Not able to quote?</summary>
              <ActionForm action={publicQuoteAction} submitLabel="Tell Enversys we will not quote" submitClass="btn-secondary mt-2"><input type="hidden" name="token" value={token} /><input type="hidden" name="op" value="decline" />
                <input name="decline_reason" placeholder="Reason (optional)" className={`${inp} mt-2 max-w-md`} /></ActionForm></details>)}
        </>
      )}
      <p className="mt-10 text-xs text-slate-400">Enversys Greentek · Pune · This link is private to {rv.vendor}; please do not forward it.</p>
    </div>
  );
}
