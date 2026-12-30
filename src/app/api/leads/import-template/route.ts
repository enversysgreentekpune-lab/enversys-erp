import { NextResponse } from "next/server";
import { apiUser, contentDisposition } from "@/lib/apiAuth";
import { importTemplate } from "@/lib/leadImport";

export async function GET() {
  const u = await apiUser();
  if (u instanceof NextResponse) return u;
  return new NextResponse(new Uint8Array(await importTemplate()), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": contentDisposition("Enversys enquiry import template.xlsx") } });
}
