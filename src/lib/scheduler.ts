// Runs the agents every AGENT_INTERVAL_MIN minutes (default 15) inside the web server, so no paid cron service is
// needed on a single-instance host. Set AGENT_SCHEDULER=off to disable (e.g. when an external cron calls
// POST /api/agents/run with the x-cron-secret header instead).
import { runFollowups } from "./leadAgent";
import { runRfqReminders } from "./rfq";
import { pollPurchaseMailbox } from "./mailbox";

let running = false;
export async function runAgents() {
  if (running) return { skipped: "already running" };
  running = true;
  try {
    const out: Record<string, unknown> = {};
    out.followups = await runFollowups().catch((e) => ({ error: String(e?.message ?? e) }));
    out.reminders = await runRfqReminders().catch((e) => ({ error: String(e?.message ?? e) }));
    out.mailbox = await pollPurchaseMailbox().catch((e) => ({ error: String(e?.message ?? e) }));
    return out;
  } finally { running = false; }
}

declare global { var __agentTimer: NodeJS.Timeout | undefined; }
export function startScheduler() {
  if ((process.env.AGENT_SCHEDULER ?? "on").toLowerCase() === "off" || global.__agentTimer) return;
  const min = Math.max(5, Number(process.env.AGENT_INTERVAL_MIN ?? 15));
  global.__agentTimer = setInterval(() => { runAgents().then((r) => console.log("[agents]", JSON.stringify(r))).catch(() => {}); }, min * 60000);
  global.__agentTimer.unref?.();
}
