// WhatsApp delivery for client project updates. WHATSAPP_PROVIDER = console | meta
//  console : nothing leaves the server; the message is kept in the client message log (demo / development)
//  meta    : WhatsApp Business Cloud API. Messages to clients are business-initiated, so Meta requires an
//            approved template. Create a "Utility" template named WHATSAPP_TEMPLATE (default project_update)
//            with three body variables, e.g.
//              "Dear {{1}}, update on your project {{2}}: {{3}} — Team Enversys"
//            and set WHATSAPP_TOKEN, WHATSAPP_PHONE_ID (and WHATSAPP_LANG, default en).

export const whatsappProvider = () => (process.env.WHATSAPP_PROVIDER ?? "console").toLowerCase();

/** Indian mobile in E.164 digits (91XXXXXXXXXX) or null if it is not a usable WhatsApp number */
export function waNumber(mobile: string | null | undefined): string | null {
  const d = String(mobile ?? "").replace(/\D/g, "");
  if (/^[6-9]\d{9}$/.test(d)) return "91" + d;
  if (/^91[6-9]\d{9}$/.test(d)) return d;
  if (/^0[6-9]\d{9}$/.test(d)) return "91" + d.slice(1);
  return null;
}

export interface WaMessage {
  to: string; name: string; project: string; text: string;
  /** approved Meta template with 3 body variables; default WHATSAPP_TEMPLATE (project_update) */
  template?: string;
}

export async function sendWhatsApp(m: WaMessage): Promise<{ provider: string; ref?: string }> {
  const provider = whatsappProvider();
  const to = waNumber(m.to);
  if (!to) throw new Error(`Not a valid mobile number for WhatsApp: ${m.to}`);
  // WhatsApp template variables may not contain new lines or long runs of spaces
  const clean = (x: string) => x.replace(/\s*\n+\s*/g, " · ").replace(/\s{4,}/g, "   ").slice(0, 1000);
  if (provider === "meta") {
    const token = process.env.WHATSAPP_TOKEN, phoneId = process.env.WHATSAPP_PHONE_ID;
    if (!token || !phoneId) throw new Error("WhatsApp is not configured (WHATSAPP_TOKEN / WHATSAPP_PHONE_ID)");
    const r = await fetch(`https://graph.facebook.com/v21.0/${phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp", to, type: "template",
        template: {
          name: m.template ?? process.env.WHATSAPP_TEMPLATE ?? "project_update", language: { code: process.env.WHATSAPP_LANG ?? "en" },
          components: [{ type: "body", parameters: [clean(m.name || "Sir/Madam"), clean(m.project), clean(m.text)].map((text) => ({ type: "text", text })) }],
        },
      }),
    });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`WhatsApp error ${r.status}: ${j?.error?.message ?? "request failed"}`);
    return { provider, ref: j?.messages?.[0]?.id };
  }
  console.log(`[WHATSAPP] ${to} · ${m.project} · ${clean(m.text)}`);
  return { provider: "console" };
}
