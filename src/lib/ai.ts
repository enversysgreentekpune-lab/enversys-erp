// Claude (Anthropic API) for the agents. AI is optional: with no ANTHROPIC_API_KEY (or AI_PROVIDER=off) every
// agent falls back to built-in rules, so the ERP works the same, only less smart. Every call is logged in ai_run.
//   ANTHROPIC_API_KEY  key from console.anthropic.com
//   AI_MODEL           optional; overrides the default model below
//   AI_PROVIDER        anthropic (default) | off
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type * as z from "zod/v4";
import { pool } from "./db";

export const aiEnabled = () => !!process.env.ANTHROPIC_API_KEY && (process.env.AI_PROVIDER ?? "anthropic").toLowerCase() !== "off";
export const aiModel = () => process.env.AI_MODEL || "claude-opus-5-6";

let client: Anthropic | null = null;
const ai = () => (client ??= new Anthropic());

type Block = Anthropic.Beta.BetaContentBlockParam;
export interface AiCall<T extends z.ZodType> {
  agent: string; entity?: string; entityId?: string | null;
  system: string; content: Block[] | string; schema: T;
  effort?: "low" | "medium" | "high"; maxTokens?: number;
  /** let Claude search the web (supplier discovery) */
  webSearch?: boolean;
}

async function log(c: { agent: string; entity?: string; entityId?: string | null }, usage: { input_tokens?: number; output_tokens?: number } | null, ok: boolean, error?: string) {
  await pool.query(`insert into ai_run(agent, entity, entity_id, model, input_tokens, output_tokens, ok, error) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [c.agent, c.entity ?? null, c.entityId ?? null, aiModel(), usage?.input_tokens ?? 0, usage?.output_tokens ?? 0, ok, error?.slice(0, 1000) ?? null]).catch(() => {});
}

/** Structured answer from Claude, or null when AI is off or the call failed (callers then use their rule-based fallback). */
export async function aiJson<T extends z.ZodType>(c: AiCall<T>): Promise<z.infer<T> | null> {
  if (!aiEnabled()) return null;
  const format = betaZodOutputFormat(c.schema);
  let messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: c.content }];
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await ai().beta.messages.create({
        model: aiModel(),
        max_tokens: c.maxTokens ?? 8000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: c.system,
        messages,
        output_config: { effort: c.effort ?? "medium", format },
        ...(c.webSearch ? { tools: [{ type: "web_search_20260318", name: "web_search", max_uses: 6 } as any] } : {}),
      });
      if (r.stop_reason === "pause_turn") { messages = [...messages, { role: "assistant", content: r.content as any }]; continue; } // server tool still working
      if (r.stop_reason === "schema_enforcement_failed") { await log(c, r.usage, false, "schema_enforcement_failed"); continue; } // discard and resend
      if (r.stop_reason !== "end_turn") { await log(c, r.usage, false, `stop_reason ${r.stop_reason}`); return null; }
      const texts = r.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text");
      const raw = texts[texts.length - 1]?.text;
      const parsed = raw ? c.schema.safeParse(JSON.parse(raw)) : null;
      if (!parsed?.success) { await log(c, r.usage, false, "output did not match the schema"); return null; }
      await log(c, r.usage, true);
      return parsed.data;
    } catch (e: any) {
      if (e instanceof SyntaxError) { await log(c, null, false, "unreadable JSON"); continue; }
      await log(c, null, false, e instanceof Anthropic.APIError ? `API ${e.status}: ${e.message}` : String(e?.message ?? e));
      return null;
    }
  }
  return null;
}

/** A file as a content block Claude can read: PDF and images directly, Excel/CSV/text as text */
export async function fileBlock(name: string, mime: string | null, buf: Buffer): Promise<Block | null> {
  const lower = name.toLowerCase();
  if (mime === "application/pdf" || lower.endsWith(".pdf"))
    return { type: "document", source: { type: "base64", media_type: "application/pdf", data: buf.toString("base64") }, title: name };
  const img = lower.match(/\.(png|jpe?g|gif|webp)$/)?.[1];
  if (img) return { type: "image", source: { type: "base64", media_type: `image/${img === "jpg" ? "jpeg" : img}` as any, data: buf.toString("base64") } };
  if (lower.endsWith(".xlsx")) {
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as any);
    const out: string[] = [];
    wb.eachSheet((ws) => { out.push(`# Sheet ${ws.name}`); ws.eachRow((row) => out.push((row.values as any[]).slice(1).map((v) => (v && typeof v === "object" ? v.result ?? v.text ?? "" : v ?? "")).join(" | "))); });
    return { type: "text", text: `File ${name}:\n${out.join("\n").slice(0, 60000)}` };
  }
  if (/\.(csv|txt|html?)$/.test(lower)) return { type: "text", text: `File ${name}:\n${buf.toString("utf8").slice(0, 60000)}` };
  return null;
}
