import { NextResponse } from "next/server";
import { safeJsonParse } from "@/lib/safeUrl";
import {
  checkFastRateLimit,
  getClientIpHash,
  PayloadTooLargeError,
  readBodyBounded,
  SECURITY_HEADERS
} from "@/lib/server/security";
import {
  HSVALUES_HOST_MARKER,
  loadHsvaluesCatalog,
  resolveSingleWeaponImage
} from "@/lib/server/weaponCatalog";

export const dynamic = "force-dynamic";

interface SyncItemReq {
  id?: unknown;
  name?: unknown;
  imageUrl?: unknown;
}

export async function POST(req: Request) {
  const ipHash = getClientIpHash(req);
  if (!checkFastRateLimit(`wsync:${ipHash}`, 30, 60 * 1000)) {
    return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429, headers: SECURITY_HEADERS });
  }

  let rawBody: string;
  try {
    rawBody = await readBodyBounded(req, 256_000);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json({ error: "Payload too large." }, { status: 413, headers: SECURITY_HEADERS });
    }
    return NextResponse.json({ error: "Failed to read request body." }, { status: 400, headers: SECURITY_HEADERS });
  }

  let body: { weapons?: SyncItemReq[]; refresh?: boolean };
  try {
    body = safeJsonParse(rawBody || "{}");
  } catch {
    return NextResponse.json({ error: "Malformed JSON body." }, { status: 400, headers: SECURITY_HEADERS });
  }

  const list = Array.isArray(body.weapons) ? body.weapons : [];
  if (list.length > 500) {
    return NextResponse.json(
      { error: "Batch size exceeds maximum of 500 weapons." },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  try {
    const catalog = await loadHsvaluesCatalog(Boolean(body.refresh));
    const results = list.map((item) => {
      const id = typeof item?.id === "string" ? item.id.slice(0, 128) : "";
      const name = typeof item?.name === "string" ? item.name.trim().slice(0, 160) : "";
      const curImg = typeof item?.imageUrl === "string" ? item.imageUrl : "";
      const resolved = name.length >= 2
        ? resolveSingleWeaponImage(name, catalog)
        : { matchedName: null, rarity: null, imageUrl: null, confidence: 0 };

      const currentIsHsvalues =
        curImg.includes(HSVALUES_HOST_MARKER) || curImg.startsWith("/api/weapon-cutout?u=");
      const isManualCutout = curImg.startsWith("data:image/");
      const clearInvalid = !resolved.imageUrl && currentIsHsvalues && !isManualCutout;

      return {
        id,
        matchedName: resolved.matchedName,
        rarity: resolved.rarity,
        imageUrl: resolved.imageUrl,
        confidence: resolved.confidence,
        clearInvalid
      };
    });

    return NextResponse.json(
      { catalogCount: catalog.length, results },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err: unknown) {
    console.error("weapon-images/sync error:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Failed to synchronize weapon image catalog." },
      { status: 502, headers: SECURITY_HEADERS }
    );
  }
}
