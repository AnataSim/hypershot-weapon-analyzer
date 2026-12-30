// Server-only Firestore REST client authenticated as the dedicated Firebase Admin service user.
// Never imported by client components; uses server-only env vars FIREBASE_ADMIN_EMAIL & FIREBASE_ADMIN_PASSWORD.

const PROJECT_ID = "hypershot-weapon-analyzer";
const FIRESTORE_BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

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
    const errText = await res.text().catch(() => "");
    throw new Error(`Firebase service auth failed (${res.status}): ${errText.slice(0, 180)}`);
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
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (typeof val === "boolean") {
    return { booleanValue: val };
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return { nullValue: null };
    if (Number.isInteger(val) && Math.abs(val) <= Number.MAX_SAFE_INTEGER) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === "string") {
    return { stringValue: val };
  }
  if (Array.isArray(val)) {
    return {
      arrayValue: {
        values: val.map((item) => toFirestoreValue(item))
      }
    };
  }
  if (typeof val === "object") {
    const fields: Record<string, FirestoreValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function toFirestoreDocument(data: Record<string, unknown>): { fields: Record<string, FirestoreValue> } {
  const fields: Record<string, FirestoreValue> = {};
  for (const [k, v] of Object.entries(data)) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  return { fields };
}

function assertSafeDocId(id: string): string {
  const clean = id.trim();
  if (!clean || clean.length > 128 || clean.includes("/") || clean === "." || clean === "..") {
    throw new Error("Invalid document ID.");
  }
  return clean;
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
    const errText = await res.text().catch(() => "");
    throw new Error(`Firestore write failed (${res.status}): ${errText.slice(0, 240)}`);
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
    const errText = await res.text().catch(() => "");
    throw new Error(`Firestore delete failed (${res.status}): ${errText.slice(0, 240)}`);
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
          name: `projects/${PROJECT_ID}/databases/(default)/documents/weapons/${id}`,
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
      const errText = await res.text().catch(() => "");
      throw new Error(`Firestore batch commit failed (${res.status}): ${errText.slice(0, 240)}`);
    }
  }
}
