import { q, one } from "@/lib/db";
import { dtm } from "@/lib/format";
import { Card, Badge, Empty, Field } from "@/components/ui";
import { ActionForm } from "@/components/ActionForm";
import { followupAction, leadReplyAction } from "@/app/actions/agents";
import { INTENTS } from "@/lib/leadAgent";
import { waNumber } from "@/lib/whatsapp";

const LABEL: Record<string, string> = { ACTIVE: "Following up", HANDED_OVER: "Handed to sales", PAUSED: "Paused", DONE: "Finished", OPTED_OUT: "Client opted out" };

export async function LeadAgentTab({ leadId, contact, edit }: { leadId: string; contact: any; edit: boolean }) {
  const [a, msgs, task] = await Promise.all([
    one(`select * from lead_agent where lead_id=$1`, [leadId]),
    q(`select * from lead_message where lead_id=$1 order by created_at desc limit 60`, [leadId]),
    one(`select description from task where entity='lead' and entity_id=$1 and title like 'Client replied%' order by created_at desc limit 1`, [leadId]),
  ]);
  const reachable = !!contact && !contact.opted_out && (!!contact.email || !!waNumber(contact.mobile));
  const btn = (op: string, text: string, cls = "btn-secondary") => (
    <ActionForm action={followupAction} hideSubmit><input type="hidden" name="lead_id" value={leadId} /><input type="hidden" name="op" value={op} /><button className={cls}>{text}</button></ActionForm>
  );
  return (
    <div className="space-y-4">
      <Card title="AI follow-up agent" actions={a && <Badge status={a.status}>{LABEL[a.status]}</Badge>}>
        {!a ? <p className="text-sm text-slate-600 dark:text-slate-300">The agent is not following up this lead. When started it messages {contact?.name ?? "the contact"} on {[waNumber(contact?.mobile) && "WhatsApp", contact?.email && "email"].filter(Boolean).join(" and ") || "—"} up to 4 times, asks about current and future requirements and hands the lead back to you when the client replies.</p>
          : <div className="grid gap-2 text-sm sm:grid-cols-3">
            <div><div className="text-[11px] uppercase text-slate-500">Follow-ups</div>{a.attempts} of {a.max_attempts}</div>
            <div><div className="text-[11px] uppercase text-slate-500">Next follow-up</div>{a.status === "ACTIVE" && a.next_at ? dtm(a.next_at) : "—"}</div>
            <div><div className="text-[11px] uppercase text-slate-500">Last reply</div>{a.last_reply_at ? `${INTENTS[a.last_intent] ?? a.last_intent} · ${dtm(a.last_reply_at)}` : "—"}</div>
            {a.summary && <div className="sm:col-span-3"><div className="text-[11px] uppercase text-slate-500">What the client said</div>{a.summary}</div>}
            {Object.keys(a.extracted ?? {}).length > 0 && <div className="sm:col-span-3 flex flex-wrap gap-2">{Object.entries(a.extracted).map(([k, v]) => <Badge key={k} tone="blue">{k.replace(/_/g, " ")}: {String(v)}</Badge>)}</div>}
            {task?.description && a.status === "HANDED_OVER" && <div className="sm:col-span-3 rounded-md bg-emerald-50 p-3 text-sm dark:bg-emerald-900/30"><div className="text-[11px] uppercase text-emerald-700">Suggested reply (check before sending)</div><div className="whitespace-pre-wrap">{task.description.split("Suggested reply:\n")[1] ?? task.description}</div></div>}
          </div>}
        {!reachable && <p className="mt-2 text-sm text-amber-700">{contact?.opted_out ? "This contact asked not to be messaged." : "Add an email or a valid mobile number to the lead's contact to use the agent."}</p>}
        {edit && reachable && <div className="mt-3 flex flex-wrap gap-2">
          {(!a || a.status !== "ACTIVE") && btn("start", a ? "Restart follow-up" : "Start AI follow-up", "btn-primary")}
          {a?.status === "ACTIVE" && btn("pause", "Pause")}
          {a && a.status !== "DONE" && btn("stop", "Stop")}
          {btn("send", "Send a follow-up now")}
        </div>}
      </Card>
      {edit && (
        <Card title="Client replied by phone or WhatsApp?">
          <ActionForm action={leadReplyAction} submitLabel="Read the reply" reset>
            <input type="hidden" name="lead_id" value={leadId} />
            <div className="grid gap-3 sm:grid-cols-4">
              <Field label="Channel"><select name="channel" className="input"><option value="WHATSAPP">WhatsApp</option><option value="EMAIL">Email</option></select></Field>
              <Field label="Paste what the client wrote" className="sm:col-span-3"><textarea name="text" required className="input" rows={2} placeholder="e.g. We need a 60 KLD STP at our Ranjangaon plant by March, please send a quote" /></Field>
            </div>
            <p className="mt-1 text-xs text-slate-500">Replies to the agent&apos;s emails and WhatsApp messages are read automatically once the mailbox and WhatsApp webhook are connected.</p>
          </ActionForm>
        </Card>
      )}
      <Card title={`Messages (${msgs.length})`}>
        {msgs.length ? <ol className="space-y-3">{msgs.map((m) => (
          <li key={m.id} className={`rounded-md border p-3 text-sm ${m.direction === "IN" ? "border-emerald-200 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-900/20" : "border-slate-200 dark:border-slate-700"}`}>
            <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
              <b className="text-slate-700 dark:text-slate-200">{m.direction === "IN" ? "Client" : `Agent · follow-up ${m.attempt ?? ""}`}</b>
              <Badge tone="gray">{m.channel === "EMAIL" ? "Email" : "WhatsApp"}</Badge>
              {m.direction === "OUT" && <Badge status={m.status} />}{m.intent && <Badge tone="blue">{INTENTS[m.intent] ?? m.intent}</Badge>}
              {m.by_ai && <Badge tone="purple">AI</Badge>}<span>{dtm(m.created_at)}</span>{m.addr && <span>· {m.addr}</span>}
            </div>
            <div className="whitespace-pre-wrap">{m.body}</div>{m.error && <div className="mt-1 text-xs text-rose-600">{m.error}</div>}
          </li>))}</ol> : <Empty>No messages yet</Empty>}
      </Card>
    </div>
  );
}
