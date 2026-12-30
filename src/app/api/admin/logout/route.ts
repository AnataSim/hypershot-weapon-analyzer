import { NextResponse } from "next/server";
import {
  assertSameOrigin,
  buildSessionCookieHeader,
  SECURITY_HEADERS
} from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!assertSameOrigin(req)) {
    return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403, headers: SECURITY_HEADERS });
  }
  const res = NextResponse.json({ ok: true, isAdmin: false }, { status: 200, headers: SECURITY_HEADERS });
  res.headers.set("Set-Cookie", buildSessionCookieHeader("", 0));
  return res;
}
