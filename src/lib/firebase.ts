import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  type Auth,
  type User
} from "firebase/auth";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  writeBatch,
  type Firestore,
  type Unsubscribe
} from "firebase/firestore";
import type { WeaponData } from "@/components/InputModal";
import type { TemplatePage } from "@/components/TemplateModal";

export const ADMIN_EMAIL = "rioagustiawan10188@gmail.com";

export const firebaseConfig = {
  projectId: "hypershot-weapon-analyzer",
  appId: "1:648732772438:web:c5dc00c46dc6d10e9dd3f7",
  storageBucket: "hypershot-weapon-analyzer.firebasestorage.app",
  apiKey: "AIzaSyBrVq4p5cRN-aRO674_2pgxGnSMpdgNLuk",
  authDomain: "hypershot-weapon-analyzer.firebaseapp.com",
  messagingSenderId: "648732772438"
};

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (!appInstance) {
    appInstance = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  }
  return appInstance;
}

export function getFirebaseAuth(): Auth {
  if (!authInstance) {
    authInstance = getAuth(getFirebaseApp());
  }
  return authInstance;
}

export function getFirebaseDb(): Firestore {
  if (!dbInstance) {
    dbInstance = getFirestore(getFirebaseApp());
  }
  return dbInstance;
}

export function isAdminUser(user: User | null | undefined): boolean {
  if (!user || !user.email) return false;
  return user.email.trim().toLowerCase() === ADMIN_EMAIL && user.emailVerified;
}

export async function signInWithGoogle(): Promise<User> {
  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuth();
  await signOut(auth);
}

export function subscribeAuth(cb: (user: User | null) => void): Unsubscribe {
  const auth = getFirebaseAuth();
  return onAuthStateChanged(auth, cb);
}

// Strip undefined keys recursively so Firestore setDoc never rejects optional fields
function stripUndefined<T>(val: T): T {
  if (Array.isArray(val)) {
    return val.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (val && typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return val;
}

export function subscribeWeapons(
  onData: (weapons: WeaponData[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  return onSnapshot(
    collection(db, "weapons"),
    (snap) => {
      const items: WeaponData[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as WeaponData;
        if (data && data.id) {
          items.push(data);
        }
      });
      onData(items);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export async function saveWeaponToCloud(weapon: WeaponData): Promise<void> {
  const db = getFirebaseDb();
  const clean = stripUndefined({ ...weapon, updatedAt: Date.now() });
  await setDoc(doc(db, "weapons", weapon.id), clean);
}

export async function saveWeaponsBatchToCloud(weapons: WeaponData[]): Promise<void> {
  if (weapons.length === 0) return;
  const db = getFirebaseDb();
  const now = Date.now();
  // Firestore writeBatch limit is 500 operations per commit
  for (let i = 0; i < weapons.length; i += 400) {
    const batch = writeBatch(db);
    const slice = weapons.slice(i, i + 400);
    for (const w of slice) {
      batch.set(doc(db, "weapons", w.id), stripUndefined({ ...w, updatedAt: now }));
    }
    await batch.commit();
  }
}

export async function deleteWeaponFromCloud(weaponId: string): Promise<void> {
  const db = getFirebaseDb();
  await deleteDoc(doc(db, "weapons", weaponId));
}

export function subscribeTemplatePages(
  onData: (pages: TemplatePage[]) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  return onSnapshot(
    collection(db, "templatePages"),
    (snap) => {
      const pages: TemplatePage[] = [];
      snap.forEach((docSnap) => {
        const data = docSnap.data() as TemplatePage;
        if (data && data.id) {
          pages.push(data);
        }
      });
      onData(pages);
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export async function saveTemplatePageToCloud(page: TemplatePage): Promise<void> {
  const db = getFirebaseDb();
  const clean = stripUndefined({ ...page, updatedAt: Date.now() });
  await setDoc(doc(db, "templatePages", page.id), clean);
}

export async function deleteTemplatePageFromCloud(pageId: string): Promise<void> {
  const db = getFirebaseDb();
  await deleteDoc(doc(db, "templatePages", pageId));
}

export interface CloudCalibrationPayload {
  thresholds: Record<string, Record<string, number[]>>;
  weights: Record<string, Record<string, number>>;
  tierColors: Record<string, string>;
  halfDirection: "smaller_better" | "larger_better";
  conflicts?: Record<string, Record<string, boolean>>;
  thresholdVersion?: number;
  updatedAt?: number;
}

export function subscribeCalibration(
  onData: (cfg: CloudCalibrationPayload | null) => void,
  onError?: (err: Error) => void
): Unsubscribe {
  const db = getFirebaseDb();
  return onSnapshot(
    doc(db, "appConfig", "calibration"),
    (docSnap) => {
      if (docSnap.exists()) {
        onData(docSnap.data() as CloudCalibrationPayload);
      } else {
        onData(null);
      }
    },
    (err) => {
      if (onError) onError(err);
    }
  );
}

export async function saveCalibrationToCloud(cfg: CloudCalibrationPayload): Promise<void> {
  const db = getFirebaseDb();
  const clean = stripUndefined({ ...cfg, updatedAt: Date.now() });
  await setDoc(doc(db, "appConfig", "calibration"), clean);
}
