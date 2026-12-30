import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import {
  getFirestore,
  collection,
  doc,
  onSnapshot,
  type Firestore,
  type Unsubscribe
} from "firebase/firestore";
import type { WeaponData } from "@/components/InputModal";
import type { TemplatePage } from "@/components/TemplateModal";
import { sendEncryptedAdminMutation } from "@/lib/clientCrypto";

export const firebaseConfig = {
  projectId: "hypershot-weapon-analyzer",
  appId: "1:648732772438:web:c5dc00c46dc6d10e9dd3f7",
  storageBucket: "hypershot-weapon-analyzer.firebasestorage.app",
  apiKey: "AIzaSyBrVq4p5cRN-aRO674_2pgxGnSMpdgNLuk",
  authDomain: "hypershot-weapon-analyzer.firebaseapp.com",
  messagingSenderId: "648732772438"
};

let appInstance: FirebaseApp | null = null;
let dbInstance: Firestore | null = null;

export function getFirebaseApp(): FirebaseApp {
  if (!appInstance) {
    appInstance = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
  }
  return appInstance;
}

export function getFirebaseDb(): Firestore {
  if (!dbInstance) {
    dbInstance = getFirestore(getFirebaseApp());
  }
  return dbInstance;
}

// Public read-only real-time listeners (visitors & admin)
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

// All writes route through the server API with AES-256-GCM encryption + HMAC-SHA256 signing
export async function saveWeaponToCloud(weapon: WeaponData): Promise<void> {
  await sendEncryptedAdminMutation("saveWeapon", weapon);
}

export async function saveWeaponsBatchToCloud(weapons: WeaponData[]): Promise<void> {
  if (weapons.length === 0) return;
  await sendEncryptedAdminMutation("saveWeaponsBatch", weapons);
}

export async function deleteWeaponFromCloud(weaponId: string): Promise<void> {
  await sendEncryptedAdminMutation("deleteWeapon", { id: weaponId });
}

export async function saveTemplatePageToCloud(page: TemplatePage): Promise<void> {
  await sendEncryptedAdminMutation("saveTemplatePage", page);
}

export async function deleteTemplatePageFromCloud(pageId: string): Promise<void> {
  await sendEncryptedAdminMutation("deleteTemplatePage", { id: pageId });
}

export async function saveCalibrationToCloud(cfg: CloudCalibrationPayload): Promise<void> {
  await sendEncryptedAdminMutation("saveCalibration", cfg);
}
