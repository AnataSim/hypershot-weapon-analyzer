// Typed TypeScript bridge between TSX UI and the compiled Rust engine.
// Seluruh logika scoring, perfection, TTK 200 HP, spread 10-bar, traits,
// kalibrasi threshold, parser Discord, formatter copy, dan HTTP routing (/api/*)
// dijalankan oleh Rust (WebAssembly di browser + Axum native server di backend).

export const TIERS = ["F", "E", "D", "C", "B", "A", "S", "SS", "SS+", "WTF", "WTF+"] as const;

export const TIER_RANGES: Record<string, { min: number; max: number }> = {
  "F":    { min: 0,  max: 10 },
  "E":    { min: 10, max: 20 },
  "D":    { min: 20, max: 30 },
  "C":    { min: 30, max: 42 },
  "B":    { min: 42, max: 54 },
  "A":    { min: 54, max: 66 },
  "S":    { min: 66, max: 76 },
  "SS":   { min: 76, max: 85 },
  "SS+":  { min: 85, max: 92 },
  "WTF":  { min: 92, max: 97 },
  "WTF+": { min: 97, max: 100 }
};

export const SUB_LOADOUTS: Record<string, string[]> = {
  Primary: ["Rifle", "SMG", "Shotgun", "Sniper", "Misc"],
  Secondary: ["Pistol", "Automatic", "Shotgun", "Misc"]
};

export const STAT_KEYS = ["dps", "body", "hs", "rps", "ammo", "spread", "half"] as const;

// Misc sub-categories. Calibration, TTK mechanics and inference live in Rust
// (rust-engine/src/archetype.rs). This list only drives the UI pickers.
export interface MiscArchetypeMeta {
  id: string;
  label: string;
  summary: string;
  defaultFireMode: "Auto" | "Semi" | "Burst";
  spreadAscending: boolean;
  allowsStud: boolean;
}

export const MISC_ARCHETYPES: Record<"Primary" | "Secondary", MiscArchetypeMeta[]> = {
  Primary: [
    { id: "bow", label: "Bow", summary: "Shoot, nock the next arrow, shoot", defaultFireMode: "Semi", spreadAscending: false, allowsStud: false },
    { id: "explosive", label: "Explosive", summary: "Blast, reload shell by shell, blast", defaultFireMode: "Semi", spreadAscending: false, allowsStud: false },
    { id: "semi_laser", label: "Semi Laser", summary: "Long range, tap one at a time", defaultFireMode: "Semi", spreadAscending: false, allowsStud: false },
    { id: "auto_laser", label: "Auto Laser", summary: "Long range, hold and spam", defaultFireMode: "Auto", spreadAscending: false, allowsStud: false },
    { id: "shotgun", label: "Shotgun", summary: "Pellet spread, wider is better", defaultFireMode: "Auto", spreadAscending: true, allowsStud: true },
    { id: "minigun", label: "Minigun", summary: "3s spin-up before firing", defaultFireMode: "Auto", spreadAscending: false, allowsStud: false }
  ],
  Secondary: [
    { id: "drill", label: "Drill", summary: "Contact range, must touch the enemy", defaultFireMode: "Auto", spreadAscending: false, allowsStud: false },
    { id: "raygun", label: "Raygun", summary: "Semi, each hit explodes again", defaultFireMode: "Semi", spreadAscending: false, allowsStud: false },
    { id: "one_tap", label: "One-Tap", summary: "Semi spam, no explosion", defaultFireMode: "Semi", spreadAscending: false, allowsStud: false },
    { id: "one_tap_spread", label: "One-Tap Spread", summary: "Semi, several projectiles scatter", defaultFireMode: "Semi", spreadAscending: false, allowsStud: false },
    { id: "thrower", label: "Thrower", summary: "Mini shotgun, short reach", defaultFireMode: "Semi", spreadAscending: true, allowsStud: true },
    { id: "bomb", label: "Bomb", summary: "Few rounds, smaller RPG blast", defaultFireMode: "Semi", spreadAscending: false, allowsStud: false }
  ]
};

export function miscArchetypeLabel(loadout: string, id?: string | null): string | null {
  if (!id) return null;
  const list = MISC_ARCHETYPES[loadout as "Primary" | "Secondary"] || [];
  return list.find((a) => a.id === id)?.label ?? null;
}

export const RARITIES = ["Secret", "Mythic", "Legendary", "Epic", "Rare", "Uncommon", "Common"] as const;
export type Rarity = (typeof RARITIES)[number];

export const STAT_LABELS: Record<string, string> = {
  dps: "DPS",
  body: "Body",
  hs: "HS",
  rps: "RPS",
  ammo: "Ammo",
  spread: "Spread",
  half: "Half"
};

export const DEFAULT_TIER_COLORS: Record<string, string> = {
  "F":    "#4b5563",
  "E":    "#6b7280",
  "D":    "#15803d",
  "C":    "#22c55e",
  "B":    "#2563eb",
  "A":    "#0284c7",
  "S":    "#9333ea",
  "SS":   "#eab308",
  "SS+":  "#f59e0b",
  "WTF":  "linear-gradient(135deg, #ef4444, #f97316)",
  "WTF+": "linear-gradient(135deg, #ec4899, #8b5cf6, #06b6d4, #22c55e, #eab308)"
};

export const DEFAULT_WEIGHTS: Record<string, Record<string, number>> = {
  "Primary:Rifle":       { dps: 35, spread: 20, rps: 15, body: 10, hs: 10, ammo: 5, half: 5 },
  "Primary:SMG":         { dps: 35, spread: 20, rps: 15, body: 10, hs: 10, ammo: 5, half: 5 },
  "Secondary:Pistol":    { dps: 35, spread: 20, rps: 15, body: 10, hs: 10, ammo: 5, half: 5 },
  "Secondary:Automatic": { dps: 35, spread: 20, rps: 15, body: 10, hs: 10, ammo: 5, half: 5 },
  "Primary:Sniper":      { dps: 20, body: 20, hs: 25, spread: 15, rps: 10, ammo: 10, half: 0 },
  "Primary:Shotgun":     { dps: 20, body: 20, hs: 25, spread: 15, rps: 10, ammo: 10, half: 0 },
  "Secondary:Shotgun":   { dps: 20, body: 20, hs: 25, spread: 15, rps: 10, ammo: 10, half: 0 },
  "Primary:Misc":        { dps: 30, body: 15, hs: 15, rps: 15, spread: 15, ammo: 10, half: 0 },
  "Secondary:Misc":      { dps: 30, body: 15, hs: 15, rps: 15, spread: 15, ammo: 10, half: 0 }
};

export const THRESHOLD_SCORES = [5, 25, 36, 48, 60, 71, 80.5, 88.5, 94.5, 98.5];

export const DEFAULT_THRESHOLDS: Record<string, Record<string, number[]>> = {
  "Primary:Rifle": {
    dps:    [320, 410, 467, 526, 549, 558, 575, 600, 680, 760],
    body:   [25,  35,  42,  46,  50,  56,  62,  68,  72,  75],
    hs:     [40,  52,  60,  68,  78,  85,  92,  100, 110, 120],
    rps:    [6.0, 8.0, 9.0, 10.2, 11.0, 12.0, 12.8, 13.8, 14.5, 16.0],
    ammo:   [12,  18,  24,  28,  30,  33,  36,  40,  50,  60],
    spread: [4.5, 3.0, 2.25, 1.5, 1.0, 0.75, 0.5, 0.25, 0.1, 0.0],
    half:   [95,  70,  50,  38,  25,  15,  8,   4,   1,   0]
  },
  "Primary:SMG": {
    dps:    [420, 500, 550, 590, 625, 720, 800, 845, 873, 920],
    body:   [20,  28,  37,  44,  48,  52,  56,  60,  65,  72],
    hs:     [30,  42,  52,  58,  63,  68,  72,  78,  85,  95],
    rps:    [8.0, 10.0, 11.5, 13.0, 14.5, 16.5, 17.3, 17.8, 18.2, 20.0],
    ammo:   [20,  25,  30,  34,  38,  40,  45,  50,  60,  75],
    spread: [4.5, 3.0, 2.25, 1.5, 1.0, 0.75, 0.5, 0.25, 0.1, 0.0],
    half:   [95,  70,  50,  38,  25,  15,  8,   4,   1,   0]
  },
  "Primary:Shotgun": {
    dps:    [260, 360, 420, 480, 520, 550, 575, 600, 640, 700],
    body:   [40,  50,  60,  90,  140, 200, 260, 300, 350, 420],
    hs:     [45,  55,  60,  100, 160, 240, 310, 368, 420, 500],
    rps:    [0.8, 1.1, 1.3, 1.7, 2.5, 4.0, 6.0, 8.0, 10.0, 12.0],
    ammo:   [2,   4,   6,   8,   12,  20,  32,  45,  60,  80],
    spread: [0.5, 1.5, 2.25, 3.2, 4.2, 5.2, 6.0, 6.8, 7.4, 8.0],
    half:   [95,  70,  50,  38,  25,  15,  8,   4,   1,   0]
  },
  "Primary:Sniper": {
    dps:    [130, 183, 214, 240, 265, 290, 315, 340, 357, 400],
    body:   [95,  130, 150, 170, 190, 210, 230, 245, 250, 280],
    hs:     [180, 240, 270, 280, 290, 295, 298, 300, 320, 360],
    rps:    [0.7, 1.1, 1.4, 1.5, 1.7, 2.0, 2.3, 2.7, 3.2, 4.0],
    ammo:   [1,   3,   5,   6,   7,   8,   9,   10,  12,  15],
    spread: [4.5, 3.0, 2.25, 1.5, 1.0, 0.75, 0.5, 0.25, 0.1, 0.0],
    half:   [95,  70,  50,  38,  25,  15,  8,   4,   1,   0]
  },
  "Primary:Misc": {
    dps:    [180, 260, 340, 430, 500, 580, 640, 667, 750, 833],
    body:   [25,  35,  45,  50,  60,  75,  95,  120, 150, 200],
    hs:     [35,  50,  60,  65,  80,  100, 130, 165, 210, 270],
    rps:    [2.0, 4.0, 6.5, 9.0, 11.0, 12.5, 13.3, 15.0, 16.7, 19.0],
    ammo:   [4,   12,  25,  40,  55,  68,  80,  110, 150, 220],
    spread: [4.5, 3.0, 2.25, 1.5, 1.0, 0.75, 0.5, 0.25, 0.1, 0.0],
    half:   [95,  70,  50,  38,  25,  15,  8,   4,   1,   0]
  },
  "Secondary:Pistol": {
    dps:    [260, 360, 438, 475, 520, 580, 650, 720, 800, 890],
    body:   [35,  55,  70,  80,  90,  105, 120, 140, 160, 185],
    hs:     [70,  110, 150, 165, 185, 205, 230, 260, 295, 330],
    rps:    [3.5, 5.0, 6.2, 7.2, 8.5, 10.0, 11.8, 13.5, 15.5, 18.0],
    ammo:   [6,   9,   12,  15,  18,  22,  26,  32,  38,  45],
    spread: [4.5, 3.0, 2.25, 1.5, 1.0, 0.75, 0.5, 0.25, 0.1, 0.0],
    half:   [95,  70,  50,  38,  25,  15,  8,   4,   1,   0]
  },
  "Secondary:Automatic": {
    dps:    [310, 410, 475, 530, 590, 655, 725, 795, 860, 940],
    body:   [16,  22,  27,  32,  38,  46,  55,  64,  75,  88],
    hs:     [26,  36,  44,  52,  60,  72,  85,  98,  115, 135],
    rps:    [7.5, 9.5, 10.5, 11.8, 13.5, 15.2, 16.8, 18.2, 19.5, 21.5],
    ammo:   [15,  20,  25,  30,  36,  45,  55,  65,  80,  100],
    spread: [4.5, 3.0, 2.25, 1.5, 1.0, 0.75, 0.5, 0.25, 0.1, 0.0],
    half:   [95,  70,  50,  38,  25,  15,  8,   4,   1,   0]
  },
  "Secondary:Shotgun": {
    dps:    [240, 340, 410, 475, 535, 610, 690, 770, 850, 930],
    body:   [130, 195, 240, 280, 315, 355, 405, 455, 515, 590],
    hs:     [180, 245, 290, 325, 350, 368, 415, 475, 540, 620],
    rps:    [0.8, 1.1, 1.3, 1.5, 1.7, 2.0, 2.4, 2.8, 3.2, 3.8],
    ammo:   [2,   3,   4,   5,   6,   8,   10,  12,  14,  18],
    spread: [0.5, 1.5, 2.25, 3.2, 4.2, 5.2, 6.0, 6.8, 7.4, 8.0],
    half:   [95,  70,  50,  38,  25,  15,  8,   4,   1,   0]
  },
  "Secondary:Misc": {
    dps:    [200, 290, 350, 415, 460, 510, 590, 670, 760, 860],
    body:   [40,  70,  90,  110, 130, 142, 155, 180, 210, 250],
    hs:     [60,  100, 130, 155, 175, 190, 205, 225, 235, 250],
    rps:    [1.0, 1.5, 2.0, 2.3, 2.6, 2.8, 3.0, 3.6, 4.4, 5.5],
    ammo:   [1,   3,   5,   8,   12,  16,  22,  30,  40,  55],
    spread: [4.5, 3.0, 2.25, 1.5, 1.0, 0.75, 0.5, 0.25, 0.1, 0.0],
    half:   [95,  70,  50,  38,  25,  15,  8,   4,   1,   0]
  }
};

export const FLY_SWATTER_RATES: Record<number, number> = { 0: 0, 1: 0.10, 2: 0.15, 3: 0.20 };
export const VAMPIRE_RATES: Record<number, number> = { 0: 0, 1: 0.10, 2: 0.20, 3: 0.30 };

export function subKey(loadout: string, subloadout: string, miscSubtype?: string | null): string {
  if (subloadout === "Misc" && miscSubtype) return `${loadout}:Misc:${miscSubtype}`;
  return `${loadout}:${subloadout}`;
}

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

// --- Zero-dependency Rust WebAssembly bridge ---

interface RustWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  wasm_alloc: (len: number) => number;
  wasm_dealloc: (ptr: number, len: number) => void;
  wasm_call: (opPtr: number, opLen: number, argPtr: number, argLen: number) => number;
  wasm_last_ptr: () => number;
  wasm_last_len: () => number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");

let wasmExports: RustWasmExports | null = null;
let initPromise: Promise<boolean> | null = null;

export function isRustReady(): boolean {
  return wasmExports !== null;
}

export async function initRustEngine(): Promise<boolean> {
  if (wasmExports) return true;
  if (typeof window === "undefined") return false;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const url = "/hypershot_engine.wasm?v=2.2.0";
    try {
      const res = await fetch(url, { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);

      let instance: WebAssembly.Instance;
      if (typeof WebAssembly.instantiateStreaming === "function") {
        try {
          const out = await WebAssembly.instantiateStreaming(res.clone(), {});
          instance = out.instance;
        } catch {
          const bytes = await res.arrayBuffer();
          const out = await WebAssembly.instantiate(bytes, {});
          instance = out.instance;
        }
      } else {
        const bytes = await res.arrayBuffer();
        const out = await WebAssembly.instantiate(bytes, {});
        instance = out.instance;
      }

      wasmExports = instance.exports as RustWasmExports;
      return true;
    } catch (err) {
      initPromise = null;
      throw err;
    }
  })();

  return initPromise;
}

function callRust<T = unknown>(op: string, payload: unknown): T {
  if (!wasmExports) {
    throw new Error(`Rust WebAssembly engine is not ready for operation "${op}".`);
  }

  const opBytes = encoder.encode(op);
  const argBytes = encoder.encode(JSON.stringify(payload === undefined ? null : payload));
  const opPtr = wasmExports.wasm_alloc(opBytes.length);
  const argPtr = wasmExports.wasm_alloc(argBytes.length);

  try {
    let mem = new Uint8Array(wasmExports.memory.buffer);
    mem.set(opBytes, opPtr);
    mem.set(argBytes, argPtr);

    const rc = wasmExports.wasm_call(opPtr, opBytes.length, argPtr, argBytes.length);
    const outPtr = wasmExports.wasm_last_ptr();
    const outLen = wasmExports.wasm_last_len();
    mem = new Uint8Array(wasmExports.memory.buffer);
    const outText = decoder.decode(mem.subarray(outPtr, outPtr + outLen));
    const parsed = JSON.parse(outText);

    if (rc !== 0) {
      throw new Error(parsed?.error || `Rust engine error on operation "${op}".`);
    }
    return parsed as T;
  } finally {
    wasmExports.wasm_dealloc(opPtr, opBytes.length);
    wasmExports.wasm_dealloc(argPtr, argBytes.length);
  }
}

// --- Public Rust-backed operations ---

export function computeSpreadMetrics(spreadInput: number[] | number | null) {
  if (!isRustReady()) return null;
  return callRust<any>("computeSpreadMetrics", spreadInput);
}

export function scoreStat(value: number | null, thresholdValues: number[], lowerIsBetter = false) {
  return callRust<number | null>("scoreStat", {
    value: value ?? null,
    thresholds: thresholdValues,
    lowerIsBetter: Boolean(lowerIsBetter)
  });
}

export function tierFromScore(score: number) {
  return callRust<string>("tierFromScore", Number(score) || 0);
}

export function perfectionFromScore(score: number, tier?: string) {
  return callRust<number>("perfectionFromScore", {
    score: Number(score) || 0,
    tier: tier || null
  });
}

export function simulateTtk200(statsObj: Record<string, number | null>, fireMode = "Auto") {
  return callRust<any>("simulateTtk200", {
    stats: statsObj || {},
    fireMode: fireMode || "Auto"
  });
}

export function analyzeWeapon(
  weapon: any,
  settings: any,
  traits: { flySwatter?: number; vampire?: number } | null = null
) {
  return callRust<any>("analyzeWeapon", {
    weapon,
    settings: settings || {},
    traits: traits || null
  });
}

export function analyzeWeaponsBatch(
  weapons: any[],
  settings: any,
  traits: { flySwatter?: number; vampire?: number } | null = null
) {
  if (!Array.isArray(weapons) || weapons.length === 0) return [];
  return callRust<any[]>("analyzeWeaponsBatch", {
    weapons,
    settings: settings || {},
    traits: traits || null
  });
}

export function parseWeaponTextBlock(rawText: string) {
  return callRust<any[]>("parseWeaponTextBlock", String(rawText || ""));
}

export function calibrateThresholdsForSubLoadout(
  weapons: any[],
  currentSettings: any,
  loadout: string,
  subloadout: string,
  miscSubtype: string | null = null
) {
  return callRust<{ thresholds: Record<string, number[]>; conflicts: Record<string, boolean> }>(
    "calibrateThresholdsForSubLoadout",
    {
      weapons: weapons || [],
      settings: currentSettings || {},
      loadout,
      subloadout,
      miscSubtype
    }
  );
}

// Default thresholds/weights for any key, including Misc archetype keys,
// read straight from the Rust tables.
export function defaultCalibrationFor(key: string): {
  thresholds: Record<string, number[]>;
  weights: Record<string, number>;
} | null {
  if (!isRustReady()) return null;
  return callRust("defaultCalibrationFor", key);
}

export function formatWeaponCopyText(w: any) {
  return callRust<string>("formatWeaponCopyText", w);
}

export function formatAllWeaponsCopyText(
  analyzedWeapons: any[],
  eventTitle = "Christmas Event",
  mode = "Event",
  worthNote = ""
) {
  return callRust<string>("formatAllWeaponsCopyText", {
    weapons: analyzedWeapons || [],
    eventTitle,
    mode,
    worthNote
  });
}

export interface CompareRankingItem {
  rank: number;
  slotIdx: number;
  id: string;
  displayName: string;
  displayTier: string;
  displayPerfection: number;
  finalScore: number;
  statWins: number;
  totalDimensions: number;
  winLabels: string[];
  scoreDeltaFromBest: number;
  tierStepsFromBest: number;
}

export interface CompareTableRowMeta {
  key: string;
  label: string;
  winnerSlots: number[];
  isTie: boolean;
  deltaLabel: string;
}

export interface CompareVerdictSummary {
  isTie: boolean;
  winnerSlot: number;
  winnerName: string;
  winnerTier: string;
  winnerPerfection: number;
  winnerScore: number;
  winnerStatWins: number;
  totalDimensions: number;
  runnerUpSlot: number;
  runnerUpName: string;
  runnerUpTier: string;
  tierGapSteps: number;
  scoreMargin: number;
  headline: string;
  reasons: string[];
}

export interface StudSamplePoint {
  studs: number;
  damagePct: number;
  dps: number | null;
  body: number | null;
  hs: number | null;
  ttkAvg: number | null;
  shotsBody: number | null;
  shotsHead: number | null;
}

export interface StudAnalysisResult {
  enabled: boolean;
  startStuds: number;
  endStuds: number;
  minDamagePct: number;
  dropPct: number;
  startTier: string;
  retainTier: string;
  rangeScore: number;
  rangeTier: string;
  rangePerfection: number;
  closeWeightPct: number;
  farWeightPct: number;
  midStuds: number;
  midDamagePct: number;
  optimalKillStuds: number | null;
  baseShotsBody: number | null;
  farShotsBody: number | null;
  keepsKillBreakpoint: boolean;
  summaryNote: string;
  samples: StudSamplePoint[];
}

export interface StudComparisonSeries {
  slotIdx: number;
  displayName: string;
  hasStudFalloff: boolean;
  startStuds: number;
  endStuds: number;
  minDamagePct: number;
  optimalKillStuds: number | null;
  keepsKillBreakpoint: boolean;
  rangeScore: number;
  rangeTier: string;
  closeScore: number;
  farScore: number;
  samples: StudSamplePoint[];
}

export interface StudComparisonResult {
  checkpoints: number[];
  series: StudComparisonSeries[];
  crossoverNote: string | null;
}

export interface CompareWeaponsVerdictResult {
  ranking: CompareRankingItem[];
  rows: CompareTableRowMeta[];
  verdict: CompareVerdictSummary | null;
  studComparison: StudComparisonResult | null;
}

export function compareWeaponsVerdict(analyzedWeapons: any[]): CompareWeaponsVerdictResult | null {
  if (!isRustReady() || !Array.isArray(analyzedWeapons) || analyzedWeapons.length === 0) {
    return null;
  }
  return callRust<CompareWeaponsVerdictResult>("compareWeaponsVerdict", analyzedWeapons);
}

export function previewStudConfig(params: {
  stats: Record<string, number | null>;
  fireMode?: string;
  startStuds: number;
  endStuds: number;
  minDamagePct: number;
}): {
  studAnalysis: StudAnalysisResult;
  afterStats: { dps: number | null; body: number | null; hs: number | null };
} | null {
  if (!isRustReady()) return null;
  return callRust("previewStudConfig", params);
}
