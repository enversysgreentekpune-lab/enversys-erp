// WhatsApp Business Cloud API webhook: client replies to the follow-up agent.
// In Meta → WhatsApp → Configuration set the callback URL to https://<app>/api/webhooks/whatsapp, the verify token
// to WHATSAPP_VERIFY_TOKEN and subscribe to "messages". WHATSAPP_APP_SECRET (recommended) checks Meta's signature.
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { pool } from "@/lib/db";
import { safeEqual } from "@/lib/apiAuth";
import { handleLeadReply, leadByMobile } from "@/lib/leadAgent";
import { notify, idsByRole } from "@/lib/notify";

export async function GET(req: NextRequest) {
  const p = req.nextUrl.searchParams;
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  if (token && p.get("hub.mode") === "subscribe" && safeEqual(p.get("hub.verify_token") ?? "", token)) return new NextResponse(p.get("hub.challenge") ?? "", { status: 200 });
  return NextResponse.json({ error: "Forbidden" }, { status: 403 });
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (secret) {
    const sig = req.headers.get("x-hub-signature-256") ?? "";
    const want = "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
    if (!safeEqual(sig, want)) return NextResponse.json({ error: "Bad signature" }, { status: 401 });
  } else if (!process.env.WHATSAPP_VERIFY_TOKEN) return NextResponse.json({ error: "WhatsApp webhook is not configured" }, { status: 401 });
  const b = (() => { try { return JSON.parse(raw); } catch { return null; } })();
  let handled = 0;
  for (const entry of b?.entry ?? []) for (const ch of entry?.changes ?? []) for (const m of ch?.value?.messages ?? []) {
    const text = m?.text?.body ?? m?.button?.text ?? m?.interactive?.button_reply?.title ?? "";
    if (!m?.from || !text) continue;
    if (await pool.query(`select 1 from lead_message where provider_ref=$1`, [m.id]).then((r) => r.rowCount)) continue;
    const lead = await leadByMobile(m.from);
    if (lead) { await handleLeadReply(lead.id, "WHATSAPP", String(text), { from: m.from }).catch(() => {}); await pool.query(`update lead_message set provider_ref=$2 where id=(select id from lead_message where lead_id=$1 and direction='IN' order by created_at desc limit 1)`, [lead.id, m.id]); handled++; }
    else await notify(await idsByRole(["SALES_MANAGER"]), "WhatsApp from an unknown number", `+${m.from}: ${String(text).slice(0, 140)}`, "/leads");
  }
  return NextResponse.json({ ok: true, handled });
}
