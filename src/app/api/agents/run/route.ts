// Run the agents now (external cron alternative to the built-in scheduler): POST with header x-cron-secret: CRON_SECRET
import { NextRequest, NextResponse } from "next/server";
import { safeEqual } from "@/lib/apiAuth";
import { runAgents } from "@/lib/scheduler";

export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || !safeEqual(req.headers.get("x-cron-secret") ?? "", secret)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json({ ok: true, ...(await runAgents()) });
}
