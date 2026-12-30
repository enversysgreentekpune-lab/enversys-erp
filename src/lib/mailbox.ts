// Reads the purchase mailbox over IMAP (Gmail / Google Workspace, Microsoft 365, Zoho, Hostinger mail …) and hands
// each new mail to the purchase agent. Set PURCHASE_IMAP_HOST, PURCHASE_IMAP_USER, PURCHASE_IMAP_PASS
// (an app password), optionally PURCHASE_IMAP_PORT (993) and PURCHASE_IMAP_FOLDER (INBOX).
// Alternative without IMAP: forward the mailbox to /api/email/inbound (see docs/API.md).
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { handlePurchaseEmail } from "./rfq";

export const imapConfigured = () => !!(process.env.PURCHASE_IMAP_HOST && process.env.PURCHASE_IMAP_USER && process.env.PURCHASE_IMAP_PASS);

export async function pollPurchaseMailbox(max = 25) {
  if (!imapConfigured()) return { skipped: "IMAP not configured" };
  const client = new ImapFlow({
    host: process.env.PURCHASE_IMAP_HOST!, port: Number(process.env.PURCHASE_IMAP_PORT ?? 993), secure: Number(process.env.PURCHASE_IMAP_PORT ?? 993) === 993,
    auth: { user: process.env.PURCHASE_IMAP_USER!, pass: process.env.PURCHASE_IMAP_PASS! }, logger: false,
  });
  let read = 0, quotes = 0;
  await client.connect();
  const lock = await client.getMailboxLock(process.env.PURCHASE_IMAP_FOLDER ?? "INBOX");
  try {
    const uids = ((await client.search({ seen: false }, { uid: true })) || []).slice(0, max);
    for (const uid of uids) {
      const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!msg || !msg.source) continue;
      const p = await simpleParser(msg.source);
      const r: any = await handlePurchaseEmail({
        from: p.from?.text ?? "", to: Array.isArray(p.to) ? p.to.map((t) => t.text).join(", ") : p.to?.text, subject: p.subject ?? "(no subject)",
        text: p.text ?? undefined, html: typeof p.html === "string" ? p.html : undefined, messageId: p.messageId ?? null, inReplyTo: p.inReplyTo ?? null,
        attachments: p.attachments.filter((a) => a.contentDisposition !== "inline" || /pdf|sheet|excel/.test(a.contentType)).map((a) => ({ filename: a.filename ?? "attachment", mime: a.contentType, buf: a.content })),
      }).catch((e) => ({ error: String(e?.message ?? e) }));
      if (!r?.error) await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
      read++; if (r?.quoteId) quotes++;
    }
  } finally { lock.release(); await client.logout().catch(() => {}); }
  return { read, quotes };
}
