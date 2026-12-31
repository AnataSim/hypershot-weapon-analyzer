"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import {
  TIERS,
  SUB_LOADOUTS,
  STAT_KEYS,
  STAT_LABELS,
  DEFAULT_TIER_COLORS,
  DEFAULT_WEIGHTS,
  DEFAULT_THRESHOLDS,
  subKey,
  MISC_ARCHETYPES,
  RARITIES,
  defaultCalibrationFor,
  initRustEngine,
  analyzeWeapon,
  analyzeWeaponsBatch,
  compareWeaponsVerdict,
  calibrateThresholdsForSubLoadout,
  formatWeaponCopyText,
  formatAllWeaponsCopyText,
  StudAnalysisResult
} from "@/lib/engine";
import { TierBadge } from "@/components/TierBadge";
import { SpreadChart, SpreadMetrics } from "@/components/SpreadChart";
import { InputModal, WeaponData } from "@/components/InputModal";
import { NerfBuffModal } from "@/components/NerfBuffModal";
import { AdminCodeModal } from "@/components/AdminCodeModal";
import { TemplateModal, TemplatePage, DEFAULT_TEMPLATE_PAGES } from "@/components/TemplateModal";
import { WeaponRadarChart, CompareSpreadLineChart, StudFalloffCompareChart, ChartWeaponItem } from "@/components/TelemetryCharts";
import { CompareLogoPicker, SingleWeaponLogoPicker } from "@/components/WeaponLogoPicker";
import { downloadElementAsPng } from "@/lib/exportFrameImage";
import {
  subscribeWeapons,
  saveWeaponToCloud,
  saveWeaponsBatchToCloud,
  deleteWeaponFromCloud,
  subscribeTemplatePages,
  saveTemplatePageToCloud,
  deleteTemplatePageFromCloud,
  subscribeCalibration,
  saveCalibrationToCloud
} from "@/lib/firebase";
import { checkAdminSession, logoutAdminSession } from "@/lib/clientCrypto";
import { resolveCleanWeaponImageSrc, safeJsonParse, sanitizeImageUrl, sanitizeTierColor } from "@/lib/safeUrl";

type TabType = "dashboard" | "stat-rank" | "detail" | "compare" | "tierlist" | "settings";
type SortByType = "score" | "ttk" | "dps" | "spread" | "name";

interface ToastItem {
  id: number;
  text: string;
  tone: "ok" | "err" | "info";
}

interface SettingsState {
  thresholds: Record<string, Record<string, number[]>>;
  weights: Record<string, Record<string, number>>;
  tierColors: Record<string, string>;
  halfDirection: "smaller_better" | "larger_better";
}

interface TtkSimResult {
  shotsBody: number;
  shotsHead: number;
  ttkBody: number;
  ttkHead: number;
  ttkAvg: number;
  ttkScore: number;
  ttkTier: string;
  ttkPerfection: number;
  ttkBonus: number;
  spinUp?: number;
  coldTtk?: number;
  mechanicNote?: string;
}

interface ArchetypeInfo {
  id: string;
  label: string;
  summary: string;
  rangeClass: string;
  spinUp: number;
  calibrationKey: string;
  spreadAscending: boolean;
}

interface VampireHealResult {
  level: number;
  ratePct: number;
  healBody: number | null;
  healHead: number | null;
  healPerSec: number | null;
}

interface AnalyzedWeapon extends WeaponData {
  spreadMetrics: SpreadMetrics | null;
  baseEval: {
    statResults: Record<string, { value: number | null; score: number | null; tier: string | null; perfection: number | null }>;
    ttkSim: TtkSimResult | null;
    score: number;
    tier: string;
    perfection: number;
  };
  falloffEval: {
    statResults: Record<string, { value: number | null; score: number | null; tier: string | null; perfection: number | null }>;
    ttkSim: TtkSimResult | null;
    score: number;
    tier: string;
    perfection: number;
  } | null;
  studAnalysis?: StudAnalysisResult | null;
  hasFalloff: boolean;
  vampireHeal: VampireHealResult | null;
  finalScore: number;
  systemTier: string;
  systemPerfection: number;
  displayTier: string;
  displayPerfection: number;
  miscSubtypeResolved?: string | null;
  miscSubtypeInferred?: boolean;
  archetype?: ArchetypeInfo | null;
}

const STORAGE_KEY = "hypershot_weapon_analyzer_v1";
const ADMIN_REMEMBER_KEY = "hs_admin_remembered_until";
const THRESHOLD_VERSION = 6;
const WEAPONS_RESET_VERSION = 2;

function createDefaultSettings(): SettingsState {
  return {
    thresholds: structuredClone(DEFAULT_THRESHOLDS),
    weights: structuredClone(DEFAULT_WEIGHTS),
    tierColors: { ...DEFAULT_TIER_COLORS },
    halfDirection: "smaller_better"
  };
}

export default function HomePage() {
  const [weapons, setWeapons] = useState<WeaponData[]>([]);
  const [templatePages, setTemplatePages] = useState<TemplatePage[]>(() => structuredClone(DEFAULT_TEMPLATE_PAGES));
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [editingTemplatePage, setEditingTemplatePage] = useState<TemplatePage | null>(null);
  const [confirmDeletePageId, setConfirmDeletePageId] = useState<string | null>(null);
  const [settings, setSettings] = useState<SettingsState>(() => createDefaultSettings());
  const [conflicts, setConflicts] = useState<Record<string, Record<string, boolean>>>({});
  const [hydrated, setHydrated] = useState(false);
  const [rustReady, setRustReady] = useState(false);

  const [tab, setTab] = useState<TabType>("dashboard");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [loadout, setLoadout] = useState<"All" | "Primary" | "Secondary">("All");
  const [subloadout, setSubloadout] = useState<string>("All");
  const [miscFilter, setMiscFilter] = useState<string>("All");
  const [flySwatter, setFlySwatter] = useState<0 | 1 | 2 | 3>(0);
  const [vampire, setVampire] = useState<0 | 1 | 2 | 3>(0);
  const [search, setSearch] = useState("");
  const [limitedFilter, setLimitedFilter] = useState<"all" | "limited" | "regular">("all");
  const [rarityFilter, setRarityFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<SortByType>("score");
  const [statTab, setStatTab] = useState<string>("dps");
  const [selectedWeaponId, setSelectedWeaponId] = useState<string>("");
  const [compareIds, setCompareIds] = useState<string[]>(["", "", ""]);
  const [compareMetricFilter, setCompareMetricFilter] = useState<string>("all");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingWeapon, setEditingWeapon] = useState<WeaponData | null>(null);
  const [balanceWeapon, setBalanceWeapon] = useState<WeaponData | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [cloudReady, setCloudReady] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedAll, setCopiedAll] = useState(false);
  const [downloadingFrame, setDownloadingFrame] = useState(false);
  const [hoveredTierCard, setHoveredTierCard] = useState<{
    weapon: AnalyzedWeapon;
    rank: number;
    left: number;
    top: number;
  } | null>(null);
  const [syncProgress, setSyncProgress] = useState<{
    active: boolean;
    done: number;
    total: number;
    found: number;
    percent: number;
    currentName: string;
  } | null>(null);
  const [splashFading, setSplashFading] = useState(false);
  const [splashGone, setSplashGone] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const layoutRef = useRef<HTMLDivElement | null>(null);
  const weaponListFrameRef = useRef<HTMLDivElement | null>(null);
  const bootImageAuditDoneRef = useRef(false);

  const showToast = (text: string, tone: "ok" | "err" | "info" = "info") => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-2), { id, text, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 2400);
  };

  useEffect(() => {
    setHoveredTierCard(null);
  }, [tab, activePageId, loadout, subloadout]);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileDrawerOpen(false);
    };
    window.addEventListener("keydown", onEsc);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onEsc);
    };
  }, [mobileDrawerOpen]);

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth > 960) {
        setMobileDrawerOpen(false);
      }
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  useEffect(() => {
    if (!isAdmin && tab === "settings") {
      setTab("dashboard");
    }
  }, [isAdmin, tab]);

  useEffect(() => {
    let alive = true;
    checkAdminSession().then((res) => {
      if (!alive) return;
      setIsAdmin(res.isAdmin);
      try {
        if (res.isAdmin) {
          localStorage.setItem(
            ADMIN_REMEMBER_KEY,
            String(res.expiresAt || Date.now() + 30 * 24 * 60 * 60 * 1000)
          );
        } else if (localStorage.getItem(ADMIN_REMEMBER_KEY)) {
          localStorage.removeItem(ADMIN_REMEMBER_KEY);
          showToast("Remembered Admin session ended. Sign in with a new 16-char code to edit.", "info");
        }
      } catch {
        // ignore storage errors
      }
    });

    const unsubWeapons = subscribeWeapons(
      (cloudWeapons) => {
        setWeapons(cloudWeapons);
        setCloudReady(true);
      },
      (err) => {
        console.warn("Firestore weapons listener:", err.message);
      }
    );

    const unsubPages = subscribeTemplatePages(
      (cloudPages) => {
        if (cloudPages.length > 0) {
          const hasBuiltIn = cloudPages.some((p) => p.id === "christmas-event");
          setTemplatePages(hasBuiltIn ? cloudPages : [...structuredClone(DEFAULT_TEMPLATE_PAGES), ...cloudPages]);
        }
      },
      (err) => {
        console.warn("Firestore pages listener:", err.message);
      }
    );

    const unsubCal = subscribeCalibration(
      (cfg) => {
        if (!cfg) return;
        const safeColors: Record<string, string> = {};
        for (const [tk, defC] of Object.entries(DEFAULT_TIER_COLORS)) {
          safeColors[tk] = sanitizeTierColor(cfg.tierColors?.[tk], defC);
        }
        setSettings((prev) => ({
          thresholds: { ...structuredClone(DEFAULT_THRESHOLDS), ...(cfg.thresholds || {}) },
          weights: { ...structuredClone(DEFAULT_WEIGHTS), ...(cfg.weights || {}) },
          tierColors: safeColors,
          halfDirection: cfg.halfDirection || prev.halfDirection
        }));
        if (cfg.conflicts) setConflicts(cfg.conflicts);
      },
      (err) => {
        console.warn("Firestore calibration listener:", err.message);
      }
    );

    return () => {
      alive = false;
      unsubWeapons();
      unsubPages();
      unsubCal();
    };
  }, []);

  useEffect(() => {
    if (!modalOpen && !balanceWeapon && !templateModalOpen) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [modalOpen, balanceWeapon, templateModalOpen]);

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if (modalOpen || templateModalOpen || balanceWeapon || adminModalOpen) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);

      if (e.key === "/" && !isTyping) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if ((e.key === "n" || e.key === "N") && isAdmin && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setEditingWeapon(null);
        setModalOpen(true);
      } else if (e.key === "Escape" && target === searchInputRef.current) {
        setSearch("");
        searchInputRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [modalOpen, templateModalOpen, balanceWeapon, adminModalOpen, isAdmin]);

  useEffect(() => {
    const t1 = setTimeout(() => setSplashFading(true), 680);
    const t2 = setTimeout(() => setSplashGone(true), 1050);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    initRustEngine()
      .then(() => {
        if (!cancelled) setRustReady(true);
      })
      .catch((err) => {
        console.error("Gagal memuat Rust Wasm engine:", err);
      });

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = safeJsonParse<Record<string, unknown>>(raw);
        if (Number(parsed.weaponsResetVersion || 0) < WEAPONS_RESET_VERSION) {
          setWeapons([]);
        } else if (Array.isArray(parsed.weapons)) {
          setWeapons(sanitizeImportedWeapons(parsed.weapons));
        }
        if (parsed.settings && typeof parsed.settings === "object") {
          const ps = parsed.settings as Record<string, unknown>;
          const mergedThresholds = {
            ...structuredClone(DEFAULT_THRESHOLDS),
            ...((ps.thresholds as Record<string, Record<string, number[]>>) || {})
          };
          if (Number(parsed.thresholdVersion || 1) < THRESHOLD_VERSION) {
            for (const k of Object.keys(DEFAULT_THRESHOLDS)) {
              mergedThresholds[k] = structuredClone((DEFAULT_THRESHOLDS as Record<string, Record<string, number[]>>)[k]);
            }
          }
          const safeColors: Record<string, string> = {};
          const rawColors = (ps.tierColors as Record<string, unknown>) || {};
          for (const [tk, defC] of Object.entries(DEFAULT_TIER_COLORS)) {
            safeColors[tk] = sanitizeTierColor(rawColors[tk], defC);
          }
          setSettings({
            thresholds: mergedThresholds,
            weights: {
              ...structuredClone(DEFAULT_WEIGHTS),
              ...((ps.weights as Record<string, Record<string, number>>) || {})
            },
            tierColors: safeColors,
            halfDirection: ps.halfDirection === "larger_better" ? "larger_better" : "smaller_better"
          });
        }
        if (Array.isArray(parsed.templatePages) && parsed.templatePages.length > 0) {
          const pages = parsed.templatePages as TemplatePage[];
          const hasBuiltIn = pages.some((p) => p.id === "christmas-event");
          setTemplatePages(hasBuiltIn ? pages : [...structuredClone(DEFAULT_TEMPLATE_PAGES), ...pages]);
        }
        if (parsed.conflicts && typeof parsed.conflicts === "object") {
          setConflicts(parsed.conflicts as Record<string, Record<string, boolean>>);
        }
      }
    } catch (err) {
      console.warn("Gagal memuat localStorage:", err);
    }
    setHydrated(true);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          weapons,
          templatePages,
          settings,
          conflicts,
          thresholdVersion: THRESHOLD_VERSION,
          weaponsResetVersion: WEAPONS_RESET_VERSION
        })
      );
    } catch (err) {
      console.warn("Gagal menyimpan localStorage:", err);
    }
  }, [weapons, templatePages, settings, conflicts, hydrated]);

  const subOptions = loadout === "All" ? ["All"] : ["All", ...((SUB_LOADOUTS as Record<string, string[]>)[loadout] || [])];
  const activeTraits = useMemo(() => ({ flySwatter, vampire }), [flySwatter, vampire]);

  const handleLoadoutChange = (nextLoadout: "All" | "Primary" | "Secondary") => {
    setLoadout(nextLoadout);
    setMiscFilter("All");
    if (nextLoadout === "All") {
      setSubloadout("All");
    } else {
      const nextSubs = ["All", ...((SUB_LOADOUTS as Record<string, string[]>)[nextLoadout] || [])];
      if (!nextSubs.includes(subloadout)) {
        setSubloadout("All");
      }
    }
  };

  const activePage = useMemo(
    () => templatePages.find((p) => p.id === activePageId) || null,
    [templatePages, activePageId]
  );

  const christmasMode = activePage?.themePreset === "glacier";

  const activeThemeClass =
    activePage?.themePreset === "glacier"
      ? "theme-christmas"
      : activePage?.themePreset === "crimson"
        ? "theme-crimson"
        : activePage?.themePreset === "cyber"
          ? "theme-cyber"
          : activePage?.themePreset === "emerald"
            ? "theme-emerald"
            : activePage?.themePreset === "solar"
              ? "theme-solar"
              : "";

  const isWinterWeapon = (w: WeaponData) => {
    const hay = `${w.event || ""} ${w.name || ""} ${w.obtainable || ""}`.toLowerCase();
    return /christmas|winter|frost|snow|ice|permafrost|peppermint|evergreen|mistletoe|cozy|santa|holiday|north/.test(hay);
  };

  const matchesTemplatePage = (w: WeaponData, page: TemplatePage) => {
    if (w.pageId && w.pageId === page.id) return true;
    if (page.id === "christmas-event" && isWinterWeapon(w)) return true;
    const pName = page.name.trim().toLowerCase();
    if (!pName) return false;
    return (
      (w.event || "").trim().toLowerCase() === pName ||
      (w.obtainable || "").toLowerCase().includes(pName)
    );
  };

  const filteredAnalyzed = useMemo(() => {
    if (!rustReady) return [];
    const matching = weapons
      .filter((w) => (activePage ? matchesTemplatePage(w, activePage) : true))
      .filter((w) => (loadout === "All" ? true : w.loadout === loadout))
      .filter((w) => (subloadout === "All" ? true : w.subloadout === subloadout))
      .filter((w) => {
        if (limitedFilter === "limited") return !!w.limited;
        if (limitedFilter === "regular") return !w.limited;
        return true;
      })
      .filter((w) => (rarityFilter === "all" ? true : (w.rarity || "") === rarityFilter))
      .filter((w) => {
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return w.name.toLowerCase().includes(q) || (w.event || "").toLowerCase().includes(q);
      });

    return (analyzeWeaponsBatch(matching, settings, activeTraits) as AnalyzedWeapon[])
      .filter((w) => (subloadout === "Misc" && miscFilter !== "All" ? w.miscSubtypeResolved === miscFilter : true))
      .sort((a, b) => {
        if (sortBy === "ttk") {
          const ta = a.baseEval.ttkSim?.ttkAvg ?? 999;
          const tb = b.baseEval.ttkSim?.ttkAvg ?? 999;
          return ta - tb || b.finalScore - a.finalScore;
        }
        if (sortBy === "dps") {
          const da = a.baseEval.statResults.dps?.value ?? -1;
          const db = b.baseEval.statResults.dps?.value ?? -1;
          return db - da || b.finalScore - a.finalScore;
        }
        if (sortBy === "spread") {
          const sa = a.baseEval.statResults.spread?.score ?? -1;
          const sb = b.baseEval.statResults.spread?.score ?? -1;
          return sb - sa || b.finalScore - a.finalScore;
        }
        if (sortBy === "name") {
          return a.name.localeCompare(b.name);
        }
        return b.finalScore - a.finalScore;
      });
  }, [rustReady, weapons, activePage, loadout, subloadout, miscFilter, limitedFilter, rarityFilter, search, sortBy, settings, activeTraits]);

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify({ weapons, templatePages, settings }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "hypershot-weapons.json";
    a.click();
    URL.revokeObjectURL(url);
    showToast(`Exported ${weapons.length} weapon(s) to JSON.`, "ok");
  };

  const sanitizeImportedWeapons = (rawList: unknown[]): WeaponData[] => {
    const now = Date.now();
    return rawList
      .slice(0, 500)
      .filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item) && typeof (item as Record<string, unknown>).name === "string")
      .map((item, idx) => {
        const lo: "Primary" | "Secondary" = item.loadout === "Secondary" ? "Secondary" : "Primary";
        const allowedSubs = (SUB_LOADOUTS as Record<string, string[]>)[lo] || ["Rifle"];
        const sub = typeof item.subloadout === "string" && allowedSubs.includes(item.subloadout) ? item.subloadout : allowedSubs[0];
        const fm: "Auto" | "Semi" | "Burst" =
          item.fireMode === "Semi" || item.fireMode === "Burst" || item.fireMode === "Auto" ? item.fireMode : "Auto";
        const rawId = typeof item.id === "string" ? item.id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120) : "";
        const safeImg = sanitizeImageUrl(item.imageUrl, true);

        const rawStats = item.stats && typeof item.stats === "object" && !Array.isArray(item.stats)
          ? (item.stats as Record<string, unknown>)
          : {};
        const cleanStats: Record<string, number | null> = {};
        for (const sk of ["dps", "body", "hs", "rps", "ammo", "half"]) {
          const sv = rawStats[sk];
          if (sv === null || sv === undefined || sv === "") {
            cleanStats[sk] = null;
          } else if (
            sk === "ammo" &&
            (sv === -1 || /^(?:inf(?:inite)?|-1|\u221e)$/i.test(String(sv).trim()))
          ) {
            cleanStats[sk] = -1;
          } else {
            const num = Number(sv);
            cleanStats[sk] = Number.isFinite(num) && num >= 0 && num <= 1_000_000 ? num : null;
          }
        }

        let cleanSpread: number[] | number | null = null;
        if (typeof item.spread === "number" && Number.isFinite(item.spread) && item.spread >= 0 && item.spread <= 8) {
          cleanSpread = item.spread;
        } else if (Array.isArray(item.spread) && item.spread.length === 10) {
          const nums = item.spread.map((n) => Number(n));
          if (nums.every((n) => Number.isFinite(n) && n >= 0 && n <= 8)) {
            cleanSpread = nums;
          }
        }

        const validArchetypes = MISC_ARCHETYPES[lo].map((a) => a.id);
        const miscSub =
          sub === "Misc" && typeof item.miscSubtype === "string" && validArchetypes.includes(item.miscSubtype)
            ? item.miscSubtype
            : undefined;
        const rar =
          typeof item.rarity === "string" && (RARITIES as readonly string[]).includes(item.rarity)
            ? item.rarity
            : undefined;

        return {
          id: rawId || `w-imp-${now}-${idx}`,
          name: String(item.name).trim().slice(0, 140),
          imageUrl: safeImg,
          loadout: lo,
          subloadout: sub,
          fireMode: fm,
          miscSubtype: miscSub,
          rarity: rar,
          obtainable: typeof item.obtainable === "string" ? item.obtainable.trim().slice(0, 160) || undefined : undefined,
          event: typeof item.event === "string" ? item.event.trim().slice(0, 140) : "",
          pageId: typeof item.pageId === "string" ? item.pageId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120) || undefined : undefined,
          limited: Boolean(item.limited),
          stats: cleanStats,
          spread: cleanSpread,
          p2wTier: typeof item.p2wTier === "string" ? item.p2wTier.trim().slice(0, 60) : "",
          similarity: typeof item.similarity === "string" ? item.similarity.trim().slice(0, 240) : "",
          reason: typeof item.reason === "string" ? item.reason.trim().slice(0, 2000) : "",
          reviewerTier: typeof item.reviewerTier === "string" ? item.reviewerTier.trim().slice(0, 20) : "",
          reviewerPerfection:
            typeof item.reviewerPerfection === "number" && Number.isFinite(item.reviewerPerfection)
              ? Math.max(0, Math.min(100, item.reviewerPerfection))
              : null,
          manualTier: typeof item.manualTier === "string" ? item.manualTier.trim().slice(0, 20) : "",
          falloff:
            item.falloff && typeof item.falloff === "object" && !Array.isArray(item.falloff)
              ? (item.falloff as WeaponData["falloff"])
              : null,
          buffCount: Math.max(0, Math.min(10000, Math.trunc(Number(item.buffCount) || 0))),
          nerfCount: Math.max(0, Math.min(10000, Math.trunc(Number(item.nerfCount) || 0))),
          lastBalanceType:
            item.lastBalanceType === "buff" || item.lastBalanceType === "nerf" ? item.lastBalanceType : null,
          balanceHistory: Array.isArray(item.balanceHistory)
            ? (item.balanceHistory.slice(0, 100) as WeaponData["balanceHistory"])
            : []
        };
      });
  };

  const backfillWeaponImages = (items: WeaponData[]) => {
    // Preserve manually converted cutout images (data:image/...)
    const valid = items.filter((it) => it.name.trim().length >= 2 && !it.imageUrl?.startsWith("data:image/"));
    if (valid.length === 0) return;

    fetch("/api/weapon-images/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        refresh: false,
        weapons: valid.map((it) => ({
          id: it.id,
          name: it.name.trim(),
          imageUrl: it.imageUrl || null
        }))
      })
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d || !Array.isArray(d.results)) return;
        const byId = new Map<string, { imageUrl?: string | null; clearInvalid?: boolean }>(
          d.results.map((row: { id: string; imageUrl?: string | null; clearInvalid?: boolean }) => [row.id, row])
        );
        setWeapons((prev) => {
          let changed = false;
          const updatedCloud: WeaponData[] = [];
          const next = prev.map((w) => {
            const hit = byId.get(w.id);
            if (!hit) return w;
            if (hit.imageUrl && w.imageUrl !== hit.imageUrl) {
              changed = true;
              const u = { ...w, imageUrl: hit.imageUrl };
              updatedCloud.push(u);
              return u;
            }
            if (hit.clearInvalid && w.imageUrl) {
              changed = true;
              const u = { ...w, imageUrl: undefined };
              updatedCloud.push(u);
              return u;
            }
            return w;
          });
          if (changed && isAdmin && updatedCloud.length > 0) {
            saveWeaponsBatchToCloud(updatedCloud).catch(() => {});
          }
          return changed ? next : prev;
        });
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (!hydrated || bootImageAuditDoneRef.current || weapons.length === 0) return;
    bootImageAuditDoneRef.current = true;
    backfillWeaponImages(weapons);
  }, [hydrated, weapons]);

  const handleSyncMissingImages = async () => {
    if (syncProgress?.active) return;
    const targets = weapons.filter((w) => w.name.trim().length >= 2);
    if (targets.length === 0) {
      showToast("No weapons available to sync yet.", "info");
      return;
    }

    const total = targets.length;
    let done = 0;
    let found = 0;
    let cleaned = 0;

    setSyncProgress({
      active: true,
      done: 0,
      total,
      found: 0,
      percent: 0,
      currentName: targets[0].name
    });

    for (let idx = 0; idx < targets.length; idx++) {
      const item = targets[idx];
      setSyncProgress({
        active: true,
        done,
        total,
        found,
        percent: Math.round((done / total) * 100),
        currentName: item.name
      });

      try {
        const refreshFlag = idx === 0 ? "&refresh=1" : "";
        const res = await fetch(`/api/weapon-image?name=${encodeURIComponent(item.name.trim())}${refreshFlag}`);
        if (res.ok) {
          const data = await res.json();
          if (data?.imageUrl) {
            if (item.imageUrl !== data.imageUrl) {
              found += 1;
              const updatedItem = { ...item, imageUrl: data.imageUrl };
              setWeapons((prev) =>
                prev.map((w) => (w.id === item.id ? updatedItem : w))
              );
              if (isAdmin) saveWeaponToCloud(updatedItem).catch(() => {});
            }
          } else if (
            item.imageUrl &&
            !item.imageUrl.startsWith("data:image/") &&
            (item.imageUrl.includes("uepsjpdgejyqrnhysjkj.supabase.co") || item.imageUrl.startsWith("/api/weapon-cutout?u="))
          ) {
            cleaned += 1;
            const cleanedItem = { ...item, imageUrl: undefined };
            setWeapons((prev) =>
              prev.map((w) => (w.id === item.id ? cleanedItem : w))
            );
            if (isAdmin) saveWeaponToCloud(cleanedItem).catch(() => {});
          }
        }
      } catch {
        // lanjut ke senjata berikutnya jika satu gagal
      }

      done += 1;
      setSyncProgress({
        active: true,
        done,
        total,
        found,
        percent: Math.round((done / total) * 100),
        currentName: item.name
      });
    }

    setSyncProgress({
      active: false,
      done: total,
      total,
      found,
      percent: 100,
      currentName: "Done"
    });

    const msg =
      found > 0 && cleaned > 0
        ? `Sync complete: ${found} photo(s) updated, ${cleaned} mismatched photo(s) cleared.`
        : cleaned > 0
          ? `Sync complete: ${cleaned} unreleased weapon photo(s) cleared.`
          : found > 0
            ? `Sync complete: ${found} of ${total} weapon photo(s) updated.`
            : `Sync complete (${total} checked): all weapon photos are accurate.`;

    showToast(msg, found > 0 || cleaned > 0 ? "ok" : "info");

    setTimeout(() => {
      setSyncProgress((cur) => (cur && !cur.active ? null : cur));
    }, 1500);
  };

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!isAdmin) return;
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      showToast("JSON file exceeds 2 MB safety limit.", "err");
      e.target.value = "";
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = safeJsonParse<Record<string, unknown> | unknown[]>(String(reader.result));
        if (Array.isArray(data)) {
          const clean = sanitizeImportedWeapons(data);
          setWeapons(clean);
          saveWeaponsBatchToCloud(clean).catch(() => {});
          backfillWeaponImages(clean);
          showToast(`Imported ${clean.length} weapon(s).`, "ok");
        } else if (data && Array.isArray(data.weapons)) {
          const clean = sanitizeImportedWeapons(data.weapons);
          setWeapons(clean);
          saveWeaponsBatchToCloud(clean).catch(() => {});
          backfillWeaponImages(clean);
          if (Array.isArray(data.templatePages) && data.templatePages.length > 0) {
            const pages = (data.templatePages as TemplatePage[]).slice(0, 50).map((p, idx) => ({
              ...p,
              id: String(p.id || `tpl-${idx}`).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120) || `tpl-${idx}`,
              bannerImage: sanitizeImageUrl(p.bannerImage, true)
            }));
            const hasBuiltIn = pages.some((p) => p.id === "christmas-event");
            const mergedPages = hasBuiltIn ? pages : [...structuredClone(DEFAULT_TEMPLATE_PAGES), ...pages];
            setTemplatePages(mergedPages);
            mergedPages.forEach((pg: TemplatePage) => saveTemplatePageToCloud(pg).catch(() => {}));
          }
          if (data.settings && typeof data.settings === "object") {
            const ds = data.settings as Record<string, unknown>;
            setSettings((prev) => {
              const safeColors: Record<string, string> = {};
              const rawColors = (ds.tierColors as Record<string, unknown>) || {};
              for (const [tk, defC] of Object.entries(DEFAULT_TIER_COLORS)) {
                safeColors[tk] = sanitizeTierColor(rawColors[tk] ?? prev.tierColors[tk], defC);
              }
              const nextSettings: SettingsState = {
                thresholds: {
                  ...structuredClone(DEFAULT_THRESHOLDS),
                  ...(prev.thresholds || {}),
                  ...((ds.thresholds as Record<string, Record<string, number[]>>) || {})
                },
                weights: {
                  ...structuredClone(DEFAULT_WEIGHTS),
                  ...(prev.weights || {}),
                  ...((ds.weights as Record<string, Record<string, number>>) || {})
                },
                tierColors: safeColors,
                halfDirection: ds.halfDirection === "larger_better" ? "larger_better" : prev.halfDirection
              };
              syncCalibrationToCloud(nextSettings);
              return nextSettings;
            });
          }
          showToast(`Imported ${clean.length} weapon(s) and settings.`, "ok");
        } else {
          showToast("Unrecognized JSON format.", "err");
        }
      } catch (err: unknown) {
        showToast("Failed to parse JSON file: " + (err instanceof Error ? err.message : String(err)), "err");
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const openDetail = (id: string) => {
    setSelectedWeaponId(id);
    setTab("detail");
  };

  const openEdit = (w: WeaponData) => {
    if (!isAdmin) return;
    setEditingWeapon(w);
    setModalOpen(true);
  };

  const openNerfBuff = (w: WeaponData) => {
    if (!isAdmin) return;
    setModalOpen(false);
    setBalanceWeapon(w);
  };

  const handleAdminSignIn = () => {
    setAdminModalOpen(true);
  };

  const handleAdminSignOut = async () => {
    if (authBusy) return;
    setAuthBusy(true);
    try {
      await logoutAdminSession();
      setIsAdmin(false);
      setConfirmSignOut(false);
      try {
        localStorage.removeItem(ADMIN_REMEMBER_KEY);
      } catch {
        // ignore
      }
      showToast("Signed out. Switched to Visitor view-only mode.", "info");
    } catch (err: unknown) {
      showToast(`Sign-out failed: ${err instanceof Error ? err.message : String(err)}`, "err");
    } finally {
      setAuthBusy(false);
    }
  };

  const syncCalibrationToCloud = (nextSettings: SettingsState, nextConflicts = conflicts) => {
    if (!isAdmin) return;
    saveCalibrationToCloud({
      thresholds: nextSettings.thresholds,
      weights: nextSettings.weights,
      tierColors: nextSettings.tierColors,
      halfDirection: nextSettings.halfDirection,
      conflicts: nextConflicts,
      thresholdVersion: THRESHOLD_VERSION
    }).catch((err) => {
      showToast(`Cloud calibration save failed: ${err.message}`, "err");
    });
  };

  const handleSaveSingle = (payload: WeaponData) => {
    if (!isAdmin) return;
    setWeapons((prev) => {
      const idx = prev.findIndex((x) => x.id === payload.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = payload;
        return next;
      }
      return [...prev, payload];
    });
    if (loadout !== "All" && loadout !== payload.loadout) {
      setLoadout(payload.loadout);
      if (subloadout !== "All") setSubloadout(payload.subloadout);
    } else if (subloadout !== "All" && subloadout !== payload.subloadout) {
      setSubloadout(payload.subloadout);
    }
    setModalOpen(false);
    saveWeaponToCloud(payload).catch((err) => {
      showToast(`Cloud sync failed: ${err.message}`, "err");
    });
    backfillWeaponImages([payload]);
    showToast(`Weapon "${payload.name}" saved.`, "ok");
  };

  const handleApplyBalance = (updated: WeaponData, changeType: "buff" | "nerf") => {
    if (!isAdmin) return;
    setWeapons((prev) => prev.map((x) => (x.id === updated.id ? updated : x)));
    setBalanceWeapon(null);
    saveWeaponToCloud(updated).catch((err) => {
      showToast(`Cloud sync failed: ${err.message}`, "err");
    });
    showToast(
      `"${updated.name}" ${changeType === "buff" ? "buffed" : "nerfed"}. Latest stats set as default.`,
      "ok"
    );
  };

  const handleSaveBatch = (batch: WeaponData[]) => {
    if (!isAdmin) return;
    setWeapons((prev) => [...prev, ...batch]);
    setModalOpen(false);
    saveWeaponsBatchToCloud(batch).catch((err) => {
      showToast(`Cloud batch sync failed: ${err.message}`, "err");
    });
    backfillWeaponImages(batch);
    showToast(`${batch.length} weapon(s) added.`, "ok");
  };

  const toggleCompareWeapon = (id: string, name: string) => {
    setCompareIds((prev) => {
      const existingIdx = prev.indexOf(id);
      if (existingIdx >= 0) {
        const next = [...prev];
        next[existingIdx] = "";
        showToast(`"${name}" removed from comparison.`, "info");
        return next;
      }
      const emptyIdx = prev.indexOf("");
      if (emptyIdx >= 0) {
        const next = [...prev];
        next[emptyIdx] = id;
        showToast(`"${name}" added to comparison.`, "info");
        return next;
      }
      const next = [prev[1], prev[2], id];
      showToast(`Slot 3 replaced with "${name}".`, "info");
      return next;
    });
  };

  const handleCopyWeapon = async (w: AnalyzedWeapon) => {
    if (!rustReady) {
      showToast("Rust engine is still loading...", "info");
      return;
    }
    const text = formatWeaponCopyText(w);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(w.id);
      showToast(`"${w.name}" copied to clipboard.`, "ok");
      setTimeout(() => setCopiedId((prev) => (prev === w.id ? null : prev)), 1600);
    } catch {
      showToast("Clipboard copy failed. Check browser permissions.", "err");
    }
  };

  const handleSaveTemplatePage = (page: TemplatePage) => {
    if (!isAdmin) return;
    setTemplatePages((prev) => {
      const idx = prev.findIndex((p) => p.id === page.id);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = page;
        return next;
      }
      return [...prev, page];
    });
    setActivePageId(page.id);
    setTemplateModalOpen(false);
    setEditingTemplatePage(null);
    saveTemplatePageToCloud(page).catch((err) => {
      showToast(`Cloud page save failed: ${err.message}`, "err");
    });
    showToast(`${page.mode} page "${page.name}" is ready.`, "ok");
  };

  const handleDeleteTemplatePage = (id: string) => {
    if (!isAdmin) return;
    const target = templatePages.find((p) => p.id === id);
    if (!target || target.builtIn) return;
    setTemplatePages((prev) => prev.filter((p) => p.id !== id));
    if (activePageId === id) setActivePageId(null);
    setConfirmDeletePageId(null);
    deleteTemplatePageFromCloud(id).catch((err) => {
      showToast(`Cloud page delete failed: ${err.message}`, "err");
    });
    showToast(`Page "${target.name}" deleted.`, "info");
  };

  const handleCopyAllWeapons = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!rustReady) {
      showToast("Rust engine is still loading...", "info");
      return;
    }
    if (filteredAnalyzed.length === 0) {
      showToast("No weapons available to copy.", "err");
      return;
    }
    const title = activePage ? activePage.name : `${categoryLabel} Analyze`;
    const mode = activePage ? activePage.mode : "Event";
    const text = formatAllWeaponsCopyText(filteredAnalyzed, title, mode, activePage?.worthNote || "");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedAll(true);
      showToast(`${filteredAnalyzed.length} weapon(s) copied (${mode} 101 Analyze).`, "ok");
      setTimeout(() => setCopiedAll(false), 1800);
    } catch {
      showToast("Clipboard copy failed. Check browser permissions.", "err");
    }
  };

  const handleDownloadWeaponFrame = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (downloadingFrame) return;
    if (filteredAnalyzed.length === 0) {
      showToast("No weapons available to export as image.", "err");
      return;
    }

    setDownloadingFrame(true);
    showToast("Rendering weapon list image...", "info");

    try {
      if (tab !== "dashboard") {
        setTab("dashboard");
        await new Promise((r) => setTimeout(r, 150));
      }

      const frameEl = weaponListFrameRef.current;
      if (!frameEl) {
        showToast("Weapon list frame is not ready yet.", "err");
        return;
      }

      const rawLabel = activePage ? activePage.name : `${categoryLabel}-weapons`;
      const slug = rawLabel
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "") || "weapons";

      await downloadElementAsPng(frameEl, `hypershot-${slug}.png`, layoutRef.current);
      showToast(`Image "${rawLabel}" downloaded.`, "ok");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Failed to save image: ${msg}`, "err");
    } finally {
      setDownloadingFrame(false);
    }
  };

  const handleDeleteWeapon = (id: string) => {
    if (!isAdmin) return;
    const target = weapons.find((w) => w.id === id);
    setWeapons((prev) => {
      const next = prev.filter((w) => w.id !== id);
      if (selectedWeaponId === id) {
        setSelectedWeaponId(next[0]?.id || "");
      }
      return next;
    });
    setCompareIds((prev) => prev.map((cid) => (cid === id ? "" : cid)));
    setConfirmDeleteId(null);
    deleteWeaponFromCloud(id).catch((err) => {
      showToast(`Cloud delete failed: ${err.message}`, "err");
    });
    if (target) showToast(`"${target.name}" deleted.`, "info");
  };

  const resetAllFilters = () => {
    setLoadout("All");
    setSubloadout("All");
    setMiscFilter("All");
    setSearch("");
    setLimitedFilter("all");
    setRarityFilter("all");
    setSortBy("score");
    setActivePageId(null);
    showToast("All filters reset.", "info");
  };

  const settingsLoadout: "Primary" | "Secondary" = loadout === "All" ? "Primary" : loadout;
  const settingsSubloadout: string =
    subloadout === "All" ? ((SUB_LOADOUTS as Record<string, string[]>)[settingsLoadout]?.[0] || "Rifle") : subloadout;
  // Misc is split into archetypes, each with its own calibration key.
  const settingsMisc: string | null =
    settingsSubloadout === "Misc"
      ? miscFilter !== "All"
        ? miscFilter
        : MISC_ARCHETYPES[settingsLoadout]?.[0]?.id || null
      : null;
  const settingsMiscLabel = settingsMisc
    ? MISC_ARCHETYPES[settingsLoadout]?.find((a) => a.id === settingsMisc)?.label || settingsMisc
    : "";
  const settingsTitle = `${settingsLoadout} ${settingsSubloadout}${settingsMiscLabel ? ` / ${settingsMiscLabel}` : ""}`;
  const currentKey = subKey(settingsLoadout, settingsSubloadout, settingsMisc);
  const rustDefaults = useMemo(
    () => (rustReady ? defaultCalibrationFor(currentKey) : null),
    [rustReady, currentKey]
  );
  const fallbackThresholds =
    (DEFAULT_THRESHOLDS as Record<string, Record<string, number[]>>)[currentKey] || rustDefaults?.thresholds || {};
  const fallbackWeights =
    (DEFAULT_WEIGHTS as Record<string, Record<string, number>>)[currentKey] || rustDefaults?.weights || {};
  const activeThresholds = settings.thresholds[currentKey] || fallbackThresholds;
  const activeWeights = settings.weights[currentKey] || fallbackWeights;

  const miscCounts = useMemo(() => {
    const map: Record<string, number> = {};
    if (!rustReady || loadout === "All" || subloadout !== "Misc") return map;
    const list = weapons.filter(
      (w) => w.loadout === loadout && w.subloadout === "Misc" && (activePage ? matchesTemplatePage(w, activePage) : true)
    );
    for (const w of analyzeWeaponsBatch(list, settings, activeTraits) as AnalyzedWeapon[]) {
      const id = w.miscSubtypeResolved || "";
      map[id] = (map[id] || 0) + 1;
    }
    map.All = list.length;
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rustReady, loadout, subloadout, weapons, settings, activeTraits, activePage]);
  const activeConflicts = conflicts[currentKey] || {};

  const detailTarget = weapons.find((w) => w.id === selectedWeaponId) || filteredAnalyzed[0] || weapons[0] || null;
  const detailAnalyzed =
    rustReady && detailTarget ? (analyzeWeapon(detailTarget, settings, activeTraits) as AnalyzedWeapon) : null;

  const compareAnalyzed = useMemo(() => {
    if (!rustReady) return [];
    const selected = compareIds
      .map((id) => weapons.find((w) => w.id === id))
      .filter((w): w is WeaponData => !!w);
    return analyzeWeaponsBatch(selected, settings, activeTraits) as AnalyzedWeapon[];
  }, [rustReady, compareIds, weapons, settings, activeTraits]);

  const compareVerdictData = useMemo(() => {
    if (!rustReady || compareAnalyzed.length === 0) return null;
    return compareWeaponsVerdict(compareAnalyzed);
  }, [rustReady, compareAnalyzed]);

  const avgCategoryScore = useMemo(() => {
    if (filteredAnalyzed.length === 0) return 0;
    const sum = filteredAnalyzed.reduce((acc, w) => acc + w.finalScore, 0);
    return Number((sum / filteredAnalyzed.length).toFixed(1));
  }, [filteredAnalyzed]);

  const fastestTtkWeapon = useMemo(() => {
    const withTtk = filteredAnalyzed.filter((w) => w.baseEval.ttkSim !== null);
    if (withTtk.length === 0) return null;
    return withTtk.reduce((best, cur) =>
      (cur.baseEval.ttkSim!.ttkAvg < best.baseEval.ttkSim!.ttkAvg ? cur : best)
    );
  }, [filteredAnalyzed]);

  const countBySub = useMemo(() => {
    const map: Record<string, number> = { All: 0 };
    for (const w of weapons) {
      if (loadout === "All" || w.loadout === loadout) {
        map.All += 1;
        map[w.subloadout] = (map[w.subloadout] || 0) + 1;
      }
    }
    return map;
  }, [weapons, loadout]);

  const renderVampireBar = (vh: VampireHealResult | null) => {
    if (!vh) return null;
    return (
      <div className="vampire-bar">
        <span>Vampire {vh.level === 1 ? "I" : vh.level === 2 ? "II" : "III"} ({vh.ratePct}%):</span>
        {vh.healBody !== null && <span><strong>+{vh.healBody} HP</strong>/body hit</span>}
        {vh.healHead !== null && <span><strong>+{vh.healHead} HP</strong>/headshot hit</span>}
        {vh.healPerSec !== null && <span><strong>+{vh.healPerSec} HP/s</strong></span>}
      </div>
    );
  };

  const rarityFrameClass = (w: { rarity?: string }) =>
    w.rarity ? `rarity-frame rarity-${w.rarity.toLowerCase()}` : "";

  const rarityNameClass = (w: { rarity?: string } | null | undefined) =>
    w?.rarity ? `rarity-name rarity-${w.rarity.toLowerCase()}` : "";

  const NerfBuffActionIcon = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="17 10 12 5 7 10" />
      <polyline points="7 14 12 19 17 14" />
    </svg>
  );

  // Red downward arrow (Nerf) and green upward arrow (Buff) beside weapon titles
  const renderBalanceBadges = (w: WeaponData, showStatusLabel = false) => {
    const buffs = w.buffCount || 0;
    const nerfs = w.nerfCount || 0;
    if (buffs === 0 && nerfs === 0) return null;
    return (
      <span className="balance-badges">
        {buffs > 0 && (
          <span
            className={`balance-badge is-buff ${w.lastBalanceType === "buff" ? "is-latest" : ""}`}
            title={`Buffed ${buffs}x${w.lastBalanceType === "buff" ? " (Latest status: Buff)" : ""}`}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="19" x2="12" y2="5" />
              <polyline points="5 12 12 5 19 12" />
            </svg>
            <span>{buffs}</span>
            {showStatusLabel && w.lastBalanceType === "buff" && <span className="balance-status-word">Buff</span>}
          </span>
        )}
        {nerfs > 0 && (
          <span
            className={`balance-badge is-nerf ${w.lastBalanceType === "nerf" ? "is-latest" : ""}`}
            title={`Nerfed ${nerfs}x${w.lastBalanceType === "nerf" ? " (Latest status: Nerf)" : ""}`}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <polyline points="19 12 12 19 5 12" />
            </svg>
            <span>{nerfs}</span>
            {showStatusLabel && w.lastBalanceType === "nerf" && <span className="balance-status-word">Nerf</span>}
          </span>
        )}
      </span>
    );
  };

  const formatStatVal = (key: string, val: number | null | undefined): string => {
    if (val === null || val === undefined) return "-";
    if (key === "ammo" && val === -1) return "INF";
    return String(val);
  };

  // Misc archetype + rarity tags shown next to the fire mode tag.
  const renderClassTags = (w: AnalyzedWeapon) => (
    <>
      {w.archetype && (
        <span className="tag tag-archetype" title={w.archetype.summary}>
          {w.archetype.label}
          {w.archetype.spinUp > 0 ? ` (${w.archetype.spinUp}s spin-up)` : ""}
        </span>
      )}
      {w.rarity && <span className={`tag rarity-tag rarity-${w.rarity.toLowerCase()}`}>{w.rarity}</span>}
      {w.baseEval.statResults.ammo?.value === -1 && (
        <span className="tag" title="Infinite Ammo (no reload penalty)">INF Ammo</span>
      )}
    </>
  );

  const ttkTitle = (w: AnalyzedWeapon) => {
    const sim = w.baseEval.ttkSim;
    if (!sim) return "";
    return `200 HP TTK: ${sim.ttkAvg}s${sim.mechanicNote ? `. ${sim.mechanicNote}` : ""}`;
  };

  const getInitials = (name: string) =>
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0]?.toUpperCase() || "")
      .join("");

  const renderMiniSparkline = (sm: SpreadMetrics | null) => {
    if (!sm) return null;
    const bars = sm.bars || Array(10).fill(sm.spreadAvg);
    return (
      <div className="mini-spark">
        <div className="mini-spark-head">
          <span>Spread {sm.isSummary ? "(summary)" : "10-shot"}</span>
          <strong>{sm.effective}</strong>
        </div>
        <div className="mini-spark-bars">
          {bars.map((v, i) => {
            const num = Number(v);
            const ratio = Math.max(0, Math.min(1, num / 8));
            const scaled = Math.max(0.05, ratio);
            const labelShift = Math.round((1 - scaled) * 58);
            return (
              <div key={i} className="mini-spark-col">
                <div className="mini-spark-track">
                  <span className="mini-spark-val" style={{ transform: `translateY(${labelShift}px)` }}>{num}</span>
                  <div className="mini-spark-bar-shell">
                    <div
                      className="mini-spark-bar"
                      style={{ transform: `scaleY(${scaled})` }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const heroWeapon = filteredAnalyzed[0] || null;
  const restWeapons = viewMode === "grid" ? filteredAnalyzed.slice(1) : filteredAnalyzed;

  const categoryLabel =
    loadout === "All"
      ? "All"
      : subloadout === "All"
        ? loadout
        : `${loadout} ${subloadout}`;

  const pageTitles: Record<TabType, string> = {
    dashboard: `${categoryLabel} Weapon`,
    "stat-rank": `Stat Leaderboard: ${categoryLabel}`,
    detail: "Weapon Inspection",
    compare: "Smart Weapon Comparator",
    tierlist: `Tier Matrix: ${categoryLabel}`,
    settings: "Calibration & Weights"
  };

  const renderNavIcon = (key: TabType) => {
    const props = {
      width: 16,
      height: 16,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.9,
      strokeLinecap: "round" as const,
      strokeLinejoin: "round" as const,
      "aria-hidden": true
    };
    if (key === "dashboard") {
      return (
        <svg {...props}>
          <rect x="3" y="3" width="7" height="7" rx="1.5" />
          <rect x="14" y="3" width="7" height="7" rx="1.5" />
          <rect x="3" y="14" width="7" height="7" rx="1.5" />
          <rect x="14" y="14" width="7" height="7" rx="1.5" />
        </svg>
      );
    }
    if (key === "stat-rank") {
      return (
        <svg {...props}>
          <line x1="18" y1="20" x2="18" y2="10" />
          <line x1="12" y1="20" x2="12" y2="4" />
          <line x1="6" y1="20" x2="6" y2="14" />
        </svg>
      );
    }
    if (key === "detail") {
      return (
        <svg {...props}>
          <circle cx="11" cy="11" r="7" />
          <line x1="21" y1="21" x2="16.65" y2="16.65" />
          <line x1="11" y1="8" x2="11" y2="14" />
          <line x1="8" y1="11" x2="14" y2="11" />
        </svg>
      );
    }
    if (key === "compare") {
      return (
        <svg {...props}>
          <path d="M16 3h5v5" />
          <path d="M4 20 21 3" />
          <path d="M21 16v5h-5" />
          <path d="M15 15 21 21" />
          <path d="M4 4 9 9" />
        </svg>
      );
    }
    if (key === "tierlist") {
      return (
        <svg {...props}>
          <line x1="4" y1="6" x2="20" y2="6" />
          <line x1="4" y1="12" x2="20" y2="12" />
          <line x1="4" y1="18" x2="20" y2="18" />
          <circle cx="8" cy="6" r="1.5" fill="currentColor" />
          <circle cx="14" cy="12" r="1.5" fill="currentColor" />
          <circle cx="10" cy="18" r="1.5" fill="currentColor" />
        </svg>
      );
    }
    return (
      <svg {...props}>
        <line x1="4" y1="21" x2="4" y2="14" />
        <line x1="4" y1="10" x2="4" y2="3" />
        <line x1="12" y1="21" x2="12" y2="12" />
        <line x1="12" y1="8" x2="12" y2="3" />
        <line x1="20" y1="21" x2="20" y2="16" />
        <line x1="20" y1="12" x2="20" y2="3" />
        <line x1="1" y1="14" x2="7" y2="14" />
        <line x1="9" y1="8" x2="15" y2="8" />
        <line x1="17" y1="16" x2="23" y2="16" />
      </svg>
    );
  };

  const HeadshotIcon = ({ size = 18 }: { size?: number }) => (
    <svg width={size} height={Math.round(size * 0.82)} viewBox="0 0 28 23" fill="none" aria-hidden="true">
      {/* Bullet motion trails */}
      <path d="M1.5 7.5H5.5M0.5 10.5H4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" opacity="0.65" />
      {/* Pointed bullet flying into the head */}
      <path d="M6.5 7.2H11.2C12.7 7.2 13.8 8 13.8 9C13.8 10 12.7 10.8 11.2 10.8H6.5V7.2Z" fill="currentColor" />
      {/* Impact flash on head */}
      <path d="M14.4 5.5L15.6 7.4M14.4 12.5L15.6 10.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      {/* Solid player head & shoulders silhouette */}
      <circle cx="20.2" cy="8.5" r="4.1" fill="var(--ink-1)" />
      <path d="M13.6 21.5C13.8 17.6 16.5 15.2 20.2 15.2C23.9 15.2 26.6 17.6 26.8 21.5H13.6Z" fill="var(--ink-1)" opacity="0.88" />
    </svg>
  );

  const renderStatGlyph = (key: string) => {
    const p = {
      width: 12,
      height: 12,
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 2.1,
      strokeLinecap: "round" as const,
      strokeLinejoin: "round" as const,
      "aria-hidden": true
    };
    if (key === "dps") {
      return <svg {...p}><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" /></svg>;
    }
    if (key === "body") {
      return <svg {...p}><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>;
    }
    if (key === "hs") {
      return <svg {...p}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2.5" /><line x1="12" y1="2" x2="12" y2="5" /><line x1="12" y1="19" x2="12" y2="22" /></svg>;
    }
    if (key === "rps") {
      return <svg {...p}><polyline points="22 12 18 12 15 21 9 3 6 12 2 12" /></svg>;
    }
    if (key === "ammo") {
      return <svg {...p}><rect x="6" y="4" width="12" height="16" rx="2" /><line x1="10" y1="8" x2="14" y2="8" /><line x1="10" y1="12" x2="14" y2="12" /></svg>;
    }
    return <svg {...p}><circle cx="12" cy="12" r="2" /><circle cx="6" cy="7" r="1.5" /><circle cx="18" cy="7" r="1.5" /><circle cx="7" cy="17" r="1.5" /><circle cx="17" cy="17" r="1.5" /></svg>;
  };

  const getTierFill = (tier?: string | null) =>
    (tier && (settings.tierColors[tier] || (DEFAULT_TIER_COLORS as Record<string, string>)[tier])) || "var(--accent-2)";

  const toChartItem = (w: AnalyzedWeapon): ChartWeaponItem => ({
    id: w.id,
    name: w.name,
    loadout: w.loadout,
    subloadout: w.subloadout,
    finalScore: w.finalScore,
    displayTier: w.displayTier,
    displayPerfection: w.displayPerfection,
    spreadBars: w.spreadMetrics?.bars || null,
    spreadEffective: w.spreadMetrics?.effective ?? null,
    ttkAvg: w.baseEval.ttkSim?.ttkAvg ?? null,
    ttkTier: w.baseEval.ttkSim?.ttkTier ?? null,
    statResults: w.baseEval.statResults
  });

  const getTierInkClass = (tier?: string | null) => {
    if (!tier) return "";
    const map: Record<string, string> = {
      "F": "tier-ink-f",
      "E": "tier-ink-e",
      "D": "tier-ink-d",
      "C": "tier-ink-c",
      "B": "tier-ink-b",
      "A": "tier-ink-a",
      "S": "tier-ink-s",
      "SS": "tier-ink-ss",
      "SS+": "tier-ink-ssp",
      "WTF": "tier-ink-wtf",
      "WTF+": "tier-ink-wtfp"
    };
    return map[tier] || "tier-ink-c";
  };

  const CopyActionIcon = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );

  const CheckActionIcon = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );

  const CompareActionIcon = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="17 1 21 5 17 9" />
      <path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <polyline points="7 23 3 19 7 15" />
      <path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </svg>
  );

  const DetailActionIcon = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );

  const EditActionIcon = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );

  const DownloadActionIcon = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );

  const SnowmanIcon = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="7" r="3" />
      <circle cx="12" cy="15.5" r="5" />
      <line x1="8" y1="4" x2="16" y2="4" />
      <line x1="9.5" y1="2" x2="14.5" y2="2" />
      <line x1="4" y1="12" x2="7.5" y2="14" />
      <line x1="20" y1="12" x2="16.5" y2="14" />
    </svg>
  );

  const SnowflakeIcon = ({ size = 15 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="12" y1="2" x2="12" y2="22" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
      <line x1="19.07" y1="4.93" x2="4.93" y2="19.07" />
    </svg>
  );

  const snowflakes = [
    { left: "4%", size: 12, dur: 9, delay: 0 },
    { left: "11%", size: 16, dur: 12, delay: 2 },
    { left: "19%", size: 10, dur: 8, delay: 1 },
    { left: "27%", size: 15, dur: 11, delay: 4 },
    { left: "35%", size: 11, dur: 9.5, delay: 0.5 },
    { left: "44%", size: 17, dur: 13, delay: 3 },
    { left: "53%", size: 10, dur: 8.5, delay: 1.5 },
    { left: "62%", size: 14, dur: 10.5, delay: 2.5 },
    { left: "71%", size: 16, dur: 12.5, delay: 0.8 },
    { left: "79%", size: 11, dur: 9, delay: 3.5 },
    { left: "87%", size: 15, dur: 11.5, delay: 1.2 },
    { left: "94%", size: 13, dur: 10, delay: 4.2 }
  ];

  return (
    <>
      {!splashGone && (
        <div className={`splash-screen ${splashFading ? "is-dismissing" : ""}`} aria-hidden="true">
          <div className="splash-bar-track">
            <div className="splash-bar-fill" />
          </div>
        </div>
      )}
      {christmasMode && (
        <div className="snowfall-layer" aria-hidden="true">
          {snowflakes.map((sf, i) => (
            <span
              key={i}
              className="snowflake-particle"
              style={{
                left: sf.left,
                animationDuration: `${sf.dur}s`,
                animationDelay: `${sf.delay}s`
              }}
            >
              <SnowflakeIcon size={sf.size} />
            </span>
          ))}
        </div>
      )}
      <div ref={layoutRef} className={`armory-layout ${hydrated ? "js" : ""} ${activeThemeClass}`}>
        <div className="mobile-topbar">
          <button
            type="button"
            className="mobile-drawer-trigger"
            onClick={() => setMobileDrawerOpen(true)}
            aria-label="Open loadout, trait filters, and account drawer"
            aria-expanded={mobileDrawerOpen}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="4" y1="6" x2="20" y2="6" />
              <line x1="4" y1="12" x2="16" y2="12" />
              <line x1="4" y1="18" x2="20" y2="18" />
            </svg>
            <span>Filters</span>
            {(loadout !== "All" || flySwatter > 0 || vampire > 0) && (
              <span className="mobile-filter-badge">
                {(loadout !== "All" ? 1 : 0) + (flySwatter > 0 ? 1 : 0) + (vampire > 0 ? 1 : 0)}
              </span>
            )}
          </button>

          <div className="mobile-topbar-brand">
            <div className="brand-mark mobile-brand-mark" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="8" />
                <line x1="12" y1="2" x2="12" y2="6" />
                <line x1="12" y1="18" x2="12" y2="22" />
                <line x1="2" y1="12" x2="6" y2="12" />
                <line x1="18" y1="12" x2="22" y2="12" />
              </svg>
            </div>
            <div className="mobile-brand-copy">
              <strong>Hypershot</strong>
              <span>{categoryLabel}{flySwatter > 0 ? ` / FS ${flySwatter}` : ""}{vampire > 0 ? ` / Vamp ${vampire}` : ""}</span>
            </div>
          </div>

          <div className="mobile-topbar-actions">
            {isAdmin ? (
              <button
                type="button"
                className={`primary mobile-add-btn ${christmasMode ? "btn-winter-primary" : ""}`}
                onClick={() => {
                  setEditingWeapon(null);
                  setModalOpen(true);
                }}
                aria-label="Add weapon"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
                <span>Add</span>
              </button>
            ) : (
              <button
                type="button"
                className="ghost mobile-signin-btn"
                onClick={handleAdminSignIn}
                aria-label="Admin sign in"
              >
                <span>Admin</span>
              </button>
            )}
          </div>
        </div>

        {mobileDrawerOpen && (
          <div
            className="mobile-drawer-scrim"
            aria-hidden="true"
            onClick={() => setMobileDrawerOpen(false)}
          />
        )}

        <aside className={`tactical-rail ${mobileDrawerOpen ? "is-drawer-open" : ""}`}>
          <div className="rail-brand">
            <div className="brand-mark" aria-hidden="true">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="8" />
                <line x1="12" y1="2" x2="12" y2="6" />
                <line x1="12" y1="18" x2="12" y2="22" />
                <line x1="2" y1="12" x2="6" y2="12" />
                <line x1="18" y1="12" x2="22" y2="12" />
              </svg>
            </div>
            <div className="rail-brand-text">
              <h1>Hypershot</h1>
              <div className="rail-brand-sub">Weapon Analyzer</div>
            </div>
            {isAdmin && (
              <button
                type="button"
                className={`rail-sync-btn ${syncProgress?.active ? "is-syncing" : ""}`}
                onClick={handleSyncMissingImages}
                disabled={!!syncProgress?.active}
                title="Verify and sync weapon photos from hsvalues.com"
                aria-label="Sync weapon photos from hsvalues"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                  <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                  <path d="M16 16h5v5" />
                </svg>
              </button>
            )}
            <button
              type="button"
              className="rail-drawer-close"
              onClick={() => setMobileDrawerOpen(false)}
              aria-label="Close drawer"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          {syncProgress && (
            <div className="sync-progress-box" role="status" aria-live="polite">
              <div className="sync-progress-head">
                <span>Syncing photos ({syncProgress.done}/{syncProgress.total})</span>
                <span className="sync-progress-pct">{syncProgress.percent}%</span>
              </div>
              <div className="perf-bar-track">
                <div className="perf-bar-fill" style={{ transform: `scaleX(${syncProgress.percent / 100})` }} />
              </div>
              <div className="sync-progress-name">{syncProgress.currentName}</div>
            </div>
          )}

          <div className="rail-section rail-section-first">
            <div className="rail-section-label">Navigation</div>
            <nav className="rail-nav" aria-label="Main navigation">
              {(
                [
                  ["dashboard", "Weapon", filteredAnalyzed.length],
                  ["stat-rank", "Stat Ranking", null],
                  ["detail", "Inspect", null],
                  ["compare", "Compare", compareAnalyzed.length > 0 ? compareAnalyzed.length : null],
                  ["tierlist", "Tier List", null],
                  ...(isAdmin ? ([["settings", "Calibration", null]] as [TabType, string, number | null][]) : [])
                ] as [TabType, string, number | null][]
              ).map(([key, label, count]) => (
                <button
                  key={key}
                  className={`rail-nav-btn ${tab === key ? "active" : ""}`}
                  onClick={() => {
                    setTab(key);
                    setMobileDrawerOpen(false);
                  }}
                >
                  <span className="rail-nav-icon">{renderNavIcon(key)}</span>
                  <span>{label}</span>
                  {count !== null && <span className="rail-nav-badge">{count}</span>}
                </button>
              ))}
            </nav>
          </div>

        <div className="rail-section">
          <div className="rail-section-label">Loadout &amp; Class</div>
          <div className="segmented-group" role="group" aria-label="Select Loadout">
            {(["All", "Primary", "Secondary"] as const).map((lo) => (
              <button
                key={lo}
                type="button"
                className={`seg-btn ${loadout === lo ? "active" : ""}`}
                onClick={() => handleLoadoutChange(lo)}
              >
                {lo}
              </button>
            ))}
          </div>
          {loadout !== "All" && (
            <div className="rail-sub-list" role="group" aria-label="Select Sub-Loadout">
              {subOptions.map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`rail-sub-btn ${subloadout === s ? "active" : ""}`}
                  onClick={() => {
                    setSubloadout(s);
                    setMiscFilter("All");
                  }}
                >
                  <span>{s}</span>
                  <span className="font-mono" style={{ fontSize: "0.75rem", opacity: 0.78 }}>{countBySub[s] || 0}</span>
                </button>
              ))}
            </div>
          )}
          {loadout !== "All" && subloadout === "Misc" && (
            <div className="rail-misc-list" role="group" aria-label="Misc sub-category filter">
              {[{ id: "All", label: "All Misc" }, ...(MISC_ARCHETYPES[loadout] || [])].map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`rail-misc-btn ${miscFilter === a.id ? "active" : ""}`}
                  onClick={() => setMiscFilter(a.id)}
                >
                  <span>{a.label}</span>
                  <span className="rail-misc-count">{miscCounts[a.id] || 0}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="rail-section">
          <div className="rail-section-label">Trait</div>
          <div className="trait-block">
            <div className="trait-group">
              <div className="trait-header">
                <span>Fly Swatter</span>
                <span className={flySwatter === 0 ? "trait-rate-off" : "trait-rate-fly"}>
                  {flySwatter === 0 ? "Off" : `+${flySwatter === 1 ? 10 : flySwatter === 2 ? 15 : 20}%`}
                </span>
              </div>
              <div className="trait-desc">More damage at mid air (10/15/20%)</div>
              <div className="trait-pills">
                {([0, 1, 2, 3] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`trait-pill ${flySwatter === lvl ? "active-fly" : ""}`}
                    onClick={() => setFlySwatter(lvl)}
                  >
                    {lvl === 0 ? "Off" : lvl === 1 ? "I" : lvl === 2 ? "II" : "III"}
                  </button>
                ))}
              </div>
            </div>

            <div className="trait-group">
              <div className="trait-header">
                <span>Vampire</span>
                <span className={vampire === 0 ? "trait-rate-off" : "trait-rate-vamp"}>
                  {vampire === 0 ? "Off" : `${vampire * 10}%`}
                </span>
              </div>
              <div className="trait-desc">Heal of damage dealt (10/20/30%)</div>
              <div className="trait-pills">
                {([0, 1, 2, 3] as const).map((lvl) => (
                  <button
                    key={lvl}
                    type="button"
                    className={`trait-pill ${vampire === lvl ? "active-vamp" : ""}`}
                    onClick={() => setVampire(lvl)}
                  >
                    {lvl === 0 ? "Off" : lvl === 1 ? "I" : lvl === 2 ? "II" : "III"}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="rail-footer">
          {isAdmin && (
            <button
              className={`primary ${christmasMode ? "btn-winter-primary" : ""}`}
              style={{ width: "100%" }}
              onClick={() => {
                setMobileDrawerOpen(false);
                setEditingWeapon(null);
                setModalOpen(true);
              }}
            >
              {christmasMode ? (
                <>
                  <SnowmanIcon />
                  Add Winter Weapon
                  <SnowflakeIcon />
                </>
              ) : activePage ? (
                <>
                  <span>+ Add to {activePage.mode}</span>
                  <span className="rail-cta-kbd" aria-hidden="true">N</span>
                </>
              ) : (
                <>
                  <span>+ Add Weapon</span>
                  <span className="rail-cta-kbd" aria-hidden="true">N</span>
                </>
              )}
            </button>
          )}
          <div className="rail-io-row" style={!isAdmin ? { gridTemplateColumns: "minmax(0, 1fr)" } : undefined}>
            <button className="ghost" onClick={handleExportJson}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <span>Export</span>
            </button>
            {isAdmin && (
              <button className="ghost" onClick={() => fileInputRef.current?.click()}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                  <polyline points="7 10 12 15 17 10" />
                  <line x1="12" y1="15" x2="12" y2="3" />
                </svg>
                <span>Import</span>
              </button>
            )}
          </div>
          <div className="rail-account-box">
            <div className="rail-account-row">
              <span className={`rail-role-pill ${isAdmin ? "is-admin" : ""}`}>
                {isAdmin ? "Admin" : "View Only"}
              </span>
              {cloudReady && (
                <span className="muted" style={{ fontSize: "0.72rem" }}>Cloud synced</span>
              )}
            </div>
            {isAdmin ? (
              <>
                <div className="rail-account-email">Remembered (30d) · AES-256-GCM</div>
                {confirmSignOut ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    <div className="muted" style={{ fontSize: "0.72rem" }}>
                      Sign out? One-time codes cannot be reused.
                    </div>
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className="ghost"
                        style={{ flex: 1 }}
                        onClick={() => setConfirmSignOut(false)}
                        disabled={authBusy}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="danger"
                        style={{ flex: 1 }}
                        onClick={handleAdminSignOut}
                        disabled={authBusy}
                      >
                        {authBusy ? "..." : "Confirm"}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="ghost"
                    style={{ width: "100%" }}
                    onClick={() => setConfirmSignOut(true)}
                    disabled={authBusy}
                  >
                    Sign Out
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                className="ghost"
                style={{ width: "100%" }}
                onClick={() => {
                  setMobileDrawerOpen(false);
                  handleAdminSignIn();
                }}
              >
                Admin Sign In
              </button>
            )}
          </div>
          <input ref={fileInputRef} type="file" accept=".json" style={{ display: "none" }} onChange={handleImportJson} />
        </div>
      </aside>

      <div className="armory-stage">
        <div className="lobby-pages-bar" role="navigation" aria-label="Template pages for Event, Battlepass, and Bundle">
          <button
            type="button"
            className={`lobby-page-tab ${activePageId === null ? "active" : ""}`}
            onClick={() => setActivePageId(null)}
          >
            <span>Lobby (All)</span>
            <span className="font-mono" style={{ opacity: 0.72 }}>{weapons.length}</span>
          </button>
          {templatePages.map((pg) => {
            const badgeCls =
              pg.mode === "Battlepass"
                ? "mode-badge-battlepass"
                : pg.mode === "Bundle"
                  ? "mode-badge-bundle"
                  : "mode-badge-event";
            return (
              <button
                key={pg.id}
                type="button"
                className={`lobby-page-tab ${activePageId === pg.id ? "active" : ""}`}
                onClick={() => setActivePageId((cur) => (cur === pg.id ? null : pg.id))}
              >
                <span>{pg.name}</span>
                <span className={`mode-badge ${badgeCls}`}>{pg.mode}</span>
              </button>
            );
          })}
          {isAdmin && (
            <button
              type="button"
              className="lobby-add-template"
              onClick={() => {
                setEditingTemplatePage(null);
                setTemplateModalOpen(true);
              }}
            >
              + New Template
            </button>
          )}
        </div>

        {(() => {
          const bannerPage = activePage || templatePages[0];
          const safeBannerBg = sanitizeImageUrl(bannerPage.bannerImage, true);
          const isInsideBannerPage = activePage !== null;
          const badgeCls =
            bannerPage.mode === "Battlepass"
              ? "mode-badge-battlepass"
              : bannerPage.mode === "Bundle"
                ? "mode-badge-bundle"
                : "mode-badge-event";
          return (
            <div
              className={`christmas-banner ${isInsideBannerPage ? "active-event" : ""} ${!safeBannerBg ? `banner-preset-${bannerPage.themePreset}` : ""}`}
              style={safeBannerBg ? { backgroundImage: `url("${safeBannerBg}")` } : undefined}
              role="button"
              tabIndex={0}
              onClick={() => setActivePageId((cur) => (cur === bannerPage.id ? null : bannerPage.id))}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setActivePageId((cur) => (cur === bannerPage.id ? null : bannerPage.id));
                }
              }}
            >
              <div className="christmas-banner-content">
                <div className="christmas-banner-title">
                  <span>{bannerPage.name}</span>
                  <span className={`mode-badge ${badgeCls}`}>{bannerPage.mode}</span>
                  {isInsideBannerPage && <span className="christmas-banner-pill">Active Page</span>}
                </div>
                <div className="christmas-banner-sub">
                  {bannerPage.subtitle === "Tema glacier Winter dan koleksi senjata khusus Christmas Event."
                    ? "Winter Glacier theme and exclusive Christmas Event weapon collection."
                    : (bannerPage.subtitle || `Dedicated weapon collection for ${bannerPage.name}.`)}
                  {isInsideBannerPage && bannerPage.worthNote ? ` | Worth: ${bannerPage.worthNote}` : ""}
                </div>
              </div>
              <div className="banner-actions">
                <button
                  type="button"
                  className="christmas-banner-cta banner-icon-cta"
                  onClick={handleCopyAllWeapons}
                  title={copiedAll ? "Copied to clipboard" : `Copy all weapons (${bannerPage.mode} 101 Analyze)`}
                  aria-label={copiedAll ? "Copied to clipboard" : `Copy all weapons (${bannerPage.mode} 101 Analyze)`}
                >
                  {copiedAll ? <CheckActionIcon /> : <CopyActionIcon />}
                </button>
                <button
                  type="button"
                  className="christmas-banner-cta banner-icon-cta"
                  onClick={handleDownloadWeaponFrame}
                  disabled={downloadingFrame}
                  title="Download weapon list frame as PNG"
                  aria-label="Download weapon list frame as PNG"
                >
                  <DownloadActionIcon />
                </button>
                {isAdmin && isInsideBannerPage && (
                  <button
                    type="button"
                    className="christmas-banner-cta banner-icon-cta"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditingTemplatePage(bannerPage);
                      setTemplateModalOpen(true);
                    }}
                    title="Edit template page"
                    aria-label="Edit template page"
                  >
                    <EditActionIcon />
                  </button>
                )}
                {isAdmin && isInsideBannerPage && !bannerPage.builtIn && (
                  <button
                    type="button"
                    className="christmas-banner-cta"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (confirmDeletePageId === bannerPage.id) {
                        handleDeleteTemplatePage(bannerPage.id);
                      } else {
                        setConfirmDeletePageId(bannerPage.id);
                        setTimeout(() => setConfirmDeletePageId((c) => (c === bannerPage.id ? null : c)), 3200);
                      }
                    }}
                  >
                    <span>{confirmDeletePageId === bannerPage.id ? "Confirm delete?" : "Delete"}</span>
                  </button>
                )}
                <div className="christmas-banner-cta cta-toggle">
                  {bannerPage.themePreset === "glacier" && <SnowmanIcon />}
                  <span>{isInsideBannerPage ? "Back to Lobby" : `Enter ${bannerPage.mode}`}</span>
                  {bannerPage.themePreset === "glacier" && <SnowflakeIcon />}
                </div>
              </div>
            </div>
          );
        })()}

        <header className="stage-toolbar">
          <div className="stage-heading">
            <h2>{pageTitles[tab]}</h2>
            <div className="stage-meta num">
              <span>{filteredAnalyzed.length} weapons</span>
              <span>Avg score {avgCategoryScore}</span>
              {fastestTtkWeapon?.baseEval.ttkSim && (
                <span>Fastest TTK {fastestTtkWeapon.baseEval.ttkSim.ttkAvg}s</span>
              )}
            </div>
          </div>

          <div className="stage-controls">
            <div className="search-box">
              <span className="search-icon" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="11" cy="11" r="7" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
              </span>
              <input
                ref={searchInputRef}
                id="filter-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search weapons or events..."
              />
              {search ? (
                <button type="button" className="search-clear" onClick={() => setSearch("")} aria-label="Clear search">
                  x
                </button>
              ) : (
                <span className="kbd-hint search-kbd" aria-hidden="true">/</span>
              )}
            </div>

            {tab === "dashboard" && (
              <select
                id="filter-sort"
                aria-label="Sort weapons"
                style={{ width: "auto" }}
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortByType)}
              >
                <option value="score">Highest Score</option>
                <option value="ttk">Fastest TTK</option>
                <option value="dps">Highest DPS</option>
                <option value="spread">Best Spread</option>
                <option value="name">Name A-Z</option>
              </select>
            )}

            <select
              id="filter-limited"
              aria-label="Filter limited"
              style={{ width: "auto" }}
              value={limitedFilter}
              onChange={(e) => setLimitedFilter(e.target.value as "all" | "limited" | "regular")}
            >
              <option value="all">All</option>
              <option value="limited">Limited</option>
              <option value="regular">Non-limited</option>
            </select>

            <select
              id="filter-rarity"
              aria-label="Filter rarity"
              style={{ width: "auto" }}
              value={rarityFilter}
              onChange={(e) => setRarityFilter(e.target.value)}
            >
              <option value="all">All Rarities</option>
              {RARITIES.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>

            {tab === "dashboard" && (
              <div className="view-toggle" role="group" aria-label="View mode">
                <button type="button" className={viewMode === "grid" ? "active" : ""} onClick={() => setViewMode("grid")}>
                  Grid
                </button>
                <button type="button" className={viewMode === "list" ? "active" : ""} onClick={() => setViewMode("list")}>
                  List
                </button>
              </div>
            )}
          </div>
        </header>

        <main key={tab} className="tab-panel">
          {tab === "dashboard" && (
            filteredAnalyzed.length === 0 ? (
              <div className="card empty-state">
                <p className="muted">
                  {weapons.length === 0
                    ? isAdmin
                      ? "No weapons saved yet. Press N or click below to add your first weapon."
                      : "No weapons published yet."
                    : `No weapons match filter ${categoryLabel}${search ? ` and query "${search}"` : ""}.`}
                </p>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
                  {isAdmin && (
                    <button
                      className="primary"
                      onClick={() => {
                        setEditingWeapon(null);
                        setModalOpen(true);
                      }}
                    >
                      + Add Weapon
                    </button>
                  )}
                  {weapons.length > 0 && (
                    <button className="ghost" onClick={resetAllFilters}>
                      Reset filters
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div ref={weaponListFrameRef} className="weapon-export-frame">
                {viewMode === "grid" && heroWeapon && (
                  <section className="hero-spotlight">
                    <div className={`hero-visual ${rarityFrameClass(heroWeapon)}`}>
                      {resolveCleanWeaponImageSrc(heroWeapon.imageUrl) ? (
                        <img src={resolveCleanWeaponImageSrc(heroWeapon.imageUrl)} alt={heroWeapon.name} crossOrigin="anonymous" />
                      ) : (
                        <span className="weapon-thumb-placeholder" style={{ fontSize: "1.6rem" }}>
                          {getInitials(heroWeapon.name)}
                        </span>
                      )}
                    </div>

                    <div className="hero-info">
                      <div className="hero-header-line">
                        <span className="hero-rank-pill">#1</span>
                        <div className="weapon-title-inline">
                          <div className={`hero-title ${rarityNameClass(heroWeapon)}`} onClick={() => openDetail(heroWeapon.id)}>
                            {heroWeapon.name}
                          </div>
                          {renderBalanceBadges(heroWeapon, true)}
                        </div>
                      </div>
                      {heroWeapon.obtainable && (
                        <div className="muted" style={{ fontSize: "0.78rem" }}>
                          Obtainable: <strong style={{ color: "var(--ink-1)" }}>{heroWeapon.obtainable}</strong>
                        </div>
                      )}
                      <div className="tag-row">
                        {heroWeapon.limited && <span className="tag limited">Limited</span>}
                        {heroWeapon.fireMode && <span className="tag">{heroWeapon.fireMode}</span>}
                        {renderClassTags(heroWeapon)}
                        {heroWeapon.event && <span className="tag">{heroWeapon.event}</span>}
                        {heroWeapon.studAnalysis ? (
                          <span className="stud-range-pill">
                            {heroWeapon.studAnalysis.startStuds}-&gt;{heroWeapon.studAnalysis.endStuds}st ({heroWeapon.studAnalysis.minDamagePct}%) {heroWeapon.studAnalysis.rangeTier}
                          </span>
                        ) : (
                          heroWeapon.hasFalloff && <span className="tag warn">has falloff</span>
                        )}
                        {heroWeapon.baseEval.ttkSim && (
                          <span className="ttk-pill" title={ttkTitle(heroWeapon)}>
                            <span className="ttk-icon"><HeadshotIcon size={20} /></span>
                            <span className="ttk-pill-time">{heroWeapon.baseEval.ttkSim.ttkAvg}s</span>
                            <span className={`stat-tier-text ${getTierInkClass(heroWeapon.baseEval.ttkSim.ttkTier)}`}>
                              {heroWeapon.baseEval.ttkSim.ttkTier}
                            </span>
                          </span>
                        )}
                      </div>

                      <div className="hero-stats-strip">
                        {["dps", "body", "hs", "rps"].map((k) => {
                          const item = heroWeapon.baseEval.statResults[k];
                          const fillPct = item && item.score !== null ? Math.max(0.06, item.score / 100) : 0;
                          return (
                            <div className="hero-stat-pill" key={k}>
                              <span className="hero-stat-label">
                                <span className="stat-glyph">{renderStatGlyph(k)}</span>
                                {(STAT_LABELS as Record<string, string>)[k]}
                              </span>
                              <div className="hero-stat-val-row">
                                <strong>{item && item.value !== null ? item.value : "-"}</strong>
                                {item && item.tier ? (
                                  <span className={`stat-tier-text ${getTierInkClass(item.tier)}`}>{item.tier}</span>
                                ) : (
                                  <span className="muted">-</span>
                                )}
                              </div>
                              <div className="mini-stat-meter">
                                <div
                                  className="mini-stat-meter-fill"
                                  style={{ transform: `scaleX(${fillPct})`, background: getTierFill(item?.tier) }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                      {renderVampireBar(heroWeapon.vampireHeal)}
                    </div>

                    <div className="hero-right">
                      <div className="tier-perf-wrap">
                        <div className="hero-score-header">
                          <div className="tier-line">
                            <TierBadge tier={heroWeapon.displayTier} tierColors={settings.tierColors} />
                            <span className="perf-text">Perfection {heroWeapon.displayPerfection}%</span>
                            {heroWeapon.manualTier && (
                              <span className="tag">system: {heroWeapon.systemTier}</span>
                            )}
                          </div>
                          <span className="hero-score-num">{heroWeapon.finalScore}</span>
                        </div>
                        <div className="perf-bar-track">
                          <div className="perf-bar-fill" style={{ transform: `scaleX(${heroWeapon.displayPerfection / 100})` }} />
                        </div>
                      </div>

                      {renderMiniSparkline(heroWeapon.spreadMetrics)}

                      <div className={`hero-actions ${isAdmin ? "is-admin" : ""}`}>
                        <button
                          className={`icon-btn ${copiedId === heroWeapon.id ? "success-flash" : "ghost"}`}
                          onClick={() => handleCopyWeapon(heroWeapon)}
                          title={copiedId === heroWeapon.id ? "Copied" : "Copy formatted text"}
                          aria-label={copiedId === heroWeapon.id ? "Copied" : "Copy formatted text"}
                        >
                          {copiedId === heroWeapon.id ? <CheckActionIcon /> : <CopyActionIcon />}
                        </button>
                        <button
                          className={`icon-btn ${compareIds.includes(heroWeapon.id) ? "btn-compare-active" : "ghost"}`}
                          onClick={() => toggleCompareWeapon(heroWeapon.id, heroWeapon.name)}
                          title={compareIds.includes(heroWeapon.id) ? "Remove from comparison" : "Compare weapon"}
                          aria-label={compareIds.includes(heroWeapon.id) ? "Remove from comparison" : "Compare weapon"}
                        >
                          <CompareActionIcon />
                        </button>
                        <button
                          className="icon-btn primary"
                          onClick={() => openDetail(heroWeapon.id)}
                          title="Inspect weapon details"
                          aria-label="Inspect weapon details"
                        >
                          <DetailActionIcon />
                        </button>
                        {isAdmin && (
                          <button
                            className="icon-btn ghost"
                            onClick={() => openNerfBuff(heroWeapon)}
                            title="Log Nerf / Buff patch"
                            aria-label="Log Nerf / Buff patch"
                          >
                            <NerfBuffActionIcon />
                          </button>
                        )}
                        {isAdmin && (
                          <button
                            className="icon-btn ghost"
                            onClick={() => openEdit(heroWeapon)}
                            title="Edit weapon"
                            aria-label="Edit weapon"
                          >
                            <EditActionIcon />
                          </button>
                        )}
                      </div>
                    </div>
                  </section>
                )}

                {viewMode === "grid" ? (
                  <div className="weapon-grid">
                    {restWeapons.map((w, i) => {
                      const rank = i + 2;
                      return (
                        <article className="armory-card" key={w.id}>
                          <div className="armory-card-top">
                            <div className={`armory-thumb ${rarityFrameClass(w)}`}>
                              {resolveCleanWeaponImageSrc(w.imageUrl) ? (
                                <img src={resolveCleanWeaponImageSrc(w.imageUrl)} alt={w.name} crossOrigin="anonymous" />
                              ) : (
                                <span className="weapon-thumb-placeholder">{getInitials(w.name)}</span>
                              )}
                            </div>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                                <div className="weapon-title-inline">
                                  <div className={`weapon-name ${rarityNameClass(w)}`} onClick={() => openDetail(w.id)}>{w.name}</div>
                                  {renderBalanceBadges(w)}
                                </div>
                                <span className="armory-rank-tag">#{rank}</span>
                              </div>
                              {w.obtainable && (
                                <div className="muted" style={{ fontSize: "0.73rem", marginBottom: 4 }}>
                                  Obtainable: {w.obtainable}
                                </div>
                              )}
                              <div className="tag-row">
                                {w.limited && <span className="tag limited">Limited</span>}
                                {w.fireMode && <span className="tag">{w.fireMode}</span>}
                                {renderClassTags(w)}
                                {w.event && <span className="tag">{w.event}</span>}
                                {w.studAnalysis && (
                                  <span className="stud-range-pill">
                                    {w.studAnalysis.startStuds}-&gt;{w.studAnalysis.endStuds}st ({w.studAnalysis.minDamagePct}%)
                                  </span>
                                )}
                                {w.baseEval.ttkSim && (
                                  <span className="ttk-pill" title={ttkTitle(w)}>
                                    <span className="ttk-icon"><HeadshotIcon size={18} /></span>
                                    <span className="ttk-pill-time">{w.baseEval.ttkSim.ttkAvg}s</span>
                                    <span className={`stat-tier-text ${getTierInkClass(w.baseEval.ttkSim.ttkTier)}`}>
                                      {w.baseEval.ttkSim.ttkTier}
                                    </span>
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          <div className="verdict-plate">
                            <TierBadge tier={w.displayTier} tierColors={settings.tierColors} />
                            <div className="verdict-main">
                              <div className="verdict-top">
                                <div className="tier-line">
                                  <span className="perf-text">Perfection {w.displayPerfection}%</span>
                                  {w.manualTier && <span className="tag">system: {w.systemTier}</span>}
                                </div>
                                <span className="card-score-num">
                                  {w.finalScore}<span className="card-score-max">/100</span>
                                </span>
                              </div>
                              <div className="perf-bar-track">
                                <div className="perf-bar-fill" style={{ transform: `scaleX(${w.displayPerfection / 100})` }} />
                              </div>
                            </div>
                          </div>

                          <div className="mini-stats-grid">
                            {["dps", "body", "hs", "rps", "ammo", "spread"].map((k) => {
                              const item = w.baseEval.statResults[k];
                              const fillPct = item && item.score !== null ? Math.max(0.06, item.score / 100) : 0;
                              return (
                                <div className="mini-stat" key={k}>
                                  <span className="mini-stat-label">
                                    <span className="stat-glyph">{renderStatGlyph(k)}</span>
                                    {(STAT_LABELS as Record<string, string>)[k]}
                                  </span>
                                  <div className="mini-stat-val-row">
                                    <span className="mini-stat-val">{formatStatVal(k, item?.value)}</span>
                                    {item && item.tier ? (
                                      <span className={`stat-tier-text ${getTierInkClass(item.tier)}`}>{item.tier}</span>
                                    ) : (
                                      <span className="muted">-</span>
                                    )}
                                  </div>
                                  <div className="mini-stat-meter">
                                    <div
                                      className="mini-stat-meter-fill"
                                      style={{ transform: `scaleX(${fillPct})`, background: getTierFill(item?.tier) }}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>

                          {renderMiniSparkline(w.spreadMetrics)}
                          {renderVampireBar(w.vampireHeal)}

                          <div className={`armory-card-actions-4 ${isAdmin ? "is-admin" : ""}`}>
                            <button
                              className={`icon-btn ${copiedId === w.id ? "success-flash" : "ghost"}`}
                              onClick={() => handleCopyWeapon(w)}
                              title={copiedId === w.id ? "Copied" : "Copy formatted text"}
                              aria-label={copiedId === w.id ? "Copied" : "Copy formatted text"}
                            >
                              {copiedId === w.id ? <CheckActionIcon /> : <CopyActionIcon />}
                            </button>
                            <button
                              className={`icon-btn ${compareIds.includes(w.id) ? "btn-compare-active" : "ghost"}`}
                              onClick={() => toggleCompareWeapon(w.id, w.name)}
                              title={compareIds.includes(w.id) ? "Remove from comparison" : "Compare weapon"}
                              aria-label={compareIds.includes(w.id) ? "Remove from comparison" : "Compare weapon"}
                            >
                              <CompareActionIcon />
                            </button>
                            <button
                              className="icon-btn"
                              onClick={() => openDetail(w.id)}
                              title="Inspect weapon details"
                              aria-label="Inspect weapon details"
                            >
                              <DetailActionIcon />
                            </button>
                            {isAdmin && (
                              <button
                                className="icon-btn ghost"
                                onClick={() => openNerfBuff(w)}
                                title="Log Nerf / Buff patch"
                                aria-label="Log Nerf / Buff patch"
                              >
                                <NerfBuffActionIcon />
                              </button>
                            )}
                            {isAdmin && (
                              <button
                                className="icon-btn ghost"
                                onClick={() => openEdit(w)}
                                title="Edit weapon"
                                aria-label="Edit weapon"
                              >
                                <EditActionIcon />
                              </button>
                            )}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                ) : (
                  <div className="weapon-list">
                    {filteredAnalyzed.map((w, idx) => (
                      <div className="weapon-row" key={w.id}>
                        <div className={`rank-badge ${idx === 0 ? "rank-1" : idx === 1 ? "rank-2" : idx === 2 ? "rank-3" : ""}`}>
                          #{idx + 1}
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                          <div className={`armory-thumb ${rarityFrameClass(w)}`} style={{ width: 44, height: 44 }}>
                            {resolveCleanWeaponImageSrc(w.imageUrl) ? (
                              <img src={resolveCleanWeaponImageSrc(w.imageUrl)} alt={w.name} crossOrigin="anonymous" />
                            ) : (
                              <span className="weapon-thumb-placeholder" style={{ fontSize: "0.78rem" }}>{getInitials(w.name)}</span>
                            )}
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div className="weapon-title-inline">
                              <div className={`weapon-name ${rarityNameClass(w)}`} onClick={() => openDetail(w.id)}>{w.name}</div>
                              {renderBalanceBadges(w)}
                            </div>
                            <div className="tag-row">
                              {w.limited && <span className="tag limited">Limited</span>}
                              {w.fireMode && <span className="tag">{w.fireMode}</span>}
                                {renderClassTags(w)}
                              {w.baseEval.ttkSim && (
                                <span className="ttk-pill" title={ttkTitle(w)}>
                                  <span className="ttk-icon"><HeadshotIcon size={18} /></span>
                                  <span className="ttk-pill-time">{w.baseEval.ttkSim.ttkAvg}s</span>
                                  <span className={`stat-tier-text ${getTierInkClass(w.baseEval.ttkSim.ttkTier)}`}>
                                    {w.baseEval.ttkSim.ttkTier}
                                  </span>
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                        <div className="tier-perf-wrap">
                          <div className="tier-line">
                            <TierBadge tier={w.displayTier} tierColors={settings.tierColors} />
                            <span className="perf-text">{w.displayPerfection}%</span>
                            {w.manualTier && <span className="tag">system: {w.systemTier}</span>}
                          </div>
                          <div className="perf-bar-track">
                            <div className="perf-bar-fill" style={{ transform: `scaleX(${w.displayPerfection / 100})` }} />
                          </div>
                        </div>
                        <div className="mini-stats-grid">
                          {["dps", "body", "hs", "rps", "ammo", "spread"].map((k) => {
                            const item = w.baseEval.statResults[k];
                            const fillPct = item && item.score !== null ? Math.max(0.06, item.score / 100) : 0;
                            return (
                              <div className="mini-stat" key={k}>
                                <span className="mini-stat-label">
                                  <span className="stat-glyph">{renderStatGlyph(k)}</span>
                                  {(STAT_LABELS as Record<string, string>)[k]}
                                </span>
                                <div className="mini-stat-val-row">
                                  <span className="mini-stat-val">{formatStatVal(k, item?.value)}</span>
                                  {item && item.tier ? (
                                    <span className={`stat-tier-text ${getTierInkClass(item.tier)}`}>{item.tier}</span>
                                  ) : (
                                    <span className="muted">-</span>
                                  )}
                                </div>
                                <div className="mini-stat-meter">
                                  <div
                                    className="mini-stat-meter-fill"
                                    style={{ transform: `scaleX(${fillPct})`, background: getTierFill(item?.tier) }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        <div className="row-actions">
                          <button
                            className={`icon-btn ${copiedId === w.id ? "success-flash" : "ghost"}`}
                            onClick={() => handleCopyWeapon(w)}
                            title={copiedId === w.id ? "Copied" : "Copy formatted text"}
                            aria-label={copiedId === w.id ? "Copied" : "Copy formatted text"}
                          >
                            {copiedId === w.id ? <CheckActionIcon /> : <CopyActionIcon />}
                          </button>
                          <button
                            className={`icon-btn ${compareIds.includes(w.id) ? "btn-compare-active" : "ghost"}`}
                            onClick={() => toggleCompareWeapon(w.id, w.name)}
                            title={compareIds.includes(w.id) ? "Remove from comparison" : "Compare weapon"}
                            aria-label={compareIds.includes(w.id) ? "Remove from comparison" : "Compare weapon"}
                          >
                            <CompareActionIcon />
                          </button>
                          <button
                            className="icon-btn"
                            onClick={() => openDetail(w.id)}
                            title="Inspect weapon details"
                            aria-label="Inspect weapon details"
                          >
                            <DetailActionIcon />
                          </button>
                          {isAdmin && (
                            <button
                              className="icon-btn ghost"
                              onClick={() => openNerfBuff(w)}
                              title="Log Nerf / Buff patch"
                              aria-label="Log Nerf / Buff patch"
                            >
                              <NerfBuffActionIcon />
                            </button>
                          )}
                          {isAdmin && (
                            <button
                              className="icon-btn ghost"
                              onClick={() => openEdit(w)}
                              title="Edit weapon"
                              aria-label="Edit weapon"
                            >
                              <EditActionIcon />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          )}

        {tab === "stat-rank" && (
          <div className="card">
            <div className="sub-tabs">
              {STAT_KEYS.map((k) => (
                <button key={k} className={`nav-tab ${statTab === k ? "active" : ""}`} onClick={() => setStatTab(k)}>
                  {(STAT_LABELS as Record<string, string>)[k]}
                </button>
              ))}
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Rank</th>
                    <th>Weapon</th>
                    <th>{(STAT_LABELS as Record<string, string>)[statTab]} Value</th>
                    <th>Stat Tier</th>
                    <th>Final Tier</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredAnalyzed.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="muted">No weapons in category {categoryLabel} yet.</td>
                    </tr>
                  ) : (
                    [...filteredAnalyzed]
                      .sort((a, b) => (b.baseEval.statResults[statTab]?.score ?? -1) - (a.baseEval.statResults[statTab]?.score ?? -1))
                      .map((w, idx) => {
                        const res = w.baseEval.statResults[statTab];
                        return (
                          <tr key={w.id}>
                            <td>#{idx + 1}</td>
                            <td>
                            <span className="weapon-title-inline">
                              <span className={`weapon-name ${rarityNameClass(w)}`} onClick={() => openDetail(w.id)}>{w.name}</span>
                              {renderBalanceBadges(w)}
                            </span>
                          </td>
                            <td>{formatStatVal(statTab, res?.value)}</td>
                            <td>{res && res.tier ? <><TierBadge tier={res.tier} mini tierColors={settings.tierColors} /> <span className="muted">{res.perfection}%</span></> : "-"}</td>
                            <td><TierBadge tier={w.displayTier} mini tierColors={settings.tierColors} /> <span className="muted">{w.displayPerfection}%</span></td>
                          </tr>
                        );
                      })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === "detail" && (
          !detailAnalyzed ? (
            <div className="card empty-state"><p className="muted">No weapon available to inspect.</p></div>
          ) : (
            <>
              <div className="card" style={{ marginBottom: 16 }}>
                <SingleWeaponLogoPicker
                  weapons={weapons}
                  selectedId={detailAnalyzed.id}
                  onSelect={(id) => setSelectedWeaponId(id)}
                  actions={
                    <>
                      <button onClick={() => handleCopyWeapon(detailAnalyzed)}>
                        {copiedId === detailAnalyzed.id ? <CheckActionIcon /> : <CopyActionIcon />}
                        <span>{copiedId === detailAnalyzed.id ? "Copied" : "Copy"}</span>
                      </button>
                      <button
                        className={compareIds.includes(detailAnalyzed.id) ? "btn-compare-active" : "ghost"}
                        onClick={() => toggleCompareWeapon(detailAnalyzed.id, detailAnalyzed.name)}
                      >
                        <CompareActionIcon />
                        <span>{compareIds.includes(detailAnalyzed.id) ? "In Compare" : "Compare"}</span>
                      </button>
                      {isAdmin && (
                        <>
                          <button onClick={() => openNerfBuff(detailAnalyzed)}>
                            <NerfBuffActionIcon />
                            <span>Nerf / Buff</span>
                          </button>
                          <button onClick={() => openEdit(detailAnalyzed)}>
                            <EditActionIcon />
                            <span>Edit</span>
                          </button>
                          {confirmDeleteId === detailAnalyzed.id ? (
                            <button className="danger" onClick={() => handleDeleteWeapon(detailAnalyzed.id)}>
                              Confirm delete?
                            </button>
                          ) : (
                            <button
                              className="danger"
                              onClick={() => {
                                setConfirmDeleteId(detailAnalyzed.id);
                                setTimeout(() => setConfirmDeleteId((cur) => (cur === detailAnalyzed.id ? null : cur)), 3200);
                              }}
                            >
                              Delete
                            </button>
                          )}
                        </>
                      )}
                    </>
                  }
                />
              </div>

              <section className="dossier-hero">
                <div className={`dossier-visual ${rarityFrameClass(detailAnalyzed)}`}>
                  {resolveCleanWeaponImageSrc(detailAnalyzed.imageUrl) ? (
                    <img src={resolveCleanWeaponImageSrc(detailAnalyzed.imageUrl)} alt={detailAnalyzed.name} />
                  ) : (
                    <span className="weapon-thumb-placeholder" style={{ fontSize: "1.6rem" }}>
                      {getInitials(detailAnalyzed.name)}
                    </span>
                  )}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}>
                  <div className="weapon-title-inline">
                    <h2 className={rarityNameClass(detailAnalyzed)} style={{ fontSize: "1.48rem", lineHeight: 1.18 }}>{detailAnalyzed.name}</h2>
                    {renderBalanceBadges(detailAnalyzed, true)}
                  </div>
                  {detailAnalyzed.obtainable && (
                    <div className="muted">
                      Obtainable: <strong style={{ color: "var(--ink-1)" }}>{detailAnalyzed.obtainable}</strong>
                    </div>
                  )}
                  <div className="tag-row">
                    <span className="tag">{detailAnalyzed.loadout} {detailAnalyzed.subloadout}</span>
                    {detailAnalyzed.fireMode && <span className="tag">{detailAnalyzed.fireMode}</span>}
                    {renderClassTags(detailAnalyzed)}
                    {detailAnalyzed.limited && <span className="tag limited">Limited</span>}
                    {detailAnalyzed.event && <span className="tag">{detailAnalyzed.event}</span>}
                    {detailAnalyzed.baseEval.ttkSim && (
                      <span className="ttk-pill">
                        <span className="ttk-icon"><HeadshotIcon size={18} /></span>
                        <span className="ttk-pill-time">{detailAnalyzed.baseEval.ttkSim.ttkAvg}s</span>
                        <span className={`stat-tier-text ${getTierInkClass(detailAnalyzed.baseEval.ttkSim.ttkTier)}`}>
                          {detailAnalyzed.baseEval.ttkSim.ttkTier}
                        </span>
                      </span>
                    )}
                  </div>
                  {detailAnalyzed.vampireHeal && renderVampireBar(detailAnalyzed.vampireHeal)}
                </div>

                <div className="verdict-plate">
                  <TierBadge tier={detailAnalyzed.displayTier} tierColors={settings.tierColors} />
                  <div className="verdict-main">
                    <div className="verdict-top">
                      <span className="perf-text">Perfection {detailAnalyzed.displayPerfection}%</span>
                      <span className="card-score-num">
                        {detailAnalyzed.finalScore}<span className="card-score-max">/100</span>
                      </span>
                    </div>
                    <div className="perf-bar-track">
                      <div className="perf-bar-fill" style={{ transform: `scaleX(${detailAnalyzed.displayPerfection / 100})` }} />
                    </div>
                    {detailAnalyzed.manualTier && (
                      <div className="muted" style={{ fontSize: "0.72rem" }}>
                        Manual override; system: {detailAnalyzed.systemTier} ({detailAnalyzed.systemPerfection}%)
                      </div>
                    )}
                  </div>
                </div>
              </section>

              {detailAnalyzed.studAnalysis ? (() => {
                const sa = detailAnalyzed.studAnalysis;
                const maxScale = Math.max(150, sa.endStuds + 20);
                const startPos = Math.min(82, Math.max(8, (sa.startStuds / maxScale) * 100));
                const endPos = Math.min(94, Math.max(startPos + 10, (sa.endStuds / maxScale) * 100));
                const closeSample = sa.samples[0];
                const midSample = sa.samples.find((s) => s.studs >= sa.midStuds) || sa.samples[4];
                const farSample = sa.samples[sa.samples.length - 1];
                return (
                  <div className="stud-smart-panel" style={{ marginBottom: 16 }}>
                    <div className="stud-smart-head">
                      <div>
                        <div className="section-title" style={{ marginBottom: 2 }}>Stud Distance &amp; Damage Falloff Telemetry</div>
                        <div className="stud-bar-caption">
                          Full damage up to <strong>{sa.startStuds} studs</strong>, then drops to <strong>{sa.minDamagePct}%</strong> by <strong>{sa.endStuds} studs</strong>.
                        </div>
                      </div>
                      <span className="stud-range-pill">
                        Range Tier {sa.rangeTier} ({sa.rangeScore}/100)
                      </span>
                    </div>

                    <div className="stud-falloff-bar-wrap">
                      <div className="stud-falloff-bar" />
                      <span className="stud-bar-tick" style={{ left: `${startPos}%` }}>
                        <i />
                        <b>{sa.startStuds}</b>
                      </span>
                      <span className="stud-bar-tick" style={{ left: `${endPos}%` }}>
                        <i />
                        <b>{sa.endStuds} studs</b>
                      </span>
                    </div>

                    <div className="stud-smart-kpis">
                      <div className="stud-kpi-item">
                        <span>Close vs Max-Studs Score</span>
                        <strong>
                          Close: {detailAnalyzed.baseEval.score} ({detailAnalyzed.baseEval.tier}) -&gt; Max Studs: {detailAnalyzed.falloffEval?.score ?? "-"} ({detailAnalyzed.falloffEval?.tier ?? "-"})
                        </strong>
                      </div>
                      <div className="stud-kpi-item">
                        <span>200 HP Kill Breakpoint</span>
                        <strong>
                          {sa.baseShotsBody !== null
                            ? sa.keepsKillBreakpoint
                              ? `Holds ${sa.baseShotsBody}-shot kill across 0-150+ studs`
                              : `Holds ${sa.baseShotsBody}-shot kill up to ${sa.optimalKillStuds} studs (${sa.farShotsBody} shots at ${sa.endStuds}+ studs)`
                            : "-"}
                        </strong>
                      </div>
                      <div className="stud-kpi-item">
                        <span>Smart Blend Weight</span>
                        <strong>
                          {sa.closeWeightPct}% Close + {sa.farWeightPct}% Long = {detailAnalyzed.finalScore}/100
                        </strong>
                      </div>
                    </div>

                    <div className="stud-zone-grid">
                      <div className="stud-zone-col">
                        <span>Close (0-{sa.startStuds} studs)</span>
                        <strong>100% | DPS {closeSample?.dps ?? "-"} | Body {closeSample?.body ?? "-"}</strong>
                        <small>200HP TTK: {closeSample?.ttkAvg != null ? `${closeSample.ttkAvg}s` : "-"}</small>
                      </div>
                      <div className="stud-zone-col">
                        <span>Mid (~{midSample?.studs ?? sa.midStuds} studs)</span>
                        <strong>{midSample?.damagePct ?? sa.midDamagePct}% | DPS {midSample?.dps ?? "-"} | Body {midSample?.body ?? "-"}</strong>
                        <small>200HP TTK: {midSample?.ttkAvg != null ? `${midSample.ttkAvg}s` : "-"}</small>
                      </div>
                      <div className="stud-zone-col">
                        <span>Max ({sa.endStuds}+ studs)</span>
                        <strong>{sa.minDamagePct}% | DPS {farSample?.dps ?? "-"} | Body {farSample?.body ?? "-"}</strong>
                        <small>200HP TTK: {farSample?.ttkAvg != null ? `${farSample.ttkAvg}s` : "-"}</small>
                      </div>
                    </div>
                  </div>
                );
              })() : (
                detailAnalyzed.hasFalloff && detailAnalyzed.falloffEval && (
                  <div className="alert-box alert-warn" style={{ marginBottom: 16 }}>
                    <strong>Has falloff:</strong> {detailAnalyzed.falloff?.note || "Before vs after distance"} | Before: {detailAnalyzed.baseEval.tier} ({detailAnalyzed.baseEval.score}) | After: {detailAnalyzed.falloffEval.tier} ({detailAnalyzed.falloffEval.score}) | 50:50 Final = {detailAnalyzed.finalScore}
                  </div>
                )
              )}

              <div className="grid-2" style={{ marginBottom: 16 }}>
                <div className="card">
                  <div className="section-title">Stat Telemetry &amp; Normalized Scores</div>
                  <div className="dossier-stat-list">
                    {STAT_KEYS.filter((k) => k !== "half" || detailAnalyzed.baseEval.statResults.half?.value !== null).map((k) => {
                      const res = detailAnalyzed.baseEval.statResults[k];
                      const afterRes = detailAnalyzed.falloffEval?.statResults[k];
                      const fillPct = res && res.score !== null ? Math.max(0.05, res.score / 100) : 0;
                      return (
                        <div className="dossier-stat-row" key={k}>
                          <div className="dossier-stat-head">
                            <span className="dossier-stat-name">
                              <span className="stat-glyph">{renderStatGlyph(k)}</span>
                              <span>{(STAT_LABELS as Record<string, string>)[k]}</span>
                            </span>
                            <div className="dossier-stat-right">
                              <span className="dossier-stat-val">
                                {formatStatVal(k, res?.value)}
                                {detailAnalyzed.hasFalloff && afterRes && afterRes.value !== null && afterRes.value !== res?.value
                                  ? ` -> ${formatStatVal(k, afterRes.value)}`
                                  : ""}
                              </span>
                              {res && res.tier && (
                                <span className={`stat-tier-text ${getTierInkClass(res.tier)}`}>{res.tier}</span>
                              )}
                              {res && res.perfection !== null && (
                                <span className="dossier-stat-pct">{res.perfection}%</span>
                              )}
                            </div>
                          </div>
                          <div className="dossier-meter-track">
                            <div
                              className="dossier-meter-fill"
                              style={{ transform: `scaleX(${fillPct})`, background: getTierFill(res?.tier) }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <WeaponRadarChart
                  weapons={[toChartItem(detailAnalyzed)]}
                  title={`6-Stat Radar Profile (${detailAnalyzed.name})`}
                />
              </div>

              <div className="grid-2">
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <SpreadChart metrics={detailAnalyzed.spreadMetrics} />

                  <div className="card">
                    <div className="section-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="ttk-icon"><HeadshotIcon size={20} /></span>
                      <span>200 HP Enemy TTK Simulation</span>
                    </div>
                    {detailAnalyzed.baseEval.ttkSim ? (
                      <>
                        <div className="ttk-kpi-grid">
                          <div className="ttk-kpi-cell">
                            <span className="ttk-kpi-label">Body Kill</span>
                            <div className="ttk-kpi-val">{detailAnalyzed.baseEval.ttkSim.ttkBody}s</div>
                            <span className="ttk-kpi-sub">{detailAnalyzed.baseEval.ttkSim.shotsBody} shots</span>
                          </div>
                          <div className="ttk-kpi-cell">
                            <span className="ttk-kpi-label">Head Kill</span>
                            <div className="ttk-kpi-val">{detailAnalyzed.baseEval.ttkSim.ttkHead}s</div>
                            <span className="ttk-kpi-sub">{detailAnalyzed.baseEval.ttkSim.shotsHead} shots</span>
                          </div>
                          <div className="ttk-kpi-cell">
                            <span className="ttk-kpi-label">Duel Avg (60/40)</span>
                            <div className="ttk-kpi-val">
                              <span>{detailAnalyzed.baseEval.ttkSim.ttkAvg}s</span>
                              <span className={`stat-tier-text ${getTierInkClass(detailAnalyzed.baseEval.ttkSim.ttkTier)}`}>
                                {detailAnalyzed.baseEval.ttkSim.ttkTier}
                              </span>
                            </div>
                            <span className="ttk-kpi-sub">Perfection {detailAnalyzed.baseEval.ttkSim.ttkPerfection}%</span>
                          </div>
                        </div>
                        <div className="dossier-meter-track" style={{ marginBottom: 8 }}>
                          <div
                            className="dossier-meter-fill"
                            style={{
                              transform: `scaleX(${Math.max(0.06, detailAnalyzed.baseEval.ttkSim.ttkScore / 100)})`,
                              background: getTierFill(detailAnalyzed.baseEval.ttkSim.ttkTier)
                            }}
                          />
                        </div>
                        <p className="muted">
                          TTK Score {detailAnalyzed.baseEval.ttkSim.ttkScore}/100 (25% weight toward final score + +{detailAnalyzed.baseEval.ttkSim.ttkBonus} bonus).
                        </p>
                        {detailAnalyzed.baseEval.ttkSim.mechanicNote && (
                          <div className="mechanic-note">
                            <strong>{detailAnalyzed.archetype?.label || "Mechanic"}</strong>
                            <span>{detailAnalyzed.baseEval.ttkSim.mechanicNote}</span>
                            {detailAnalyzed.baseEval.ttkSim.coldTtk != null && (
                              <span>Cold start TTK {detailAnalyzed.baseEval.ttkSim.coldTtk}s</span>
                            )}
                            {detailAnalyzed.miscSubtypeInferred && (
                              <span className="muted">Sub-category guessed from name and stats. Edit the weapon to set it.</span>
                            )}
                          </div>
                        )}
                      </>
                    ) : (
                      <p className="muted">Fill Body and RPS stats to run TTK simulation.</p>
                    )}
                  </div>
                </div>

                <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  <div className="section-title" style={{ marginBottom: 0 }}>Notes, Reviewer &amp; Discord Export</div>
                  <div className="dossier-notes-grid">
                    <div className="dossier-note-item">
                      <span className="dossier-note-label">System tier</span>
                      <span className="dossier-note-val">
                        <span className={`stat-tier-text ${getTierInkClass(detailAnalyzed.systemTier)}`}>
                          {detailAnalyzed.systemTier}
                        </span>{" "}
                        ({detailAnalyzed.systemPerfection}%)
                      </span>
                    </div>
                    <div className="dossier-note-item">
                      <span className="dossier-note-label">Reviewer tier</span>
                      <span className="dossier-note-val">
                        {detailAnalyzed.reviewerTier
                          ? `${detailAnalyzed.reviewerTier}${detailAnalyzed.reviewerPerfection != null ? ` (${detailAnalyzed.reviewerPerfection}%)` : ""}`
                          : "No data"}
                      </span>
                    </div>
                    <div className="dossier-note-item">
                      <span className="dossier-note-label">Rarity</span>
                      <span className="dossier-note-val">
                        {detailAnalyzed.rarity ? (
                          <span className={`tag rarity-tag rarity-${detailAnalyzed.rarity.toLowerCase()}`}>
                            {detailAnalyzed.rarity}
                          </span>
                        ) : (
                          "-"
                        )}
                      </span>
                    </div>
                    <div className="dossier-note-item">
                      <span className="dossier-note-label">P2W Tier</span>
                      <span className="dossier-note-val">{detailAnalyzed.p2wTier || "-"}</span>
                    </div>
                    <div className="dossier-note-item">
                      <span className="dossier-note-label">Similarity</span>
                      <span className="dossier-note-val">{detailAnalyzed.similarity || "-"}</span>
                    </div>
                  </div>
                  <div className="dossier-note-item" style={{ borderBottom: "none", paddingBottom: 0 }}>
                    <span className="dossier-note-label">Reason / Notes</span>
                    <span className="dossier-note-val">{detailAnalyzed.reason || "-"}</span>
                  </div>
                  <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <span className="muted">Ready-to-paste Discord snippet</span>
                      <button type="button" className="primary" onClick={() => handleCopyWeapon(detailAnalyzed)}>
                        {copiedId === detailAnalyzed.id ? <CheckActionIcon /> : <CopyActionIcon />}
                        <span>{copiedId === detailAnalyzed.id ? "Copied" : "Copy Text"}</span>
                      </button>
                    </div>
                    <pre className="discord-preview-box">{formatWeaponCopyText(detailAnalyzed)}</pre>
                  </div>
                </div>
              </div>

              {Array.isArray(detailAnalyzed.balanceHistory) && detailAnalyzed.balanceHistory.length > 0 && (
                <div className="card" style={{ marginTop: 16 }}>
                  <div className="section-title">
                    Balance Patch History ({detailAnalyzed.buffCount || 0} Buff / {detailAnalyzed.nerfCount || 0} Nerf)
                  </div>
                  <div className="balance-history-list">
                    {detailAnalyzed.balanceHistory.map((entry) => {
                      const statDiffs = (["dps", "body", "hs", "rps", "ammo"] as const)
                        .map((k) => {
                          const prevV = entry.prevStats?.[k] ?? null;
                          const nextV = entry.newStats?.[k] ?? null;
                          if (prevV === nextV) return null;
                          return { key: k, prevV, nextV };
                        })
                        .filter((d): d is { key: "dps" | "body" | "hs" | "rps" | "ammo"; prevV: number | null; nextV: number | null } => d !== null);
                      const dateLabel = new Date(entry.date).toLocaleDateString("en-US", {
                        year: "numeric",
                        month: "short",
                        day: "numeric"
                      });
                      return (
                        <div className="balance-history-item" key={entry.id}>
                          <div className="balance-history-head">
                            <span className={`balance-badge ${entry.type === "buff" ? "is-buff" : "is-nerf"}`}>
                              {entry.type === "buff" ? "Buff" : "Nerf"}
                            </span>
                            <span className="muted" style={{ fontSize: "0.76rem" }}>{dateLabel}</span>
                          </div>
                          {entry.note && <div style={{ fontSize: "0.84rem" }}>{entry.note}</div>}
                          {statDiffs.length > 0 && (
                            <div className="balance-history-diffs">
                              {statDiffs.map((d) => {
                                const improved =
                                  d.key === "ammo" && (d.nextV === -1 || d.prevV === -1)
                                    ? d.nextV === -1
                                    : (d.nextV ?? 0) > (d.prevV ?? 0);
                                return (
                                  <span key={d.key} className={`balance-diff-tag ${improved ? "is-buff" : "is-nerf"}`}>
                                    {(STAT_LABELS as Record<string, string>)[d.key]}: {formatStatVal(d.key, d.prevV)} -&gt; {formatStatVal(d.key, d.nextV)}
                                  </span>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )
        )}

        {tab === "compare" && (
          <>
            <div className="card" style={{ marginBottom: 16 }}>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <div className="section-title" style={{ margin: 0 }}>Data-Center Comparator Slots (max 3 weapons)</div>
                <div style={{ display: "flex", gap: 8 }}>
                  {weapons.length >= 2 && compareAnalyzed.length < 2 && (
                    <button
                      type="button"
                      className="primary"
                      onClick={() => {
                        const top = filteredAnalyzed.length >= 2 ? filteredAnalyzed : (analyzeWeaponsBatch(weapons, settings, activeTraits) as AnalyzedWeapon[]).sort((a, b) => b.finalScore - a.finalScore);
                        setCompareIds([top[0]?.id || "", top[1]?.id || "", top[2]?.id || ""]);
                      }}
                    >
                      Auto-Fill Top 3
                    </button>
                  )}
                  {compareAnalyzed.length > 0 && (
                    <button type="button" className="ghost" onClick={() => setCompareIds(["", "", ""])}>
                      Reset slots
                    </button>
                  )}
                </div>
              </div>
              <CompareLogoPicker
                weapons={weapons}
                compareIds={compareIds}
                onChangeCompareIds={setCompareIds}
              />
            </div>

            {compareAnalyzed.length === 0 ? (
              <div className="card empty-state">
                <p className="muted">Select at least 2 weapon logos above (or click Compare on any weapon card) to unlock the Smart Comparator verdict, radar overlay, spread curves, and head-to-head table.</p>
                {weapons.length >= 2 && (
                  <button
                    type="button"
                    className="primary"
                    onClick={() => {
                      const top = filteredAnalyzed.length >= 2 ? filteredAnalyzed : weapons.map((w) => analyzeWeapon(w, settings, activeTraits) as AnalyzedWeapon).sort((a, b) => b.finalScore - a.finalScore);
                      setCompareIds([top[0]?.id || "", top[1]?.id || "", top[2]?.id || ""]);
                    }}
                  >
                    Compare Top 3 Now
                  </button>
                )}
              </div>
            ) : (
              <>
                {compareVerdictData?.verdict && (() => {
                  const v = compareVerdictData.verdict;
                  const winWeapon = compareAnalyzed[v.winnerSlot] || compareAnalyzed[0];
                  return (
                    <section className="cmp-verdict-section" aria-label="Smart Comparator overall verdict">
                      <div className="cmp-verdict-hero">
                        <div className={`cmp-verdict-logo ${winWeapon ? rarityFrameClass(winWeapon) : ""}`}>
                          <span className={`logo-slot-num s${v.winnerSlot + 1}`}>{v.winnerSlot + 1}</span>
                          {resolveCleanWeaponImageSrc(winWeapon?.imageUrl) ? (
                            <img src={resolveCleanWeaponImageSrc(winWeapon?.imageUrl)} alt={winWeapon.name} />
                          ) : (
                            <span className="weapon-thumb-placeholder">
                              {getInitials(winWeapon?.name || "W")}
                            </span>
                          )}
                        </div>

                        <div className="cmp-verdict-body">
                          <div className="cmp-verdict-tag-row">
                            <span className="cmp-verdict-crown">
                              {v.isTie ? "Overall Tied" : "Overall Better"}
                            </span>
                            <TierBadge tier={v.winnerTier} mini tierColors={settings.tierColors} />
                            <span className="muted">
                              Leads in {v.winnerStatWins}/{v.totalDimensions} combat metrics
                            </span>
                          </div>
                          <div className="cmp-verdict-headline">{v.headline}</div>
                          {v.reasons.length > 0 && (
                            <ul className="cmp-verdict-reasons">
                              {v.reasons.map((reason, rIdx) => (
                                <li key={rIdx}>{reason}</li>
                              ))}
                            </ul>
                          )}
                        </div>

                        <div className="cmp-verdict-score-box">
                          <TierBadge tier={v.winnerTier} tierColors={settings.tierColors} />
                          <div className="card-score-num">
                            {v.winnerScore}<span className="card-score-max">/100</span>
                          </div>
                          <span className="muted" style={{ fontSize: "0.75rem" }}>
                            Perfection {v.winnerPerfection}%
                          </span>
                        </div>
                      </div>

                      <div className="cmp-podium-strip">
                        {compareVerdictData.ranking.map((rk) => {
                          const isTop = rk.rank === 1 && !v.isTie;
                          return (
                            <div
                              key={`${rk.id}-${rk.slotIdx}`}
                              className={`cmp-podium-item ${isTop ? "is-overall-best" : ""}`}
                            >
                              <div className="cmp-podium-left">
                                <span className="cmp-podium-rank">#{rk.rank}</span>
                                <span
                                  className="viz-dot"
                                  style={{
                                    background:
                                      rk.slotIdx === 0
                                        ? "var(--series-1)"
                                        : rk.slotIdx === 1
                                          ? "var(--series-2)"
                                          : "var(--series-3)"
                                  }}
                                />
                                <div style={{ minWidth: 0 }}>
                                  <div className={`cmp-podium-name ${rarityNameClass(compareAnalyzed[rk.slotIdx])}`} title={rk.displayName}>
                                    S{rk.slotIdx + 1}: {rk.displayName}
                                  </div>
                                  <div className="cmp-podium-sub">
                                    {rk.statWins}/{rk.totalDimensions} stat wins
                                    {rk.rank > 1 && rk.scoreDeltaFromBest < 0
                                      ? ` (${rk.scoreDeltaFromBest} pts)`
                                      : ""}
                                  </div>
                                </div>
                              </div>
                              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                                <span className="cmp-bar-val">{rk.finalScore}</span>
                                <TierBadge tier={rk.displayTier} mini tierColors={settings.tierColors} />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  );
                })()}

                <div className="grid-2" style={{ marginBottom: 16 }}>
                  <WeaponRadarChart
                    weapons={compareAnalyzed.map(toChartItem)}
                    title="6-Stat Radar Overlay (Head-to-Head)"
                  />
                  <CompareSpreadLineChart weapons={compareAnalyzed.map(toChartItem)} />
                </div>

                {compareVerdictData?.studComparison && (
                  <div style={{ marginBottom: 16 }}>
                    <StudFalloffCompareChart studComparison={compareVerdictData.studComparison} />
                  </div>
                )}

                <div className="card">
                  <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 16 }}>
                    <div className="section-title" style={{ margin: 0 }}>Visual Stat Comparison Matrix</div>
                    <div className="quick-chips">
                      {["all", "score", "ttk", "dps", "body", "hs", "rps", "ammo", "spread"].map((mk) => (
                        <button
                          key={mk}
                          type="button"
                          className={`quick-chip ${compareMetricFilter === mk ? "active" : ""}`}
                          onClick={() => setCompareMetricFilter(mk)}
                        >
                          {mk === "all" ? "All" : mk === "score" ? "Final Score" : mk === "ttk" ? "200HP TTK" : (STAT_LABELS as Record<string, string>)[mk]}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="cmp-bars-matrix">
                    {(compareMetricFilter === "all" || compareMetricFilter === "score") && (() => {
                      const best = Math.max(...compareAnalyzed.map((w) => w.finalScore));
                      return (
                        <div className="cmp-stat-group">
                          <div className="cmp-stat-group-head">
                            <span className="cmp-stat-group-title">Final Score &amp; Perfection Tier</span>
                          </div>
                          {compareAnalyzed.map((w, idx) => {
                            const isWin = compareAnalyzed.length > 1 && w.finalScore === best;
                            return (
                              <div className="cmp-bar-row" key={`${w.id}-${idx}`}>
                                <div className="cmp-bar-name">
                                  <span className="viz-dot" style={{ background: idx === 0 ? "var(--series-1)" : idx === 1 ? "var(--series-2)" : "var(--series-3)" }} />
                                  <span className={rarityNameClass(w)}>{w.name}</span>
                                </div>
                                <div className="cmp-bar-track">
                                  <div
                                    className="cmp-bar-fill"
                                    style={{
                                      transform: `scaleX(${Math.max(0.04, w.finalScore / 100)})`,
                                      background: idx === 0 ? "var(--series-1)" : idx === 1 ? "var(--series-2)" : "var(--series-3)"
                                    }}
                                  />
                                </div>
                                <div className="cmp-bar-readout">
                                  {isWin && <span className="cmp-win-tag">WIN</span>}
                                  <span className="cmp-bar-val">{w.finalScore}</span>
                                  <span className={`stat-tier-text ${getTierInkClass(w.displayTier)}`}>{w.displayTier}</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}

                    {(compareMetricFilter === "all" || compareMetricFilter === "ttk") && (() => {
                      const valid = compareAnalyzed.map((w) => w.baseEval.ttkSim?.ttkAvg).filter((v): v is number => v !== undefined && v !== null);
                      const best = valid.length > 0 ? Math.min(...valid) : null;
                      return (
                        <div className="cmp-stat-group">
                          <div className="cmp-stat-group-head">
                            <span className="cmp-stat-group-title">
                              <span className="ttk-icon"><HeadshotIcon size={16} /></span>
                              <span>200 HP TTK (Lower is faster)</span>
                            </span>
                          </div>
                          {compareAnalyzed.map((w, idx) => {
                            const sim = w.baseEval.ttkSim;
                            const isWin = compareAnalyzed.length > 1 && best !== null && sim?.ttkAvg === best;
                            const barPct = sim ? Math.max(0.06, sim.ttkScore / 100) : 0;
                            return (
                              <div className="cmp-bar-row" key={`${w.id}-${idx}`}>
                                <div className="cmp-bar-name">
                                  <span className="viz-dot" style={{ background: idx === 0 ? "var(--series-1)" : idx === 1 ? "var(--series-2)" : "var(--series-3)" }} />
                                  <span className={rarityNameClass(w)}>{w.name} ({w.fireMode || "Auto"})</span>
                                </div>
                                <div className="cmp-bar-track">
                                  <div
                                    className="cmp-bar-fill"
                                    style={{
                                      transform: `scaleX(${barPct})`,
                                      background: idx === 0 ? "var(--series-1)" : idx === 1 ? "var(--series-2)" : "var(--series-3)"
                                    }}
                                  />
                                </div>
                                <div className="cmp-bar-readout">
                                  {isWin && <span className="cmp-win-tag">WIN</span>}
                                  <span className="cmp-bar-val">{sim ? `${sim.ttkAvg}s` : "-"}</span>
                                  {sim && <span className={`stat-tier-text ${getTierInkClass(sim.ttkTier)}`}>{sim.ttkTier}</span>}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })()}

                    {["dps", "body", "hs", "rps", "ammo", "spread"]
                      .filter((k) => compareMetricFilter === "all" || compareMetricFilter === k)
                      .map((k) => {
                        const vals = compareAnalyzed.map((w) => {
                          const v = w.baseEval.statResults[k]?.value ?? 0;
                          return k === "ammo" && v === -1 ? 0 : v;
                        });
                        const maxVal = Math.max(...vals, 1);
                        const bestScore = Math.max(...compareAnalyzed.map((w) => w.baseEval.statResults[k]?.score ?? -1));
                        return (
                          <div className="cmp-stat-group" key={k}>
                            <div className="cmp-stat-group-head">
                              <span className="cmp-stat-group-title">
                                <span className="stat-glyph">{renderStatGlyph(k)}</span>
                                <span>{(STAT_LABELS as Record<string, string>)[k]}</span>
                              </span>
                            </div>
                            {compareAnalyzed.map((w, idx) => {
                              const res = w.baseEval.statResults[k];
                              const isWin = compareAnalyzed.length > 1 && res && res.score === bestScore && bestScore >= 0;
                              const barPct =
                                k === "ammo" && res?.value === -1
                                  ? 1
                                  : k === "spread"
                                    ? res && res.score !== null
                                      ? Math.max(0.05, res.score / 100)
                                      : 0
                                    : res && res.value !== null
                                      ? Math.max(0.05, res.value / maxVal)
                                      : 0;
                              return (
                                <div className="cmp-bar-row" key={`${w.id}-${idx}`}>
                                  <div className="cmp-bar-name">
                                    <span className="viz-dot" style={{ background: idx === 0 ? "var(--series-1)" : idx === 1 ? "var(--series-2)" : "var(--series-3)" }} />
                                    <span className={rarityNameClass(w)}>{w.name}</span>
                                  </div>
                                  <div className="cmp-bar-track">
                                    <div
                                      className="cmp-bar-fill"
                                      style={{
                                        transform: `scaleX(${barPct})`,
                                        background: idx === 0 ? "var(--series-1)" : idx === 1 ? "var(--series-2)" : "var(--series-3)"
                                      }}
                                    />
                                  </div>
                                  <div className="cmp-bar-readout">
                                    {isWin && <span className="cmp-win-tag">WIN</span>}
                                    <span className="cmp-bar-val">{formatStatVal(k, res?.value)}</span>
                                    {res && res.tier && (
                                      <span className={`stat-tier-text ${getTierInkClass(res.tier)}`}>{res.tier}</span>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                  </div>
                </div>

                {compareVerdictData && (
                  <div className="card" style={{ marginTop: 16 }}>
                    <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 12 }}>
                      <div className="section-title" style={{ margin: 0 }}>Head-to-Head Comparison Table &amp; Tier Breakdown</div>
                      <span className="muted">Highlighted cells mark the leading weapon on each metric</span>
                    </div>

                    <div className="table-wrap">
                      <table className="cmp-detail-table">
                        <thead>
                          <tr>
                            <th>Metric</th>
                            {compareAnalyzed.map((w, idx) => {
                              const rk = compareVerdictData.ranking.find((r) => r.slotIdx === idx);
                              const isOverallBest =
                                compareAnalyzed.length >= 2 &&
                                rk?.rank === 1 &&
                                !compareVerdictData.verdict?.isTie;
                              return (
                                <th key={`${w.id}-${idx}`}>
                                  <div className="cmp-th-weapon">
                                    <div className={`cmp-th-thumb ${rarityFrameClass(w)}`}>
                                      <span className={`logo-slot-num s${idx + 1}`}>{idx + 1}</span>
                                      {resolveCleanWeaponImageSrc(w.imageUrl) ? (
                                        <img src={resolveCleanWeaponImageSrc(w.imageUrl)} alt={w.name} />
                                      ) : (
                                        <span className="weapon-thumb-placeholder" style={{ fontSize: "0.74rem" }}>
                                          {getInitials(w.name)}
                                        </span>
                                      )}
                                    </div>
                                    <div className="cmp-th-meta">
                                      <span className="cmp-th-title">
                                        <span className={rarityNameClass(w)}>{rk?.displayName || w.name}</span>
                                        {isOverallBest && <span className="cmp-win-tag">BETTER</span>}
                                      </span>
                                      <span className="cmp-th-sub">
                                        {w.loadout} {w.subloadout}
                                        {w.archetype ? ` / ${w.archetype.label}` : ""} ({w.fireMode || "Auto"})
                                        {w.rarity ? ` - ${w.rarity}` : ""}
                                      </span>
                                    </div>
                                  </div>
                                </th>
                              );
                            })}
                            {compareAnalyzed.length >= 2 && <th>Edge &amp; Margin</th>}
                          </tr>
                        </thead>
                        <tbody>
                          {(() => {
                            const rowMeta = compareVerdictData.rows.find((r) => r.key === "final");
                            const winSlot =
                              rowMeta && !rowMeta.isTie && rowMeta.winnerSlots.length === 1
                                ? rowMeta.winnerSlots[0]
                                : null;
                            const winRank =
                              winSlot !== null
                                ? compareVerdictData.ranking.find((r) => r.slotIdx === winSlot)
                                : null;
                            return (
                              <tr>
                                <td><strong>Overall Tier &amp; Score</strong></td>
                                {compareAnalyzed.map((w, idx) => {
                                  const rk = compareVerdictData.ranking.find((r) => r.slotIdx === idx);
                                  const isCellWin =
                                    compareAnalyzed.length >= 2 &&
                                    Boolean(rowMeta?.winnerSlots.includes(idx)) &&
                                    !rowMeta?.isTie;
                                  return (
                                    <td key={`${w.id}-${idx}`} className={isCellWin ? "cmp-cell-win" : ""}>
                                      <div className="cmp-cell-main">
                                        <TierBadge tier={w.displayTier} mini tierColors={settings.tierColors} />
                                        <span className="cmp-cell-num">{w.finalScore}/100</span>
                                        {isCellWin && <span className="cmp-win-tag">#{rk?.rank || 1}</span>}
                                      </div>
                                      <span className="cmp-cell-sub">
                                        Perfection {w.displayPerfection}%
                                        {w.manualTier ? ` (system: ${w.systemTier})` : ""}
                                      </span>
                                    </td>
                                  );
                                })}
                                {compareAnalyzed.length >= 2 && (
                                  <td>
                                    {winRank ? (
                                      <span className="cmp-delta-pill">
                                        <span>{winRank.displayName}</span>
                                        <span>({rowMeta?.deltaLabel})</span>
                                      </span>
                                    ) : (
                                      <span className="cmp-delta-tie">{rowMeta?.deltaLabel || "Tied"}</span>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })()}

                          {(() => {
                            const rowMeta = compareVerdictData.rows.find((r) => r.key === "ttk");
                            if (!rowMeta) return null;
                            const winSlot =
                              !rowMeta.isTie && rowMeta.winnerSlots.length === 1
                                ? rowMeta.winnerSlots[0]
                                : null;
                            const winRank =
                              winSlot !== null
                                ? compareVerdictData.ranking.find((r) => r.slotIdx === winSlot)
                                : null;
                            return (
                              <tr>
                                <td>
                                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                                    <span className="ttk-icon"><HeadshotIcon size={16} /></span>
                                    <strong>200 HP Enemy TTK</strong>
                                  </span>
                                </td>
                                {compareAnalyzed.map((w, idx) => {
                                  const sim = w.baseEval.ttkSim;
                                  const isCellWin =
                                    compareAnalyzed.length >= 2 &&
                                    rowMeta.winnerSlots.includes(idx) &&
                                    !rowMeta.isTie;
                                  return (
                                    <td key={`${w.id}-${idx}`} className={isCellWin ? "cmp-cell-win" : ""}>
                                      {sim ? (
                                        <>
                                          <div className="cmp-cell-main">
                                            <span className="cmp-cell-num">{sim.ttkAvg}s</span>
                                            <span className={`stat-tier-text ${getTierInkClass(sim.ttkTier)}`}>
                                              {sim.ttkTier}
                                            </span>
                                            {isCellWin && <span className="cmp-win-tag">WIN</span>}
                                          </div>
                                          <span className="cmp-cell-sub">
                                            Body {sim.shotsBody} hits ({sim.ttkBody}s) / Head {sim.shotsHead} hits ({sim.ttkHead}s)
                                          </span>
                                        </>
                                      ) : (
                                        <span className="muted">-</span>
                                      )}
                                    </td>
                                  );
                                })}
                                {compareAnalyzed.length >= 2 && (
                                  <td>
                                    {winRank ? (
                                      <span className="cmp-delta-pill">
                                        <span>{winRank.displayName}</span>
                                        <span>({rowMeta.deltaLabel})</span>
                                      </span>
                                    ) : (
                                      <span className="cmp-delta-tie">{rowMeta.deltaLabel}</span>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })()}

                          {(["dps", "body", "hs", "rps", "ammo", "spread"] as const).map((k) => {
                            const rowMeta = compareVerdictData.rows.find((r) => r.key === k);
                            if (!rowMeta) return null;
                            const winSlot =
                              !rowMeta.isTie && rowMeta.winnerSlots.length === 1
                                ? rowMeta.winnerSlots[0]
                                : null;
                            const winRank =
                              winSlot !== null
                                ? compareVerdictData.ranking.find((r) => r.slotIdx === winSlot)
                                : null;
                            return (
                              <tr key={k}>
                                <td>
                                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                                    <span className="stat-glyph">{renderStatGlyph(k)}</span>
                                    <strong>{rowMeta.label}</strong>
                                  </span>
                                </td>
                                {compareAnalyzed.map((w, idx) => {
                                  const sr = w.baseEval.statResults[k];
                                  const isCellWin =
                                    compareAnalyzed.length >= 2 &&
                                    rowMeta.winnerSlots.includes(idx) &&
                                    !rowMeta.isTie;
                                  return (
                                    <td key={`${w.id}-${idx}`} className={isCellWin ? "cmp-cell-win" : ""}>
                                      {sr && sr.value !== null ? (
                                        <>
                                          <div className="cmp-cell-main">
                                            <span className="cmp-cell-num">{formatStatVal(k, sr.value)}</span>
                                            {sr.tier && (
                                              <span className={`stat-tier-text ${getTierInkClass(sr.tier)}`}>
                                                {sr.tier}
                                              </span>
                                            )}
                                            {isCellWin && <span className="cmp-win-tag">WIN</span>}
                                          </div>
                                          <span className="cmp-cell-sub">
                                            {k === "spread" && w.spreadMetrics
                                              ? `Avg ${w.spreadMetrics.spreadAvg} / Max ${w.spreadMetrics.spreadMax}`
                                              : sr.perfection !== null
                                                ? `Perfection ${sr.perfection}% (score ${sr.score})`
                                                : ""}
                                          </span>
                                        </>
                                      ) : (
                                        <span className="muted">-</span>
                                      )}
                                    </td>
                                  );
                                })}
                                {compareAnalyzed.length >= 2 && (
                                  <td>
                                    {winRank ? (
                                      <span className="cmp-delta-pill">
                                        <span>{winRank.displayName}</span>
                                        <span>({rowMeta.deltaLabel})</span>
                                      </span>
                                    ) : (
                                      <span className="cmp-delta-tie">{rowMeta.deltaLabel}</span>
                                    )}
                                  </td>
                                )}
                              </tr>
                            );
                          })}

                          {(() => {
                            const studRangeRow = compareVerdictData.rows.find((r) => r.key === "stud_range");
                            const farEvalRow = compareVerdictData.rows.find((r) => r.key === "far_eval");
                            if (!studRangeRow && !farEvalRow) return null;
                            const rWinSlot =
                              studRangeRow && !studRangeRow.isTie && studRangeRow.winnerSlots.length === 1
                                ? studRangeRow.winnerSlots[0]
                                : null;
                            const rWinRank =
                              rWinSlot !== null
                                ? compareVerdictData.ranking.find((r) => r.slotIdx === rWinSlot)
                                : null;
                            const fWinSlot =
                              farEvalRow && !farEvalRow.isTie && farEvalRow.winnerSlots.length === 1
                                ? farEvalRow.winnerSlots[0]
                                : null;
                            const fWinRank =
                              fWinSlot !== null
                                ? compareVerdictData.ranking.find((r) => r.slotIdx === fWinSlot)
                                : null;
                            return (
                              <>
                                {studRangeRow && (
                                  <tr>
                                    <td><strong>Stud Falloff Range</strong></td>
                                    {compareAnalyzed.map((w, idx) => {
                                      const sa = w.studAnalysis;
                                      const isCellWin =
                                        compareAnalyzed.length >= 2 &&
                                        studRangeRow.winnerSlots.includes(idx) &&
                                        !studRangeRow.isTie;
                                      return (
                                        <td key={`${w.id}-${idx}`} className={isCellWin ? "cmp-cell-win" : ""}>
                                          {sa ? (
                                            <>
                                              <div className="cmp-cell-main">
                                                <span className="cmp-cell-num">
                                                  {sa.startStuds}-&gt;{sa.endStuds}st ({sa.minDamagePct}%)
                                                </span>
                                                <span className={`stat-tier-text ${getTierInkClass(sa.rangeTier)}`}>
                                                  {sa.rangeTier}
                                                </span>
                                                {isCellWin && <span className="cmp-win-tag">WIN</span>}
                                              </div>
                                              <span className="cmp-cell-sub">
                                                {sa.optimalKillStuds != null
                                                  ? sa.keepsKillBreakpoint
                                                    ? `Holds ${sa.baseShotsBody}-shot kill to 150+ st`
                                                    : `${sa.baseShotsBody}-shot kill up to ${sa.optimalKillStuds}st`
                                                  : `Range score ${sa.rangeScore}`}
                                              </span>
                                            </>
                                          ) : (
                                            <>
                                              <div className="cmp-cell-main">
                                                <span className="cmp-cell-num">No falloff (100%)</span>
                                                {isCellWin && <span className="cmp-win-tag">WIN</span>}
                                              </div>
                                              <span className="cmp-cell-sub">Full damage at all stud distances</span>
                                            </>
                                          )}
                                        </td>
                                      );
                                    })}
                                    {compareAnalyzed.length >= 2 && (
                                      <td>
                                        {rWinRank ? (
                                          <span className="cmp-delta-pill">
                                            <span>{rWinRank.displayName}</span>
                                            <span>({studRangeRow.deltaLabel})</span>
                                          </span>
                                        ) : (
                                          <span className="cmp-delta-tie">{studRangeRow.deltaLabel}</span>
                                        )}
                                      </td>
                                    )}
                                  </tr>
                                )}

                                {farEvalRow && (
                                  <tr>
                                    <td><strong>Long-Range Score (Max Studs)</strong></td>
                                    {compareAnalyzed.map((w, idx) => {
                                      const fe = w.falloffEval || w.baseEval;
                                      const isCellWin =
                                        compareAnalyzed.length >= 2 &&
                                        farEvalRow.winnerSlots.includes(idx) &&
                                        !farEvalRow.isTie;
                                      return (
                                        <td key={`${w.id}-${idx}`} className={isCellWin ? "cmp-cell-win" : ""}>
                                          <div className="cmp-cell-main">
                                            <TierBadge tier={fe.tier} mini tierColors={settings.tierColors} />
                                            <span className="cmp-cell-num">{fe.score}/100</span>
                                            {isCellWin && <span className="cmp-win-tag">WIN</span>}
                                          </div>
                                          <span className="cmp-cell-sub">
                                            DPS {fe.statResults.dps?.value ?? "-"} / Body {fe.statResults.body?.value ?? "-"}
                                          </span>
                                        </td>
                                      );
                                    })}
                                    {compareAnalyzed.length >= 2 && (
                                      <td>
                                        {fWinRank ? (
                                          <span className="cmp-delta-pill">
                                            <span>{fWinRank.displayName}</span>
                                            <span>({farEvalRow.deltaLabel})</span>
                                          </span>
                                        ) : (
                                          <span className="cmp-delta-tie">{farEvalRow.deltaLabel}</span>
                                        )}
                                      </td>
                                    )}
                                  </tr>
                                )}
                              </>
                            );
                          })()}

                          {compareAnalyzed.some((w) => w.vampireHeal !== null) && (
                            <tr>
                              <td><strong>Vampire Lifesteal</strong></td>
                              {compareAnalyzed.map((w, idx) => (
                                <td key={`${w.id}-${idx}`}>
                                  {w.vampireHeal ? (
                                    <>
                                      <div className="cmp-cell-main">
                                        <span className="cmp-cell-num">
                                          +{w.vampireHeal.healPerSec ?? 0} HP/s
                                        </span>
                                      </div>
                                      <span className="cmp-cell-sub">
                                        +{w.vampireHeal.healBody ?? 0} body / +{w.vampireHeal.healHead ?? 0} head
                                      </span>
                                    </>
                                  ) : (
                                    <span className="muted">-</span>
                                  )}
                                </td>
                              ))}
                              {compareAnalyzed.length >= 2 && <td><span className="cmp-delta-tie">Active trait</span></td>}
                            </tr>
                          )}

                          {compareAnalyzed.length >= 2 && (
                            <tr>
                              <td><strong>Total Metric Wins</strong></td>
                              {compareAnalyzed.map((w, idx) => {
                                const rk = compareVerdictData.ranking.find((r) => r.slotIdx === idx);
                                const maxWins = Math.max(...compareVerdictData.ranking.map((r) => r.statWins));
                                const isMostWins = rk && rk.statWins === maxWins && maxWins > 0;
                                return (
                                  <td key={`${w.id}-${idx}`} className={isMostWins ? "cmp-cell-win" : ""}>
                                    <div className="cmp-cell-main">
                                      <span className="cmp-cell-num">
                                        {rk ? `${rk.statWins} / ${rk.totalDimensions}` : "-"}
                                      </span>
                                      {isMostWins && <span className="cmp-win-tag">MOST WINS</span>}
                                    </div>
                                    <span className="cmp-cell-sub">
                                      {rk && rk.winLabels.length > 0 ? rk.winLabels.join(", ") : "No outright metric lead"}
                                    </span>
                                  </td>
                                );
                              })}
                              <td>
                                {compareVerdictData.verdict && !compareVerdictData.verdict.isTie ? (
                                  <span className="cmp-delta-pill">
                                    Better: {compareVerdictData.verdict.winnerName} ({compareVerdictData.verdict.winnerTier})
                                  </span>
                                ) : (
                                  <span className="cmp-delta-tie">Tied</span>
                                )}
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            )}
          </>
        )}

        {tab === "tierlist" && (
          <div className="card">
            <div className="section-title">Tier List {categoryLabel}</div>
            {[...TIERS].reverse().map((tier) => {
              const items = filteredAnalyzed
                .filter((w) => w.displayTier === tier)
                .sort((a, b) => b.displayPerfection - a.displayPerfection);
              const bg = settings.tierColors[tier] || (DEFAULT_TIER_COLORS as Record<string, string>)[tier];
              return (
                <div className="tierlist-row" key={tier}>
                  <div className="tierlist-label" style={{ background: bg }}>{tier}</div>
                  <div className="tierlist-items">
                    {items.length === 0 ? (
                      <span className="muted">-</span>
                    ) : (
                      items.map((w) => {
                        const rankIdx = filteredAnalyzed.findIndex((x) => x.id === w.id) + 1;
                        return (
                          <div
                            className={`tierlist-tile ${rarityFrameClass(w)}`}
                            key={w.id}
                            onClick={() => {
                              setHoveredTierCard(null);
                              openDetail(w.id);
                            }}
                            onMouseEnter={(e) => {
                              if (window.innerWidth <= 960 || !window.matchMedia("(hover: hover)").matches) return;
                              const rect = e.currentTarget.getBoundingClientRect();
                              const cardW = 360;
                              const cardH = 420;
                              const gap = 12;
                              const left =
                                rect.right + gap + cardW <= window.innerWidth - 12
                                  ? rect.right + gap
                                  : Math.max(12, rect.left - cardW - gap);
                              const top = Math.max(
                                12,
                                Math.min(rect.top - 12, window.innerHeight - cardH - 12)
                              );
                              setHoveredTierCard({ weapon: w, rank: rankIdx, left, top });
                            }}
                            onMouseLeave={() => setHoveredTierCard(null)}
                          >
                            {resolveCleanWeaponImageSrc(w.imageUrl) ? (
                              <img src={resolveCleanWeaponImageSrc(w.imageUrl)} alt={w.name} />
                            ) : (
                              <span className="weapon-thumb-placeholder">{getInitials(w.name)}</span>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {tab === "settings" && isAdmin && (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="card">
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 12 }}>
                <div className="section-title" style={{ margin: 0 }}>Threshold Settings ({settingsTitle})</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    className="primary"
                    onClick={() => {
                      syncCalibrationToCloud(settings, conflicts);
                      showToast("Calibration saved to Firebase Cloud.", "ok");
                    }}
                  >
                    Save to Cloud
                  </button>
                  <button
                    className="ghost"
                    onClick={() => {
                      if (!rustReady) {
                        showToast("Rust engine is still loading...", "info");
                        return;
                      }
                      const res = calibrateThresholdsForSubLoadout(weapons, settings, settingsLoadout, settingsSubloadout, settingsMisc);
                      const nextSettings: SettingsState = {
                        ...settings,
                        thresholds: { ...settings.thresholds, [currentKey]: res.thresholds }
                      };
                      const nextConflicts = { ...conflicts, [currentKey]: res.conflicts as Record<string, boolean> };
                      setSettings(nextSettings);
                      setConflicts(nextConflicts);
                      syncCalibrationToCloud(nextSettings, nextConflicts);
                      showToast(`Auto-calibrated ${settingsTitle}.`, "ok");
                    }}
                  >
                    Auto-calibrate from weapons
                  </button>
                  <button
                    className="danger"
                    onClick={() => {
                      const def = createDefaultSettings();
                      setSettings(def);
                      setConflicts({});
                      syncCalibrationToCloud(def, {});
                      showToast("Thresholds and weights reset to default.", "info");
                    }}
                  >
                    Reset to default
                  </button>
                </div>
              </div>
              <div className="quick-chips" style={{ marginBottom: 12 }}>
                {(["Primary", "Secondary"] as const).map((lo) => (
                  <button
                    key={lo}
                    type="button"
                    className={`quick-chip ${settingsLoadout === lo ? "active" : ""}`}
                    onClick={() => {
                      setLoadout(lo);
                      const firstSub = (SUB_LOADOUTS as Record<string, string[]>)[lo]?.[0] || "Rifle";
                      setSubloadout(firstSub);
                    }}
                  >
                    {lo}
                  </button>
                ))}
                {((SUB_LOADOUTS as Record<string, string[]>)[settingsLoadout] || []).map((sub) => (
                  <button
                    key={sub}
                    type="button"
                    className={`quick-chip ${settingsSubloadout === sub ? "active" : ""}`}
                    onClick={() => {
                      setLoadout(settingsLoadout);
                      setSubloadout(sub);
                      setMiscFilter("All");
                    }}
                  >
                    {sub}
                  </button>
                ))}
              </div>
              {settingsSubloadout === "Misc" && (
                <div className="quick-chips" style={{ marginBottom: 12 }} role="group" aria-label="Misc sub-category calibration">
                  {(MISC_ARCHETYPES[settingsLoadout] || []).map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      className={`quick-chip ${settingsMisc === a.id ? "active" : ""}`}
                      title={a.summary}
                      onClick={() => {
                        setLoadout(settingsLoadout);
                        setSubloadout("Misc");
                        setMiscFilter(a.id);
                      }}
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
              )}
              <p className="muted" style={{ marginBottom: 10 }}>
                Score anchors left to right: F (5), D (25), C/Average (36), B (48), A (60), S (71), SS (80.5), SS+ (88.5), WTF (94.5), WTF+ (98.5).
              </p>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Stat</th>
                      <th>F</th><th>D</th><th>C</th><th>B</th><th>A</th><th>S</th><th>SS</th><th>SS+</th><th>WTF</th><th>WTF+</th>
                    </tr>
                  </thead>
                  <tbody>
                    {STAT_KEYS.map((statKey) => (
                      <tr key={statKey}>
                        <td>
                          {(STAT_LABELS as Record<string, string>)[statKey]}{" "}
                          {activeConflicts[statKey] && <span className="tag warn">! conflict</span>}
                        </td>
                        {(activeThresholds[statKey] || []).map((val, idx) => (
                          <td key={idx}>
                            <input
                              type="number"
                              step="any"
                              style={{ minWidth: 66 }}
                              value={val}
                              onChange={(e) => {
                                const num = Number(e.target.value);
                                if (Number.isNaN(num)) return;
                                setSettings((prev) => {
                                  const nextTh = structuredClone(prev.thresholds);
                                  if (!nextTh[currentKey]) {
                                    nextTh[currentKey] = structuredClone(fallbackThresholds);
                                  }
                                  nextTh[currentKey][statKey][idx] = num;
                                  return { ...prev, thresholds: nextTh };
                                });
                              }}
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="card">
              <div className="section-title">Stat Weights ({settingsTitle})</div>
              <div className="grid-3">
                {STAT_KEYS.map((statKey) => (
                  <div className="field-group" key={statKey}>
                    <label>{(STAT_LABELS as Record<string, string>)[statKey]} (%)</label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={activeWeights[statKey] ?? 0}
                      onChange={(e) => {
                        const num = Math.max(0, Number(e.target.value || 0));
                        setSettings((prev) => {
                          const nextWt = structuredClone(prev.weights);
                          if (!nextWt[currentKey]) {
                            nextWt[currentKey] = structuredClone(fallbackWeights);
                          }
                          nextWt[currentKey][statKey] = num;
                          return { ...prev, weights: nextWt };
                        });
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="card">
              <div className="section-title">Half Stat Direction &amp; Tier Colors</div>
              <div className="field-group" style={{ maxWidth: 340, marginBottom: 14 }}>
                <label htmlFor="half-dir-select">Half stat direction</label>
                <select
                  id="half-dir-select"
                  value={settings.halfDirection}
                  onChange={(e) => setSettings((prev) => ({ ...prev, halfDirection: e.target.value as "smaller_better" | "larger_better" }))}
                >
                  <option value="smaller_better">Lower is better (0% = WTF+)</option>
                  <option value="larger_better">Higher is better</option>
                </select>
              </div>
              <div className="grid-3">
                {TIERS.map((t) => (
                  <div className="field-group" key={t}>
                    <label>{t} color</label>
                    <input
                      type="text"
                      value={settings.tierColors[t] || (DEFAULT_TIER_COLORS as Record<string, string>)[t]}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          tierColors: { ...prev.tierColors, [t]: e.target.value }
                        }))
                      }
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
        </main>
      </div>

      {hoveredTierCard && (() => {
        const w = hoveredTierCard.weapon;
        return (
          <div
            className="tierlist-hover-card"
            style={{ left: hoveredTierCard.left, top: hoveredTierCard.top }}
            aria-hidden="true"
          >
            <div className="armory-card-top">
              <div className={`armory-thumb ${rarityFrameClass(w)}`}>
                {resolveCleanWeaponImageSrc(w.imageUrl) ? (
                  <img src={resolveCleanWeaponImageSrc(w.imageUrl)} alt={w.name} />
                ) : (
                  <span className="weapon-thumb-placeholder">{getInitials(w.name)}</span>
                )}
              </div>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                  <div className="weapon-title-inline">
                    <div className={`weapon-name ${rarityNameClass(w)}`}>{w.name}</div>
                    {renderBalanceBadges(w)}
                  </div>
                  {hoveredTierCard.rank > 0 && <span className="armory-rank-tag">#{hoveredTierCard.rank}</span>}
                </div>
                {w.obtainable && (
                  <div className="muted" style={{ fontSize: "0.73rem", marginBottom: 4 }}>
                    Obtainable: {w.obtainable}
                  </div>
                )}
                <div className="tag-row">
                  {w.limited && <span className="tag limited">Limited</span>}
                  {w.fireMode && <span className="tag">{w.fireMode}</span>}
                                {renderClassTags(w)}
                  {w.event && <span className="tag">{w.event}</span>}
                  {w.baseEval.ttkSim && (
                    <span className="ttk-pill">
                      <span className="ttk-icon"><HeadshotIcon size={18} /></span>
                      <span className="ttk-pill-time">{w.baseEval.ttkSim.ttkAvg}s</span>
                      <span className={`stat-tier-text ${getTierInkClass(w.baseEval.ttkSim.ttkTier)}`}>
                        {w.baseEval.ttkSim.ttkTier}
                      </span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="verdict-plate">
              <TierBadge tier={w.displayTier} tierColors={settings.tierColors} />
              <div className="verdict-main">
                <div className="verdict-top">
                  <div className="tier-line">
                    <span className="perf-text">Perfection {w.displayPerfection}%</span>
                    {w.manualTier && <span className="tag">system: {w.systemTier}</span>}
                  </div>
                  <span className="card-score-num">
                    {w.finalScore}<span className="card-score-max">/100</span>
                  </span>
                </div>
                <div className="perf-bar-track">
                  <div className="perf-bar-fill" style={{ transform: `scaleX(${w.displayPerfection / 100})` }} />
                </div>
              </div>
            </div>

            <div className="mini-stats-grid">
              {["dps", "body", "hs", "rps", "ammo", "spread"].map((k) => {
                const item = w.baseEval.statResults[k];
                const fillPct = item && item.score !== null ? Math.max(0.06, item.score / 100) : 0;
                return (
                  <div className="mini-stat" key={k}>
                    <span className="mini-stat-label">
                      <span className="stat-glyph">{renderStatGlyph(k)}</span>
                      {(STAT_LABELS as Record<string, string>)[k]}
                    </span>
                    <div className="mini-stat-val-row">
                      <span className="mini-stat-val">{formatStatVal(k, item?.value)}</span>
                      {item && item.tier ? (
                        <span className={`stat-tier-text ${getTierInkClass(item.tier)}`}>{item.tier}</span>
                      ) : (
                        <span className="muted">-</span>
                      )}
                    </div>
                    <div className="mini-stat-meter">
                      <div
                        className="mini-stat-meter-fill"
                        style={{ transform: `scaleX(${fillPct})`, background: getTierFill(item?.tier) }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {renderMiniSparkline(w.spreadMetrics)}
            {renderVampireBar(w.vampireHeal)}
          </div>
        );
      })()}

      {compareAnalyzed.length > 0 && tab !== "compare" && (
        <div className="compare-dock" role="region" aria-label="Weapon comparison tray">
          <div className="compare-dock-items">
            {compareAnalyzed.map((w) => (
              <span className="compare-dock-chip" key={w.id}>
                <span>{w.name}</span>
                <button
                  type="button"
                  className="compare-dock-remove"
                  aria-label={`Remove ${w.name} from comparison`}
                  onClick={() => toggleCompareWeapon(w.id, w.name)}
                >
                  x
                </button>
              </span>
            ))}
          </div>
          <div className="compare-dock-actions">
            <button type="button" className="ghost" onClick={() => setCompareIds(["", "", ""])}>
              Clear
            </button>
            <button type="button" className="primary" onClick={() => setTab("compare")}>
              Compare ({compareAnalyzed.length})
            </button>
          </div>
        </div>
      )}

      {toasts.length > 0 && (
        <div className="toast-stack" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast-pill toast-${t.tone}`}>
              {t.text}
            </div>
          ))}
        </div>
      )}

      <nav className="mobile-bottom-nav" aria-label="Mobile primary navigation">
        {(
          [
            ["dashboard", "Weapon", filteredAnalyzed.length],
            ["stat-rank", "Ranking", null],
            ["detail", "Inspect", null],
            ["compare", "Compare", compareAnalyzed.length > 0 ? compareAnalyzed.length : null],
            ["tierlist", "Tier List", null],
            ...(isAdmin ? ([["settings", "Calibrate", null]] as [TabType, string, number | null][]) : [])
          ] as [TabType, string, number | null][]
        ).map(([key, label, count]) => (
          <button
            key={key}
            type="button"
            className={`mobile-nav-item ${tab === key ? "active" : ""}`}
            onClick={() => {
              setTab(key);
              setMobileDrawerOpen(false);
            }}
          >
            <span className="mobile-nav-icon-wrap">
              {renderNavIcon(key)}
              {count !== null && count > 0 && <span className="mobile-nav-badge">{count}</span>}
            </span>
            <span className="mobile-nav-label">{label}</span>
          </button>
        ))}
      </nav>

      <InputModal
        open={modalOpen && isAdmin}
        editingWeapon={editingWeapon}
        defaultLoadout={settingsLoadout}
        defaultSubloadout={settingsSubloadout}
        activeTemplatePage={activePage}
        onClose={() => setModalOpen(false)}
        onSaveSingle={handleSaveSingle}
        onSaveBatch={handleSaveBatch}
        onOpenNerfBuff={isAdmin ? openNerfBuff : undefined}
      />

      <NerfBuffModal
        open={!!balanceWeapon && isAdmin}
        weapon={balanceWeapon}
        onClose={() => setBalanceWeapon(null)}
        onApplyBalance={handleApplyBalance}
      />

      <TemplateModal
        open={templateModalOpen && isAdmin}
        editingPage={editingTemplatePage}
        onClose={() => {
          setTemplateModalOpen(false);
          setEditingTemplatePage(null);
        }}
        onSave={handleSaveTemplatePage}
      />

      <AdminCodeModal
        open={adminModalOpen}
        onClose={() => setAdminModalOpen(false)}
        onSuccess={() => {
          setIsAdmin(true);
          setAdminModalOpen(false);
          showToast("Admin mode unlocked (default session active).", "ok");
        }}
      />
    </div>
    </>
  );
}
