// Server-only Firestore REST client authenticated as the dedicated Firebase Admin service user.
// Includes atomic distributed locks (`exists: false`), optimistic concurrency (`updateTime`),
// one-time admin code burn, server-side session revocation, and cross-instance brute-force lockouts.

const PROJECT_ID = "hypershot-weapon-analyzer";
const DOCS_ROOT = `projects/${PROJECT_ID}/databases/(default)/documents`;
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/${DOCS_ROOT}`;

interface CachedToken {
  idToken: string;
  expiresAt: number;
}

let cachedAuthToken: CachedToken | null = null;

async function getServiceIdToken(): Promise<string> {
  const now = Date.now();
  if (cachedAuthToken && cachedAuthToken.expiresAt > now + 60_000) {
    return cachedAuthToken.idToken;
  }

  const apiKey = process.env.FIREBASE_WEB_API_KEY?.trim();
  const email = process.env.FIREBASE_ADMIN_EMAIL?.trim();
  const password = process.env.FIREBASE_ADMIN_PASSWORD;
  if (!apiKey || !email || !password) {
    throw new Error("Server Firebase service credentials are not configured.");
  }

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    }
  );
  if (!res.ok) {
    throw new Error(`Firebase service authentication failed (${res.status}).`);
  }
  const data = (await res.json()) as { idToken: string; expiresIn: string };
  const ttlSec = Math.max(300, Number(data.expiresIn) || 3600);
  cachedAuthToken = {
    idToken: data.idToken,
    expiresAt: now + ttlSec * 1000
  };
  return data.idToken;
}

type FirestoreValue =
  | { nullValue: null }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { stringValue: string }
  | { arrayValue: { values?: FirestoreValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreValue> } };

function toFirestoreValue(val: unknown): FirestoreValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return { nullValue: null };
    if (Number.isInteger(val) && Math.abs(val) <= Number.MAX_SAFE_INTEGER) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof val === "object") {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined && k !== "__proto__" && k !== "constructor" && k !== "prototype") {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function fromFirestoreValue(v: Record<string, unknown> | undefined): unknown {
  if (!v) return null;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return Boolean(v.booleanValue);
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("stringValue" in v) return String(v.stringValue);
  if ("arrayValue" in v) {
    const arr = (v.arrayValue as { values?: Record<string, unknown>[] })?.values || [];
    return arr.map((item) => fromFirestoreValue(item));
  }
  if ("mapValue" in v) {
    const fields = (v.mapValue as { fields?: Record<string, Record<string, unknown>> })?.fields || {};
    const out: Record<string, unknown> = {};
    for (const [k, fv] of Object.entries(fields)) {
      if (k !== "__proto__" && k !== "constructor" && k !== "prototype") {
        out[k] = fromFirestoreValue(fv);
      }
    }
    return out;
  }
  return null;
}

function toFirestoreDocument(data: Record<string, unknown>): { fields: Record<string, FirestoreValue> } {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined && k !== "__proto__" && k !== "constructor" && k !== "prototype") {
      fields[k] = toFirestoreValue(v);
    }
  }
  return { fields };
}

const SAFE_DOC_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

export function assertSafeDocId(id: string): string {
  const clean = id.trim();
  if (!SAFE_DOC_ID_RE.test(clean)) {
    throw new Error("Invalid document ID format.");
  }
  return clean;
}

async function getPrivateSecurityDoc(subPath: string): Promise<{
  exists: boolean;
  data: Record<string, unknown>;
  updateTime?: string;
}> {
  const token = await getServiceIdToken();
  const res = await fetch(`${FIRESTORE_BASE}/_adminSecurity/${subPath}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store"
  });
  if (res.status === 404) {
    return { exists: false, data: {} };
  }
  if (!res.ok) {
    throw new Error(`Security state read failed (${res.status}).`);
  }
  const raw = (await res.json()) as {
    fields?: Record<string, Record<string, unknown>>;
    updateTime?: string;
  };
  const out: Record<string, unknown> = {};
  for (const [k, fv] of Object.entries(raw.fields || {})) {
    out[k] = fromFirestoreValue(fv);
  }
  return { exists: true, data: out, updateTime: raw.updateTime };
}

/**
 * Globally atomic one-time claim using Firestore `currentDocument: { exists: false }`.
 * Returns `true` strictly once across all serverless instances/regions, and `false` if already claimed.
 */
export async function claimSingleUseTokenAtomically(
  bucket: "consumedCodes" | "replays",
  tokenHashHex: string,
  metadata: Record<string, unknown>
): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(tokenHashHex)) {
    throw new Error("Invalid token hash.");
  }
  const token = await getServiceIdToken();
  const docName = `${DOCS_ROOT}/_adminSecurity/state/${bucket}/${tokenHashHex}`;
  const res = await fetch(`${FIRESTORE_BASE}:commit`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: docName,
            fields: toFirestoreDocument({ ...metadata, claimedAt: Date.now() }).fields
          },
          currentDocument: { exists: false }
        }
      ]
    })
  });

  if (res.ok) return true;
  if (res.status === 409) return false;
  if (res.status === 400) {
    const errText = await res.text().catch(() => "");
    if (errText.includes("FAILED_PRECONDITION") || errText.includes("ALREADY_EXISTS")) {
      return false;
    }
    throw new Error(`Atomic token claim invalid request: ${errText.slice(0, 200)}`);
  }
  throw new Error(`Atomic token claim failed (${res.status}).`);
}

export async function isCodeAlreadyConsumed(codeFingerprintHex: string): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(codeFingerprintHex)) return true;
  const doc = await getPrivateSecurityDoc(`state/consumedCodes/${codeFingerprintHex}`);
  return doc.exists;
}

// Persistent cross-instance failed-login tracker & lockout
export async function checkDistributedLoginLockout(ipHashHex: string): Promise<{
  allowed: boolean;
  retryAfterSec?: number;
}> {
  const now = Date.now();
  const [ipDoc, globalDoc] = await Promise.all([
    getPrivateSecurityDoc(`state/lockouts/ip_${ipHashHex}`),
    getPrivateSecurityDoc("state/lockouts/global_login")
  ]);

  const ipLockedUntil = Number(ipDoc.data.lockedUntil || 0);
  if (ipLockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.ceil((ipLockedUntil - now) / 1000) };
  }
  const globalLockedUntil = Number(globalDoc.data.lockedUntil || 0);
  if (globalLockedUntil > now) {
    return { allowed: false, retryAfterSec: Math.ceil((globalLockedUntil - now) / 1000) };
  }
  return { allowed: true };
}

export async function recordDistributedLoginFailure(ipHashHex: string): Promise<void> {
  const token = await getServiceIdToken();
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;

  const updateBucket = async (docKey: string, maxAttempts: number) => {
    const cur = await getPrivateSecurityDoc(`state/lockouts/${docKey}`);
    const windowStart = Number(cur.data.windowStart || 0);
    const inWindow = now - windowStart < windowMs;
    const fails = (inWindow ? Number(cur.data.fails || 0) : 0) + 1;
    const lockedUntil = fails >= maxAttempts ? now + windowMs : 0;

    await fetch(`${FIRESTORE_BASE}/_adminSecurity/state/lockouts/${docKey}`, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(
        toFirestoreDocument({
          fails,
          windowStart: inWindow ? windowStart : now,
          lockedUntil,
          updatedAt: now
        })
      )
    });
  };

  await Promise.all([
    updateBucket(`ip_${ipHashHex}`, 5),
    updateBucket("global_login", 20)
  ]);
}

export async function clearDistributedLoginFailures(ipHashHex: string): Promise<void> {
  const token = await getServiceIdToken();
  await fetch(`${FIRESTORE_BASE}/_adminSecurity/state/lockouts/ip_${ipHashHex}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` }
  }).catch(() => {});
}

// Server-side active Admin session registry (enables instant post-logout revocation across all regions)
let cachedActiveSession: { sidHash: string | null; expSec: number; fetchedAt: number } | null = null;

export async function registerActiveAdminSession(sidHashHex: string, expSec: number): Promise<void> {
  const token = await getServiceIdToken();
  await fetch(`${FIRESTORE_BASE}/_adminSecurity/activeSession`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(
      toFirestoreDocument({
        sidHash: sidHashHex,
        expSec,
        updatedAt: Date.now()
      })
    )
  });
  cachedActiveSession = { sidHash: sidHashHex, expSec, fetchedAt: Date.now() };
}

export async function revokeActiveAdminSession(): Promise<void> {
  cachedActiveSession = { sidHash: null, expSec: 0, fetchedAt: Date.now() };
  const token = await getServiceIdToken();
  await fetch(`${FIRESTORE_BASE}/_adminSecurity/activeSession`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` }
  }).catch(() => {});
}

export async function verifyServerSideSessionActive(
  sidHashHex: string,
  bypassCache = false
): Promise<boolean> {
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  if (!bypassCache && cachedActiveSession && now - cachedActiveSession.fetchedAt < 3_000) {
    return cachedActiveSession.sidHash === sidHashHex && cachedActiveSession.expSec > nowSec;
  }
  const doc = await getPrivateSecurityDoc("activeSession");
  if (!doc.exists) {
    cachedActiveSession = { sidHash: null, expSec: 0, fetchedAt: now };
    return false;
  }
  const storedHash = typeof doc.data.sidHash === "string" ? doc.data.sidHash : null;
  const expSec = Number(doc.data.expSec || 0);
  cachedActiveSession = { sidHash: storedHash, expSec, fetchedAt: now };
  return storedHash === sidHashHex && expSec > nowSec;
}

export async function adminSetDoc(
  collection: "weapons" | "templatePages" | "appConfig",
  docId: string,
  data: Record<string, unknown>
): Promise<void> {
  const safeId = assertSafeDocId(docId);
  const token = await getServiceIdToken();
  const url = `${FIRESTORE_BASE}/${collection}/${encodeURIComponent(safeId)}`;
  const body = toFirestoreDocument({ ...data, updatedAt: Date.now() });

  const res = await fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    throw new Error(`Firestore write rejected (${res.status}).`);
  }
}

export async function adminDeleteDoc(
  collection: "weapons" | "templatePages" | "appConfig",
  docId: string
): Promise<void> {
  const safeId = assertSafeDocId(docId);
  const token = await getServiceIdToken();
  const url = `${FIRESTORE_BASE}/${collection}/${encodeURIComponent(safeId)}`;
  const res = await fetch(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Firestore delete rejected (${res.status}).`);
  }
}

export async function adminBatchSetWeapons(weapons: Record<string, unknown>[]): Promise<void> {
  if (weapons.length === 0) return;
  const token = await getServiceIdToken();
  const now = Date.now();

  for (let i = 0; i < weapons.length; i += 200) {
    const slice = weapons.slice(i, i + 200);
    const writes = slice.map((w) => {
      const id = assertSafeDocId(String(w.id || ""));
      return {
        update: {
          name: `${DOCS_ROOT}/weapons/${id}`,
          fields: toFirestoreDocument({ ...w, updatedAt: now }).fields
        }
      };
    });

    const res = await fetch(`${FIRESTORE_BASE}:commit`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ writes })
    });

    if (!res.ok) {
      throw new Error(`Firestore batch commit rejected (${res.status}).`);
    }
  }
}
