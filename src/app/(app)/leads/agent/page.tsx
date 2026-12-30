import Link from "next/link";
import { requirePage, can, scopeSql } from "@/lib/auth";
import { q, one } from "@/lib/db";
import { dt, dtm } from "@/lib/format";
import { PageHeader, Card, Table, Badge, Empty, Stat } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { runFollowupsAction } from "@/app/actions/agents";
import { INTENTS, inSendWindow } from "@/lib/leadAgent";
import { aiEnabled } from "@/lib/ai";
import { whatsappProvider } from "@/lib/whatsapp";

export const metadata = { title: "AI follow-up" };
const STATUS = ["ACTIVE", "HANDED_OVER", "PAUSED", "DONE", "OPTED_OUT"];
const LABEL: Record<string, string> = { ACTIVE: "Following up", HANDED_OVER: "Handed to sales", PAUSED: "Paused", DONE: "Finished", OPTED_OUT: "Opted out" };

export default async function LeadAgent({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const u = await requirePage("leads");
  const { status } = await searchParams;
  const p: unknown[] = [];
  const w = scopeSql(u, can(u, "leads", "view")!, { owner: ["l.assigned_to", "l.created_by"], vertical: "l.vertical_id" }, p);
  p.push(status ?? null);
  const [rows, k] = await Promise.all([
    q(`select a.*, l.enquiry_no, l.title, l.id lid, c.name customer, e.name owner,
        (select count(*)::int from lead_message m where m.lead_id=l.id and m.direction='OUT' and m.status='SENT') sent,
        (select count(*)::int from lead_message m where m.lead_id=l.id and m.direction='IN') replies
      from lead_agent a join lead l on l.id=a.lead_id join customer c on c.id=l.customer_id left join employee e on e.id=l.assigned_to
      where ${w} and ($${p.length}::text is null or a.status=$${p.length}) order by (a.status='HANDED_OVER') desc, a.updated_at desc limit 300`, p),
    one(`select count(*) filter (where a.status='ACTIVE')::int active, count(*) filter (where a.status='HANDED_OVER')::int handed, count(*) filter (where a.status='OPTED_OUT')::int opted,
        count(*)::int total, count(*) filter (where a.last_reply_at is not null)::int replied,
        (select count(*)::int from lead_message where direction='OUT' and status='SENT' and created_at > now() - interval '30 days') sent30,
        (select count(*)::int from lead_message where direction='OUT' and status='FAILED' and created_at > now() - interval '30 days') failed30,
        count(*) filter (where a.status='ACTIVE' and a.next_at <= now())::int due
      from lead_agent a join lead l on l.id=a.lead_id where ${w}`, p.slice(0, -1)),
  ]);
  return (
    <div>
      <PageHeader back={{ href: "/leads", label: "Leads" }} title="AI follow-up agent" subtitle="Follows up enquiries on WhatsApp and email, reads replies and hands interested clients to sales"
        actions={<>{can(u, "leads", "create") && <Link className="btn-primary" href="/leads/import">Import enquiries</Link>}</>} />
      <div className="mb-3 flex flex-wrap gap-2 text-xs">
        <Badge tone={aiEnabled() ? "green" : "amber"}>{aiEnabled() ? "AI on: personalised messages & reply reading" : "AI key not set: standard messages, rule-based reply reading"}</Badge>
        <Badge tone={whatsappProvider() === "meta" ? "green" : "amber"}>{whatsappProvider() === "meta" ? "WhatsApp live" : "WhatsApp demo (messages logged, not delivered)"}</Badge>
        <Badge tone={inSendWindow() ? "green" : "gray"}>{inSendWindow() ? "Sending hours now" : "Outside sending hours (Mon–Sat 9 am–7 pm)"}</Badge>
      </div>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <Stat label="Leads with agent" value={k!.total} href="/leads/agent" />
        <Stat label="Following up" value={k!.active} sub={`${k!.due} due now`} href="/leads/agent?status=ACTIVE" />
        <Stat label="Clients replied" value={k!.replied} tone={k!.replied ? "green" : undefined} />
        <Stat label="Handed to sales" value={k!.handed} tone={k!.handed ? "green" : undefined} href="/leads/agent?status=HANDED_OVER" />
        <Stat label="Opted out" value={k!.opted} href="/leads/agent?status=OPTED_OUT" />
        <Stat label="Messages sent (30 d)" value={k!.sent30} />
        <Stat label="Failed (30 d)" value={k!.failed30} tone={k!.failed30 ? "red" : undefined} />
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        {["", ...STATUS].map((s) => <Link key={s} href={s ? `/leads/agent?status=${s}` : "/leads/agent"} className={`rounded-full border px-3 py-1 ${status === s || (!status && !s) ? "border-brand-600 bg-brand-50 text-brand-700" : "border-slate-200 text-slate-600"}`}>{s ? LABEL[s] : "All"}</Link>)}
        {can(u, "leads", "approve") && <div className="ml-auto"><ActionForm action={runFollowupsAction} submitLabel="Send due follow-ups now" submitClass="btn-secondary" /></div>}
      </div>
      <Card bodyClass="p-0 overflow-x-auto">
        {rows.length ? <Table head={["Enquiry", "Client", "Sales person", "Agent", "Follow-ups", "Client's last reply", "What the client said", "Next follow-up"]}>
          {rows.map((r) => (
            <tr key={r.lead_id}><td><Link className="link font-medium" href={`/leads/${r.lid}?tab=agent`}>{r.enquiry_no}</Link><div className="max-w-[220px] truncate text-xs text-slate-500">{r.title}</div></td>
              <td>{r.customer}</td><td>{r.owner}</td><td><Badge status={r.status}>{LABEL[r.status]}</Badge>{r.handover_reason && <div className="text-xs text-slate-500">{r.handover_reason}</div>}</td>
              <td className="num">{r.attempts} / {r.max_attempts}<div className="text-xs text-slate-500">{r.sent} sent · {r.replies} replies</div></td>
              <td>{r.last_reply_at ? <>{INTENTS[r.last_intent] ?? r.last_intent}<div className="text-xs text-slate-500">{dtm(r.last_reply_at)}</div></> : <span className="text-slate-400">—</span>}</td>
              <td className="max-w-[300px] text-xs">{Object.entries(r.extracted ?? {}).map(([k, v]) => <div key={k}><span className="text-slate-500">{k.replace(/_/g, " ")}:</span> {String(v)}</div>)}</td>
              <td>{r.status === "ACTIVE" && r.next_at ? dtm(r.next_at) : "—"}</td></tr>))}
        </Table> : <Empty>No leads with the follow-up agent yet. Import a list of enquiries or start the agent on a lead.</Empty>}
      </Card>
    </div>
  );
}
