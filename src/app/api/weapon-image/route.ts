import { NextResponse } from "next/server";
import { checkFastRateLimit, getClientIpHash, SECURITY_HEADERS } from "@/lib/server/security";
import { loadHsvaluesCatalog, resolveSingleWeaponImage } from "@/lib/server/weaponCatalog";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const ipHash = getClientIpHash(req);
  if (!checkFastRateLimit(`wimg:${ipHash}`, 240, 60 * 1000)) {
    return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429, headers: SECURITY_HEADERS });
  }

  const url = new URL(req.url);
  const rawName = (url.searchParams.get("name") || "").trim();
  const forceFresh = url.searchParams.get("refresh") === "1";

  if (rawName.length < 2 || rawName.length > 160) {
    return NextResponse.json(
      { error: "Invalid weapon name length (2-160 characters)." },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const catalog = await loadHsvaluesCatalog(forceFresh);
    const payload = resolveSingleWeaponImage(rawName, catalog);
    return NextResponse.json(payload, { status: 200, headers: SECURITY_HEADERS });
  } catch (err: unknown) {
    console.error("weapon-image fetch error:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Failed to query weapon image catalog." },
      { status: 502, headers: SECURITY_HEADERS }
    );
  }
}
