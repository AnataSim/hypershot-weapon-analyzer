"use client";

import { useState, useEffect, useRef } from "react";
import { resolveCleanWeaponImageSrc } from "@/lib/safeUrl";
import {
  SUB_LOADOUTS,
  MISC_ARCHETYPES,
  miscArchetypeLabel,
  RARITIES,
  TIERS,
  STAT_LABELS,
  computeSpreadMetrics,
  parseWeaponTextBlock,
  previewStudConfig,
  isRustReady,
  initRustEngine
} from "@/lib/engine";
import { SpreadChart } from "./SpreadChart";
import type { TemplatePage } from "./TemplateModal";

export interface BalanceChangeEntry {
  id: string;
  type: "buff" | "nerf";
  date: string;
  note?: string;
  prevStats: Record<string, number | null>;
  newStats: Record<string, number | null>;
  prevSpread: number[] | number | null;
  newSpread: number[] | number | null;
  prevFalloff?: WeaponData["falloff"];
  newFalloff?: WeaponData["falloff"];
}

export interface WeaponData {
  id: string;
  name: string;
  imageUrl?: string;
  loadout: "Primary" | "Secondary";
  subloadout: string;
  fireMode?: "Auto" | "Semi" | "Burst";
  miscSubtype?: string;
  rarity?: string;
  obtainable?: string;
  event?: string;
  pageId?: string;
  limited: boolean;
  stats: Record<string, number | null>;
  spread: number[] | number | null;
  p2wTier?: string;
  similarity?: string;
  reason?: string;
  reviewerTier?: string;
  reviewerPerfection?: number | null;
  manualTier?: string;
  falloff?: {
    enabled?: boolean;
    startStuds?: number;
    endStuds?: number;
    minDamagePct?: number;
    note?: string;
    afterStats?: Record<string, number>;
  } | null;
  buffCount?: number;
  nerfCount?: number;
  lastBalanceType?: "buff" | "nerf" | null;
  balanceHistory?: BalanceChangeEntry[];
}

interface ParsedItem {
  name: string;
  loadout: "Primary" | "Secondary";
  subloadout: string;
  limited: boolean;
  event: string;
  obtainable?: string;
  miscSubtype?: string;
  rarity?: string;
  stats: Record<string, number | null>;
  spread: number | null;
  reviewerTier: string;
  reviewerPerfection: number | null;
  p2wTier: string;
  similarity: string;
  reason: string;
  falloff: { note?: string; afterStats?: Record<string, number> } | null;
  uncertainFields: string[];
}

interface InputModalProps {
  open: boolean;
  editingWeapon: WeaponData | null;
  defaultLoadout: "Primary" | "Secondary";
  defaultSubloadout: string;
  activeTemplatePage?: TemplatePage | null;
  onClose: () => void;
  onSaveSingle: (weapon: WeaponData) => void;
  onSaveBatch: (weapons: WeaponData[]) => void;
  onOpenNerfBuff?: (weapon: WeaponData) => void;
}

export function InputModal({
  open,
  editingWeapon,
  defaultLoadout,
  defaultSubloadout,
  activeTemplatePage = null,
  onClose,
  onSaveSingle,
  onSaveBatch,
  onOpenNerfBuff
}: InputModalProps) {
  const [mode, setMode] = useState<"manual" | "paste">("manual");
  const [errorMsg, setErrorMsg] = useState("");

  // Form state
  const [name, setName] = useState("");
  const [obtainable, setObtainable] = useState("");
  const [eventName, setEventName] = useState("");
  const [loadout, setLoadout] = useState<"Primary" | "Secondary">(defaultLoadout);
  const [subloadout, setSubloadout] = useState(defaultSubloadout);
  const [fireMode, setFireMode] = useState<"" | "Auto" | "Semi" | "Burst">("");
  const [miscSubtype, setMiscSubtype] = useState("");
  const [rarity, setRarity] = useState("");
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [limited, setLimited] = useState(false);
  const [dps, setDps] = useState("");
  const [body, setBody] = useState("");
  const [hs, setHs] = useState("");
  const [rps, setRps] = useState("");
  const [ammo, setAmmo] = useState("");
  const [infiniteAmmo, setInfiniteAmmo] = useState(false);
  const [isSummarySpread, setIsSummarySpread] = useState(false);

  // Image OCR & hsvalues photo state
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState("");
  const [isDraggingImg, setIsDraggingImg] = useState(false);
  const [analyzingImage, setAnalyzingImage] = useState(false);
  const [ocrStatus, setOcrStatus] = useState("");
  const [weaponImageUrl, setWeaponImageUrl] = useState("");
  const [fetchingPhoto, setFetchingPhoto] = useState(false);
  const [convertingManualPhoto, setConvertingManualPhoto] = useState(false);
  const [photoStatus, setPhotoStatus] = useState("");
  const [photoNotFound, setPhotoNotFound] = useState(false);
  const manualPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const [singleSpread, setSingleSpread] = useState("");
  const [spreadBars, setSpreadBars] = useState<string[]>(Array(10).fill("0"));
  const [manualTier, setManualTier] = useState("");
  const [p2wTier, setP2wTier] = useState("");
  const [similarity, setSimilarity] = useState("");
  const [reason, setReason] = useState("");
  const [falloffNote, setFalloffNote] = useState("");
  const [falloffDps, setFalloffDps] = useState("");
  const [falloffBody, setFalloffBody] = useState("");
  const [studEnabled, setStudEnabled] = useState(false);
  const [studStart, setStudStart] = useState("50");
  const [studEnd, setStudEnd] = useState("120");
  const [studMinPct, setStudMinPct] = useState("60");
  const [studQuickText, setStudQuickText] = useState("");

  // Paste state
  const [pasteText, setPasteText] = useState("");
  const [parsedItems, setParsedItems] = useState<ParsedItem[]>([]);

  useEffect(() => {
    if (!open) return;
    setMode("manual");
    setErrorMsg("");
    setOcrStatus("");
    setPhotoStatus("");
    setPhotoNotFound(false);
    setParsedItems([]);

    if (editingWeapon) {
      setName(editingWeapon.name || "");
      setObtainable(editingWeapon.obtainable || "");
      setWeaponImageUrl(editingWeapon.imageUrl || "");
      setEventName(editingWeapon.event || "");
      const targetLo = editingWeapon.loadout;
      const validSubs = (SUB_LOADOUTS as Record<string, string[]>)[targetLo] || [];
      setLoadout(targetLo);
      setSubloadout(validSubs.includes(editingWeapon.subloadout) ? editingWeapon.subloadout : (validSubs[0] || "Rifle"));
      setFireMode(editingWeapon.fireMode || "Auto");
      setMiscSubtype(editingWeapon.miscSubtype || "");
      setRarity(editingWeapon.rarity || "");
      setIsUnlocked(true);
      setLimited(!!editingWeapon.limited);
      setDps(editingWeapon.stats?.dps != null ? String(editingWeapon.stats.dps) : "");
      setBody(editingWeapon.stats?.body != null ? String(editingWeapon.stats.body) : "");
      setHs(editingWeapon.stats?.hs != null ? String(editingWeapon.stats.hs) : "");
      setRps(editingWeapon.stats?.rps != null ? String(editingWeapon.stats.rps) : "");
      if (editingWeapon.stats?.ammo === -1) {
        setInfiniteAmmo(true);
        setAmmo("INF");
      } else {
        setInfiniteAmmo(false);
        setAmmo(editingWeapon.stats?.ammo != null ? String(editingWeapon.stats.ammo) : "");
      }

      if (typeof editingWeapon.spread === "number") {
        setIsSummarySpread(true);
        setSingleSpread(String(editingWeapon.spread));
        setSpreadBars(Array(10).fill(String(editingWeapon.spread)));
      } else if (Array.isArray(editingWeapon.spread)) {
        setIsSummarySpread(false);
        setSingleSpread("");
        setSpreadBars(editingWeapon.spread.map((v) => String(v)));
      } else {
        setIsSummarySpread(false);
        setSingleSpread("");
        setSpreadBars(Array(10).fill("0"));
      }

      setManualTier(editingWeapon.manualTier || "");
      setP2wTier(editingWeapon.p2wTier || "");
      setSimilarity(editingWeapon.similarity || "");
      setReason(editingWeapon.reason || "");
      setFalloffNote(editingWeapon.falloff?.note || "");
      setFalloffDps(editingWeapon.falloff?.afterStats?.dps != null ? String(editingWeapon.falloff.afterStats.dps) : "");
      setFalloffBody(editingWeapon.falloff?.afterStats?.body != null ? String(editingWeapon.falloff.afterStats.body) : "");
      const hasSavedStud = Boolean(
        editingWeapon.falloff &&
          editingWeapon.falloff.enabled !== false &&
          (editingWeapon.falloff.enabled ||
            editingWeapon.falloff.startStuds != null ||
            editingWeapon.falloff.endStuds != null ||
            editingWeapon.falloff.minDamagePct != null ||
            editingWeapon.falloff.afterStats)
      );
      setStudEnabled(hasSavedStud);
      setStudStart(editingWeapon.falloff?.startStuds != null ? String(editingWeapon.falloff.startStuds) : "50");
      setStudEnd(editingWeapon.falloff?.endStuds != null ? String(editingWeapon.falloff.endStuds) : "120");
      setStudMinPct(editingWeapon.falloff?.minDamagePct != null ? String(editingWeapon.falloff.minDamagePct) : "60");
      setStudQuickText("");
    } else {
      setName("");
      setObtainable("");
      setWeaponImageUrl("");
      setEventName(activeTemplatePage ? activeTemplatePage.name : "");
      const validSubs = (SUB_LOADOUTS as Record<string, string[]>)[defaultLoadout] || [];
      setLoadout(defaultLoadout);
      setSubloadout(validSubs.includes(defaultSubloadout) ? defaultSubloadout : (validSubs[0] || "Rifle"));
      setFireMode("");
      setMiscSubtype("");
      setRarity("");
      setIsUnlocked(false);
      setLimited(false);
      setDps("");
      setBody("");
      setHs("");
      setRps("");
      setAmmo("");
      setInfiniteAmmo(false);
      setImageFile(null);
      setIsSummarySpread(false);
      setSingleSpread("");
      setSpreadBars(Array(10).fill("0"));
      setManualTier("");
      setP2wTier("");
      setSimilarity("");
      setReason("");
      setFalloffNote("");
      setFalloffDps("");
      setFalloffBody("");
      setStudEnabled(false);
      setStudStart("50");
      setStudEnd("120");
      setStudMinPct("60");
      setStudQuickText("");
    }
  }, [open, editingWeapon, defaultLoadout, defaultSubloadout, activeTemplatePage]);

  const photoReqSeq = useRef(0);

  const fetchWeaponPhoto = async (targetName: string, explicitReload = false) => {
    const clean = targetName.trim();
    const reqId = ++photoReqSeq.current;
    if (clean.length < 3) {
      if (!weaponImageUrl.startsWith("data:image/")) {
        setWeaponImageUrl("");
      }
      setPhotoNotFound(false);
      setFetchingPhoto(false);
      return;
    }
    setFetchingPhoto(true);
    if (explicitReload) {
      setPhotoStatus("");
      setPhotoNotFound(false);
    }
    try {
      const refreshParam = explicitReload ? "&refresh=1" : "";
      const res = await fetch(`/api/weapon-image?name=${encodeURIComponent(clean)}${refreshParam}`);
      if (!res.ok || reqId !== photoReqSeq.current) return;
      const data = await res.json();
      if (reqId !== photoReqSeq.current) return;
      if (data?.imageUrl) {
        setWeaponImageUrl(data.imageUrl);
        setPhotoNotFound(false);
        setPhotoStatus("Fetched from hsvalues.com — background removed & HD sharpened.");
      } else {
        setPhotoNotFound(true);
        if (!weaponImageUrl.startsWith("data:image/")) {
          setWeaponImageUrl("");
        }
        if (explicitReload) {
          setPhotoStatus("Not listed on hsvalues.com yet — use + Add Manual to convert an in-game screenshot.");
        }
      }
    } catch {
      // ignore offline errors
    } finally {
      if (reqId === photoReqSeq.current) {
        setFetchingPhoto(false);
      }
    }
  };

  const handleManualWeaponPhotoUpload = async (file: File | null) => {
    if (!file) return;
    setErrorMsg("");
    setPhotoStatus("");
    setConvertingManualPhoto(true);
    try {
      const fd = new FormData();
      fd.append("image", file);
      const res = await fetch("/api/weapon-cutout", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "X-HS-Requested-With": "Hypershot-WebCrypto"
        },
        body: fd
      });
      const rawText = await res.text();
      let data: { dataUrl?: string; error?: string };
      try {
        data = JSON.parse(rawText);
      } catch {
        setErrorMsg(`Image converter returned non-JSON response (HTTP ${res.status}).`);
        return;
      }
      if (!res.ok || !data.dataUrl) {
        setErrorMsg(data.error || "Failed to convert manual weapon image.");
        return;
      }
      photoReqSeq.current += 1;
      setWeaponImageUrl(data.dataUrl);
      setPhotoNotFound(false);
      setPhotoStatus("In-game HUD/numbers & background removed — upscaled to 384x384 HD cutout.");
    } catch (err: unknown) {
      setErrorMsg("Failed to convert weapon image: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setConvertingManualPhoto(false);
      if (manualPhotoInputRef.current) {
        manualPhotoInputRef.current.value = "";
      }
    }
  };

  useEffect(() => {
    if (!open || mode !== "manual") return;
    if (weaponImageUrl.startsWith("data:image/")) return;
    const clean = name.trim();
    if (clean.length < 3) {
      setWeaponImageUrl("");
      setPhotoNotFound(false);
      return;
    }
    const timer = setTimeout(() => {
      fetchWeaponPhoto(clean, false);
    }, 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, open, mode]);

  useEffect(() => {
    if (!imageFile) {
      setImagePreviewUrl("");
      return;
    }
    const url = URL.createObjectURL(imageFile);
    setImagePreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  useEffect(() => {
    if (!open || mode !== "manual" || !isUnlocked) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            const ext = item.type.split("/")[1] || "png";
            const file = new File([blob], `clipboard-screenshot.${ext}`, { type: item.type });
            setImageFile(file);
            setOcrStatus("Clipboard screenshot ready. Click Analyze.");
            setErrorMsg("");
          }
          break;
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [open, mode, isUnlocked]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const subOptions = (SUB_LOADOUTS as Record<string, string[]>)[loadout] || [];

  const handleLoadoutChange = (val: "Primary" | "Secondary") => {
    setLoadout(val);
    const nextSubs = (SUB_LOADOUTS as Record<string, string[]>)[val] || [];
    if (!nextSubs.includes(subloadout)) {
      setSubloadout(nextSubs[0]);
    }
    setMiscSubtype("");
  };

  const miscOptions = subloadout === "Misc" ? MISC_ARCHETYPES[loadout] || [] : [];
  const activeArchetype = miscOptions.find((a) => a.id === miscSubtype) || null;
  const needsArchetype = subloadout === "Misc" && !activeArchetype;
  // Stud falloff applies to shotguns and to shotgun-like Misc archetypes.
  const studAllowed = subloadout === "Shotgun" || Boolean(activeArchetype?.allowsStud);

  const pickArchetype = (id: string) => {
    setMiscSubtype(id);
    const meta = miscOptions.find((a) => a.id === id);
    if (meta) setFireMode(meta.defaultFireMode);
    if (!meta?.allowsStud) setStudEnabled(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");

    if (!name.trim()) {
      setErrorMsg("Weapon name is required.");
      return;
    }

    const toNum = (s: string) => (s.trim() === "" ? null : Number(s.trim().replace(",", ".")));
    const isInfAmmo = infiniteAmmo || /^(?:inf(?:inite)?|\u221e|-1)$/i.test(ammo.trim());
    const stats: Record<string, number | null> = {
      dps: toNum(dps),
      body: toNum(body),
      hs: toNum(hs),
      rps: toNum(rps),
      ammo: isInfAmmo ? -1 : toNum(ammo)
    };

    for (const [k, v] of Object.entries(stats)) {
      if (k === "ammo" && v === -1) continue;
      if (v !== null && (Number.isNaN(v) || v < 0)) {
        setErrorMsg(`${(STAT_LABELS as Record<string, string>)[k]} value cannot be negative.`);
        return;
      }
    }

    let spread: number[] | number | null = null;
    if (isSummarySpread) {
      const sv = toNum(singleSpread);
      if (sv !== null) {
        if (Number.isNaN(sv) || sv < 0 || sv > 8) {
          setErrorMsg("Spread value must be between 0 and 8.");
          return;
        }
        spread = sv;
      }
    } else {
      const bars = spreadBars.map((s) => Number((s || "0").trim().replace(",", ".")));
      if (bars.some((v) => Number.isNaN(v) || v < 0 || v > 8)) {
        setErrorMsg("All 10 spread bars must be between 0 and 8.");
        return;
      }
      spread = bars;
    }

    if (needsArchetype) {
      setErrorMsg("Pick a Misc sub-category first.");
      return;
    }

    let falloff: WeaponData["falloff"] = null;
    if (studAllowed) {
      if (studEnabled) {
        const sStart = toNum(studStart) ?? 50;
        const sEnd = toNum(studEnd) ?? 120;
        const sPct = toNum(studMinPct) ?? 60;
        if (sStart < 0 || sEnd <= sStart) {
          setErrorMsg("Max Falloff Studs must be greater than Full Damage Start Studs.");
          return;
        }
        if (sPct <= 0 || sPct > 100) {
          setErrorMsg("Retained damage percentage must be between 1% and 100%.");
          return;
        }
        const mult = sPct / 100;
        const afterStats: Record<string, number> = {};
        if (stats.dps !== null) afterStats.dps = Number((stats.dps * mult).toFixed(2));
        if (stats.body !== null) afterStats.body = Number((stats.body * mult).toFixed(2));
        if (stats.hs !== null) afterStats.hs = Number((stats.hs * mult).toFixed(2));
        falloff = {
          enabled: true,
          startStuds: sStart,
          endStuds: sEnd,
          minDamagePct: sPct,
          note: `Full damage up to ${sStart} studs, drops to ${sPct}% by ${sEnd} studs`,
          afterStats
        };
      } else {
        falloff = null;
      }
    } else {
      const fDps = toNum(falloffDps);
      const fBody = toNum(falloffBody);
      if (falloffNote.trim() || fDps !== null || fBody !== null) {
        const afterStats: Record<string, number> = {};
        if (fDps !== null) afterStats.dps = fDps;
        if (fBody !== null) afterStats.body = fBody;
        falloff = {
          enabled: true,
          note: falloffNote.trim() || "Has falloff",
          afterStats
        };
      }
    }

    const payload: WeaponData = {
      id: editingWeapon?.id || `w-${Date.now()}`,
      name: name.trim(),
      imageUrl: weaponImageUrl || undefined,
      loadout,
      subloadout,
      fireMode: (fireMode || "Auto") as "Auto" | "Semi" | "Burst",
      miscSubtype: subloadout === "Misc" ? miscSubtype || undefined : undefined,
      rarity: rarity || undefined,
      obtainable: obtainable.trim() || undefined,
      event: activeTemplatePage ? (eventName.trim() || activeTemplatePage.name) : eventName.trim(),
      pageId: activeTemplatePage ? activeTemplatePage.id : editingWeapon?.pageId,
      limited,
      stats,
      spread,
      manualTier,
      p2wTier: p2wTier.trim(),
      similarity: similarity.trim(),
      reason: reason.trim(),
      reviewerTier: editingWeapon?.reviewerTier || "",
      reviewerPerfection: editingWeapon?.reviewerPerfection ?? null,
      falloff,
      buffCount: editingWeapon?.buffCount || 0,
      nerfCount: editingWeapon?.nerfCount || 0,
      lastBalanceType: editingWeapon?.lastBalanceType ?? null,
      balanceHistory: editingWeapon?.balanceHistory || []
    };

    onSaveSingle(payload);
  };

  const liveSpreadMetrics = computeSpreadMetrics(spreadBars.map((s) => Number((s || "0").trim().replace(",", "."))));

  const parseNumField = (s: string) => (s.trim() === "" ? null : Number(s.trim().replace(",", ".")));
  const liveStudPreview =
    studAllowed && studEnabled
      ? previewStudConfig({
          stats: {
            dps: parseNumField(dps),
            body: parseNumField(body),
            hs: parseNumField(hs),
            rps: parseNumField(rps),
            ammo: infiniteAmmo || /^(?:inf(?:inite)?|\u221e|-1)$/i.test(ammo.trim()) ? -1 : parseNumField(ammo)
          },
          fireMode: fireMode || "Auto",
          startStuds: Number(studStart) || 50,
          endStuds: Math.max((Number(studStart) || 50) + 1, Number(studEnd) || 120),
          minDamagePct: Math.min(100, Math.max(1, Number(studMinPct) || 60))
        })
      : null;

  const applyStudQuickParse = (raw: string) => {
    setStudQuickText(raw);
    const m = raw.match(/up\s*to\s*(\d+(?:\.\d+)?)\s*studs.*?(\d+(?:\.\d+)?)\s*%.*?(?:by|at)\s*(\d+(?:\.\d+)?)\s*studs/i);
    if (m) {
      setStudStart(m[1]);
      setStudMinPct(m[2]);
      setStudEnd(m[3]);
      return;
    }
    const nums = raw.match(/\d+(?:\.\d+)?/g);
    if (nums && nums.length >= 3) {
      setStudStart(nums[0]);
      setStudMinPct(nums[1]);
      setStudEnd(nums[2]);
    }
  };

  const handleParseText = async () => {
    setErrorMsg("");
    if (!isRustReady()) {
      try {
        await initRustEngine();
      } catch {
        setErrorMsg("Rust Wasm engine is still loading. Please reload and try again.");
        return;
      }
    }
    const res = parseWeaponTextBlock(pasteText) as ParsedItem[];
    setParsedItems(res);
    if (res.length === 0) {
      setErrorMsg("No weapon entries detected. Make sure the weapon title and Stats line match the example format.");
    }
  };

  const handleSaveParsed = () => {
    setErrorMsg("");
    for (let i = 0; i < parsedItems.length; i++) {
      const it = parsedItems[i];
      if (!it.name || !it.name.trim()) {
        setErrorMsg(`Row ${i + 1}: weapon name cannot be empty.`);
        return;
      }
      for (const [k, v] of Object.entries(it.stats || {})) {
        if (k === "ammo" && Number(v) === -1) continue;
        if (v !== null && v !== undefined && (Number.isNaN(Number(v)) || Number(v) < 0)) {
          setErrorMsg(`${it.name}: ${(STAT_LABELS as Record<string, string>)[k] || k} is invalid or negative.`);
          return;
        }
      }
      if (it.spread !== null && it.spread !== undefined && (Number.isNaN(Number(it.spread)) || Number(it.spread) < 0 || Number(it.spread) > 8)) {
        setErrorMsg(`${it.name}: spread value must be between 0 and 8.`);
        return;
      }
    }

    const now = Date.now();
    const mapped: WeaponData[] = parsedItems.map((item, idx) => ({
      id: `w-${now}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      name: item.name.trim(),
      loadout: item.loadout,
      subloadout: item.subloadout,
      fireMode: "Auto",
      miscSubtype: item.subloadout === "Misc" && item.miscSubtype ? item.miscSubtype : undefined,
      rarity: item.rarity || undefined,
      obtainable: item.obtainable?.trim() || undefined,
      event: activeTemplatePage ? (item.event || activeTemplatePage.name) : (item.event || ""),
      pageId: activeTemplatePage ? activeTemplatePage.id : undefined,
      limited: !!item.limited,
      stats: item.stats,
      spread: item.spread,
      p2wTier: item.p2wTier || "",
      similarity: item.similarity || "",
      reason: item.reason || "",
      reviewerTier: item.reviewerTier || "",
      reviewerPerfection: item.reviewerPerfection ?? null,
      manualTier: "",
      falloff: item.falloff || null
    }));
    onSaveBatch(mapped);
  };

  const handleAnalyzeImage = async () => {
    if (!imageFile) {
      setErrorMsg("Select, drop, or paste (Ctrl+V) a weapon stat screenshot first.");
      return;
    }
    setErrorMsg("");
    setOcrStatus("");
    setAnalyzingImage(true);
    try {
      const fd = new FormData();
      fd.append("image", imageFile);
      const res = await fetch("/api/analyze-image", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "X-HS-Requested-With": "Hypershot-WebCrypto"
        },
        body: fd
      });
      const rawText = await res.text();
      let data: Record<string, any>;
      try {
        data = JSON.parse(rawText);
      } catch {
        setErrorMsg(`OCR endpoint returned non-JSON response (HTTP ${res.status}).`);
        return;
      }
      if (!res.ok || data.error) {
        setErrorMsg(data.error || "Failed to read screenshot.");
        return;
      }
      const isTooltipOnly =
        data.startStuds != null &&
        data.endStuds != null &&
        data.dps == null &&
        data.body == null;

      if (isTooltipOnly) {
        setStudEnabled(true);
        setStudStart(String(data.startStuds));
        setStudEnd(String(data.endStuds));
        if (data.minDamagePct != null) setStudMinPct(String(data.minDamagePct));
        setOcrStatus(
          `Damage Falloff tooltip detected: Full <=${data.startStuds} studs -> ${data.minDamagePct ?? 60}% by ${data.endStuds} studs.`
        );
        return;
      }

      if (data.name) setName(data.name);
      if (data.dps != null) setDps(String(data.dps));
      if (data.body != null) setBody(String(data.body));
      if (data.hs != null) setHs(String(data.hs));
      if (data.rps != null) setRps(String(data.rps));
      if (data.infiniteAmmo === true || data.ammo === "INF" || data.ammo === -1) {
        setInfiniteAmmo(true);
        setAmmo("INF");
      } else if (data.ammo != null) {
        setInfiniteAmmo(false);
        setAmmo(String(data.ammo));
      }
      if (data.fireMode === "Auto" || data.fireMode === "Semi" || data.fireMode === "Burst") {
        setFireMode(data.fireMode);
      }
      if (Array.isArray(data.spread) && data.spread.length === 10) {
        setIsSummarySpread(false);
        setSpreadBars(data.spread.map((v: number) => String(v)));
      }
      if (data.falloffDps != null) setFalloffDps(String(data.falloffDps));
      if (data.falloffBody != null) setFalloffBody(String(data.falloffBody));
      if (data.startStuds != null) setStudStart(String(data.startStuds));
      if (data.endStuds != null) setStudEnd(String(data.endStuds));
      if (data.minDamagePct != null) {
        setStudMinPct(String(data.minDamagePct));
        if (studAllowed) setStudEnabled(true);
      }
      setOcrStatus(
        data.minDamagePct != null
          ? `Stats + ${data.minDamagePct}% damage falloff extracted for ${data.name || "weapon"}.`
          : `Stats for ${data.name || "weapon"} extracted automatically.`
      );
    } catch (err: unknown) {
      setErrorMsg("Failed to reach OCR server: " + (err instanceof Error ? err.message : String(err)));
    } finally {
      setAnalyzingImage(false);
    }
  };

  const applySpreadPreset = (preset: "zero" | "eight" | "copy1" | "ramp6") => {
    setIsSummarySpread(false);
    if (preset === "zero") {
      setSpreadBars(Array(10).fill("0"));
      return;
    }
    if (preset === "eight") {
      setSpreadBars(Array(10).fill("8"));
      return;
    }
    const b1 = Number((spreadBars[0] || "0").trim().replace(",", ".")) || 0;
    if (preset === "copy1") {
      setSpreadBars(Array(10).fill(String(b1)));
      return;
    }
    const b6 = Number((spreadBars[5] || spreadBars[9] || "1.5").trim().replace(",", ".")) || 1.5;
    const next = Array.from({ length: 10 }, (_, idx) => {
      if (idx >= 5) return String(Number(b6.toFixed(2)));
      const val = b1 + ((b6 - b1) * idx) / 5;
      return String(Number(val.toFixed(2)));
    });
    setSpreadBars(next);
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-box">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h2 style={{ fontSize: "1.08rem" }}>{editingWeapon ? "Edit weapon" : "Add weapon"}</h2>
          <button type="button" onClick={onClose}>Close</button>
        </div>

        <div className="sub-tabs">
          <button
            type="button"
            className={`nav-tab ${mode === "manual" ? "active" : ""}`}
            onClick={() => setMode("manual")}
          >
            Manual form
          </button>
          <button
            type="button"
            className={`nav-tab ${mode === "paste" ? "active" : ""}`}
            onClick={() => setMode("paste")}
          >
            Paste text
          </button>
        </div>

        {mode === "manual" ? (
          <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {errorMsg && <div className="alert-box alert-err">{errorMsg}</div>}

            <div className={`card-recess ${isUnlocked ? "card-gate-open" : "card-gate-locked"}`}>
              <div className="grid-2" style={{ marginBottom: 12 }}>
                <div className="field-group">
                  <label>Loadout</label>
                  <select value={loadout} onChange={(e) => handleLoadoutChange(e.target.value as "Primary" | "Secondary")}>
                    <option value="Primary">Primary</option>
                    <option value="Secondary">Secondary</option>
                  </select>
                </div>
                <div className="field-group">
                  <label>Sub-Loadout</label>
                  <select
                    value={subloadout}
                    onChange={(e) => {
                      setSubloadout(e.target.value);
                      setMiscSubtype("");
                    }}
                  >
                    {subOptions.map((s) => (
                      <option key={s} value={s}>{s}</option>
                    ))}
                  </select>
                </div>
              </div>

              {subloadout === "Misc" && (
                <div className="field-group" style={{ marginBottom: 12 }}>
                  <label>{loadout} Misc sub-category</label>
                  <div className="archetype-cards" role="radiogroup" aria-label="Misc sub-category">
                    {miscOptions.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        role="radio"
                        aria-checked={miscSubtype === a.id}
                        className={`archetype-card ${miscSubtype === a.id ? "active" : ""}`}
                        onClick={() => pickArchetype(a.id)}
                      >
                        <strong>{a.label}</strong>
                        <span>{a.summary}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="field-group">
                <label>Fire Mode</label>
                <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 8, alignItems: "stretch" }}>
                  <div className="mode-cards" role="group" aria-label="Select Fire Mode">
                    {(
                      [
                        ["Auto", "Hold trigger, steady rhythm"],
                        ["Semi", "Tap trigger per shot"],
                        ["Burst", "3 rapid shots then cooldown"]
                      ] as const
                    ).map(([m, desc]) => (
                      <button
                        key={m}
                        type="button"
                        className={`mode-card ${fireMode === m ? "active" : ""}`}
                        onClick={() => setFireMode(m)}
                      >
                        <strong>{m}</strong>
                        <span>{desc}</span>
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className={isUnlocked ? "success-flash" : "primary"}
                    disabled={!fireMode || needsArchetype}
                    title={isUnlocked ? "Inputs unlocked" : "Confirm to unlock all weapon fields"}
                    aria-label="Confirm loadout and fire mode"
                    onClick={() => setIsUnlocked(true)}
                    style={{ minWidth: 52, padding: "0 12px" }}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  </button>
                </div>
              </div>

              {studAllowed && (
                <label className={`stud-toggle-box ${studEnabled ? "is-enabled" : ""}`}>
                  <input
                    type="checkbox"
                    checked={studEnabled}
                    onChange={(e) => setStudEnabled(e.target.checked)}
                  />
                  <div className="stud-toggle-copy">
                    <strong>Stud &amp; Damage Falloff ({studEnabled ? "Enabled" : "Disabled"})</strong>
                    <span>
                      {studEnabled
                        ? "Smart Config enabled: analyzes stud distance, damage drop-off, kill range breakpoint, and head-to-head range comparison."
                        : "Disabled: standard weapon input without stud falloff."}
                    </span>
                  </div>
                </label>
              )}

              {!isUnlocked && (
                <div className="hint-accent">
                  {needsArchetype
                    ? "Pick a Misc sub-category, check the Fire Mode, then click the check button to unlock all fields."
                    : "Select Loadout, Sub-Loadout, and Fire Mode, then click the check button to unlock all fields."}
                </div>
              )}
            </div>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 12,
                opacity: isUnlocked ? 1 : 0.38,
                pointerEvents: isUnlocked ? "auto" : "none",
                transition: "opacity 0.2s ease"
              }}
              aria-disabled={!isUnlocked}
            >
              <div
                className={`dropzone-box ${isDraggingImg ? "is-dragging" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingImg(true);
                }}
                onDragLeave={() => setIsDraggingImg(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingImg(false);
                  const dropped = e.dataTransfer.files?.[0];
                  if (dropped && dropped.type.startsWith("image/")) {
                    setImageFile(dropped);
                    setOcrStatus(`File "${dropped.name}" ready to analyze.`);
                    setErrorMsg("");
                  }
                }}
              >
                <div className="dropzone-row">
                  <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: 1 }}>
                    {imagePreviewUrl && (
                      <img src={imagePreviewUrl} alt="Screenshot preview" className="dropzone-preview" />
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: "0.86rem" }}>Input Image (weapon stat screenshot)</div>
                      <div className="muted" style={{ fontSize: "0.78rem" }}>
                        Choose a file, drag and drop here, or press Ctrl+V directly from clipboard.
                      </div>
                    </div>
                  </div>
                  <button type="button" className="primary" onClick={handleAnalyzeImage} disabled={analyzingImage || !imageFile}>
                    {analyzingImage ? "Analyzing..." : "Analyze"}
                  </button>
                </div>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null;
                    setImageFile(f);
                    if (f) setOcrStatus(`File "${f.name}" ready to analyze.`);
                  }}
                />
                {ocrStatus && <div className="hint-accent" style={{ marginTop: 0 }}>{ocrStatus}</div>}
              </div>

              <div className="field-group">
                <label>Obtainable:</label>
                <input
                  type="text"
                  value={obtainable}
                  onChange={(e) => setObtainable(e.target.value)}
                  placeholder="e.g. Christmas Crate / Trading Plaza / Battlepass"
                />
              </div>

              <div className="grid-2">
                <div className="field-group">
                  <label>Weapon name</label>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Apex Monarch"
                      style={{ flex: 1, minWidth: 0 }}
                    />
                    <button
                      type="button"
                      className="icon-btn ghost"
                      onClick={() => fetchWeaponPhoto(name, true)}
                      disabled={fetchingPhoto || convertingManualPhoto}
                      title="Reload & auto-remove BG from hsvalues.com"
                      aria-label="Reload weapon photo from hsvalues.com"
                      style={{ flexShrink: 0 }}
                    >
                      <svg
                        width="16"
                        height="16"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.1"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className={fetchingPhoto ? "spin-anim" : ""}
                        aria-hidden="true"
                      >
                        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                        <polyline points="21 3 21 9 15 9" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className={photoNotFound && !weaponImageUrl ? "primary" : "ghost"}
                      onClick={() => manualPhotoInputRef.current?.click()}
                      disabled={convertingManualPhoto || fetchingPhoto}
                      title="Upload in-game weapon tile to strip numbers/traits, remove BG, and upscale"
                      style={{ whiteSpace: "nowrap", flexShrink: 0 }}
                    >
                      {convertingManualPhoto ? "Converting..." : "+ Add Manual"}
                    </button>
                    <input
                      ref={manualPhotoInputRef}
                      type="file"
                      accept="image/*"
                      style={{ display: "none" }}
                      onChange={(e) => handleManualWeaponPhotoUpload(e.target.files?.[0] || null)}
                    />
                  </div>
                  {photoNotFound && !weaponImageUrl && !convertingManualPhoto && (
                    <div className="muted" style={{ fontSize: "0.75rem", marginTop: 4 }}>
                      Not listed on hsvalues.com yet — click <strong>+ Add Manual</strong> to extract &amp; upscale an in-game weapon image.
                    </div>
                  )}
                </div>
                <div className="field-group">
                  <label>
                    {activeTemplatePage
                      ? `${activeTemplatePage.mode} (locked to ${activeTemplatePage.name})`
                      : "Event, Battlepass, or Bundle (optional)"}
                  </label>
                  <input
                    type="text"
                    value={eventName}
                    readOnly={!!activeTemplatePage}
                    onChange={(e) => setEventName(e.target.value)}
                    placeholder="e.g. Christmas Event"
                  />
                </div>
              </div>

              {weaponImageUrl && resolveCleanWeaponImageSrc(weaponImageUrl) && (
                <div className="photo-preview-row" style={{ justifyContent: "space-between", gap: 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                    <div
                      className={`armory-thumb ${rarity ? `rarity-frame rarity-${rarity.toLowerCase()}` : ""}`}
                      style={{ width: 56, height: 56, flexShrink: 0 }}
                    >
                      <img src={resolveCleanWeaponImageSrc(weaponImageUrl)} alt={name || "Weapon cutout"} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: "0.82rem", fontWeight: 600 }}>
                        {weaponImageUrl.startsWith("data:image/")
                          ? "Manual Cutout (HUD/BG Removed + 384px HD Upscaled)"
                          : "hsvalues.com Cutout (BG Removed + HD Sharpened)"}
                      </div>
                      <div className="muted" style={{ fontSize: "0.75rem" }}>
                        {photoStatus || "Transparent weapon sprite ready — fits any rarity frame cleanly."}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                    <a
                      href={resolveCleanWeaponImageSrc(weaponImageUrl)}
                      download={`${(name.trim() || "weapon").toLowerCase().replace(/[^a-z0-9]+/g, "-")}-cutout.webp`}
                      className="ghost"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        padding: "6px 10px",
                        borderRadius: "var(--r-sm)",
                        border: "1px solid var(--line-1)",
                        fontSize: "0.76rem",
                        textDecoration: "none",
                        color: "var(--ink-1)"
                      }}
                    >
                      Download
                    </a>
                    <button
                      type="button"
                      className="ghost"
                      style={{ fontSize: "0.76rem", padding: "6px 10px" }}
                      onClick={() => {
                        setWeaponImageUrl("");
                        setPhotoStatus("");
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              )}

              <div className="field-group">
                <label>Rarity (optional)</label>
                <div className="rarity-picker" role="radiogroup" aria-label="Weapon rarity">
                  {RARITIES.map((r) => (
                    <button
                      key={r}
                      type="button"
                      role="radio"
                      aria-checked={rarity === r}
                      className={`rarity-chip rarity-${r.toLowerCase()} ${rarity === r ? "active" : ""}`}
                      onClick={() => setRarity(rarity === r ? "" : r)}
                    >
                      {r}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field-group">
                <label className="inline-check">
                  <input type="checkbox" checked={limited} onChange={(e) => setLimited(e.target.checked)} />
                  Limited weapon
                </label>
              </div>

            <div className="grid-3">
              <div className="field-group"><label>DPS</label><input type="number" step="any" min="0" value={dps} onChange={(e) => setDps(e.target.value)} /></div>
              <div className="field-group"><label>Body</label><input type="number" step="any" min="0" value={body} onChange={(e) => setBody(e.target.value)} /></div>
              <div className="field-group"><label>HS</label><input type="number" step="any" min="0" value={hs} onChange={(e) => setHs(e.target.value)} /></div>
              <div className="field-group"><label>RPS</label><input type="number" step="any" min="0" value={rps} onChange={(e) => setRps(e.target.value)} /></div>
              <div className="field-group">
                <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                  <span>Ammo (optional)</span>
                  <button
                    type="button"
                    className={`quick-chip ${infiniteAmmo ? "active" : ""}`}
                    style={{ padding: "1px 8px", fontSize: "0.72rem" }}
                    onClick={() => {
                      const next = !infiniteAmmo;
                      setInfiniteAmmo(next);
                      setAmmo(next ? "INF" : "");
                    }}
                  >
                    INF
                  </button>
                </label>
                {infiniteAmmo ? (
                  <input type="text" value="INF (Infinite Ammo)" readOnly />
                ) : (
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="e.g. 30 or INF"
                    value={ammo}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (/^inf(?:inite)?$/i.test(v.trim())) {
                        setInfiniteAmmo(true);
                        setAmmo("INF");
                      } else {
                        setAmmo(v);
                      }
                    }}
                  />
                )}
              </div>
            </div>

            <div className="card-recess">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
                <span className="spread-title">Spread input (scale 0 to 8)</span>
                <label className="inline-check">
                  <input type="checkbox" checked={isSummarySpread} onChange={(e) => setIsSummarySpread(e.target.checked)} />
                  Use single summary value
                </label>
              </div>

              {isSummarySpread ? (
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  max="8"
                  value={singleSpread}
                  onChange={(e) => setSingleSpread(e.target.value)}
                  placeholder="e.g. 1.1"
                />
              ) : (
                <>
                  <div className="quick-chips" style={{ marginBottom: 10 }}>
                    <span className="muted" style={{ fontSize: "0.76rem" }}>Quick fill:</span>
                    <button type="button" className="quick-chip" onClick={() => applySpreadPreset("zero")}>Laser (0)</button>
                    <button type="button" className="quick-chip" onClick={() => applySpreadPreset("eight")}>Shotgun (8)</button>
                    <button type="button" className="quick-chip" onClick={() => applySpreadPreset("copy1")}>Match Bar 1</button>
                    <button type="button" className="quick-chip" onClick={() => applySpreadPreset("ramp6")}>Ramp Bar 1 to 6</button>
                  </div>
                  <div className="grid-10" style={{ marginBottom: 10 }}>
                    {spreadBars.map((val, idx) => (
                      <div className="field-group" key={idx}>
                        <label>Bar {idx + 1}</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          max="8"
                          value={val}
                          onChange={(e) => {
                            const next = [...spreadBars];
                            next[idx] = e.target.value;
                            setSpreadBars(next);
                          }}
                        />
                      </div>
                    ))}
                  </div>
                  <SpreadChart metrics={liveSpreadMetrics} />
                </>
              )}
            </div>

            <div className="grid-3">
              <div className="field-group">
                <label>Manual tier (override, optional)</label>
                <select value={manualTier} onChange={(e) => setManualTier(e.target.value)}>
                  <option value="">Automatic (system)</option>
                  {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div className="field-group"><label>P2W Tier (optional)</label><input type="text" value={p2wTier} onChange={(e) => setP2wTier(e.target.value)} /></div>
              <div className="field-group"><label>Similarity (optional)</label><input type="text" value={similarity} onChange={(e) => setSimilarity(e.target.value)} placeholder="e.g. Jade Emperor (100%)" /></div>
            </div>

            <div className="field-group">
              <label>Reason / notes (optional)</label>
              <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>

            {studAllowed ? (
              studEnabled && (
                <div className="stud-smart-panel">
                  <div className="stud-smart-head">
                    <div>
                      <div className="spread-title">{subloadout === "Shotgun" ? "Shotgun" : (activeArchetype?.label || "Misc")} Stud &amp; Damage Falloff Smart Config</div>
                      <div className="muted" style={{ fontSize: "0.76rem" }}>
                        Auto-calculates post-falloff DPS/Body/HS, kill breakpoint studs, and distance curves (you can also drop a Damage Falloff tooltip screenshot into Input Image above).
                      </div>
                    </div>
                    {liveStudPreview && (
                      <span className="stud-range-pill">
                        Range Tier {liveStudPreview.studAnalysis.rangeTier} ({liveStudPreview.studAnalysis.rangeScore})
                      </span>
                    )}
                  </div>

                  <div className="quick-chips">
                    <span className="muted" style={{ fontSize: "0.76rem" }}>Smart presets:</span>
                    <button type="button" className="quick-chip" onClick={() => { setStudStart("50"); setStudEnd("120"); setStudMinPct("60"); }}>
                      50 -&gt; 120st (60%)
                    </button>
                    <button type="button" className="quick-chip" onClick={() => { setStudStart("35"); setStudEnd("95"); setStudMinPct("50"); }}>
                      35 -&gt; 95st (50%)
                    </button>
                    <button type="button" className="quick-chip" onClick={() => { setStudStart("25"); setStudEnd("75"); setStudMinPct("45"); }}>
                      CQB 25 -&gt; 75st (45%)
                    </button>
                    <button type="button" className="quick-chip" onClick={() => { setStudStart("65"); setStudEnd("140"); setStudMinPct("70"); }}>
                      Slug 65 -&gt; 140st (70%)
                    </button>
                  </div>

                  <div className="field-group">
                    <label>Smart text parse (paste in-game tooltip sentence, optional)</label>
                    <input
                      type="text"
                      value={studQuickText}
                      onChange={(e) => applyStudQuickParse(e.target.value)}
                      placeholder="e.g. Full damage up to 50 studs, then drops to 60% by 120 studs."
                    />
                  </div>

                  <div className="grid-3">
                    <div className="field-group">
                      <label>Full Damage Up To (Studs)</label>
                      <input type="number" step="1" min="0" value={studStart} onChange={(e) => setStudStart(e.target.value)} />
                    </div>
                    <div className="field-group">
                      <label>Max Falloff By (Studs)</label>
                      <input type="number" step="1" min="1" value={studEnd} onChange={(e) => setStudEnd(e.target.value)} />
                    </div>
                    <div className="field-group">
                      <label>Drops To (% Damage Retained)</label>
                      <input type="number" step="0.5" min="1" max="100" value={studMinPct} onChange={(e) => setStudMinPct(e.target.value)} />
                    </div>
                  </div>

                  {liveStudPreview && (() => {
                    const sa = liveStudPreview.studAnalysis;
                    const af = liveStudPreview.afterStats;
                    const maxScale = Math.max(150, sa.endStuds + 20);
                    const startPctPos = Math.min(82, Math.max(8, (sa.startStuds / maxScale) * 100));
                    const endPctPos = Math.min(94, Math.max(startPctPos + 10, (sa.endStuds / maxScale) * 100));
                    const closeSample = sa.samples[0];
                    const midSample = sa.samples.find((s) => s.studs >= sa.midStuds) || sa.samples[4];
                    const farSample = sa.samples[sa.samples.length - 1];
                    return (
                      <div className="stud-preview-telemetry">
                        <div className="stud-bar-caption">
                          Full damage up to <strong>{sa.startStuds} studs</strong> (100%), then drops to <strong>{sa.minDamagePct}%</strong> by <strong>{sa.endStuds} studs</strong> (-{sa.dropPct}% drop).
                        </div>
                        <div className="stud-falloff-bar-wrap">
                          <div className="stud-falloff-bar" />
                          <span className="stud-bar-tick" style={{ left: `${startPctPos}%` }}>
                            <i />
                            <b>{sa.startStuds}</b>
                          </span>
                          <span className="stud-bar-tick" style={{ left: `${endPctPos}%` }}>
                            <i />
                            <b>{sa.endStuds} studs</b>
                          </span>
                        </div>

                        <div className="stud-smart-kpis">
                          <div className="stud-kpi-item">
                            <span>Auto Post-Falloff Stats</span>
                            <strong>
                              DPS {dps || "-"} -&gt; {af.dps ?? "-"} | Body {body || "-"} -&gt; {af.body ?? "-"} | HS {hs || "-"} -&gt; {af.hs ?? "-"}
                            </strong>
                          </div>
                          <div className="stud-kpi-item">
                            <span>200 HP Kill Breakpoint</span>
                            <strong>
                              {sa.baseShotsBody !== null
                                ? sa.keepsKillBreakpoint
                                  ? `Holds ${sa.baseShotsBody}-shot body kill across all distances (150+ studs)`
                                  : `Holds ${sa.baseShotsBody}-shot body kill up to ${sa.optimalKillStuds} studs (${sa.farShotsBody} shots at ${sa.endStuds}+ studs)`
                                : "Enter Body damage to compute exact kill breakpoint studs"}
                            </strong>
                          </div>
                          <div className="stud-kpi-item">
                            <span>Smart Tier Weighting</span>
                            <strong>
                              {sa.closeWeightPct}% Close (&lt;={sa.startStuds}st) + {sa.farWeightPct}% Long (&gt;={sa.endStuds}st)
                            </strong>
                          </div>
                        </div>

                        <div className="stud-zone-grid">
                          <div className="stud-zone-col">
                            <span>Close (0-{sa.startStuds}st)</span>
                            <strong>100% | DPS {closeSample?.dps ?? "-"}</strong>
                            <small>TTK {closeSample?.ttkAvg != null ? `${closeSample.ttkAvg}s` : "-"}</small>
                          </div>
                          <div className="stud-zone-col">
                            <span>Mid (~{midSample?.studs ?? sa.midStuds}st)</span>
                            <strong>{midSample?.damagePct ?? sa.midDamagePct}% | DPS {midSample?.dps ?? "-"}</strong>
                            <small>TTK {midSample?.ttkAvg != null ? `${midSample.ttkAvg}s` : "-"}</small>
                          </div>
                          <div className="stud-zone-col">
                            <span>Max ({sa.endStuds}+ st)</span>
                            <strong>{sa.minDamagePct}% | DPS {farSample?.dps ?? af.dps ?? "-"}</strong>
                            <small>TTK {farSample?.ttkAvg != null ? `${farSample.ttkAvg}s` : "-"}</small>
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )
            ) : (
              <div className="card-recess">
                <div className="muted" style={{ marginBottom: 6 }}>Falloff (optional, fill if damage drops past a certain distance)</div>
                <div className="grid-3">
                  <div className="field-group"><label>Distance note</label><input type="text" value={falloffNote} onChange={(e) => setFalloffNote(e.target.value)} placeholder="e.g. >120 studs -40%" /></div>
                  <div className="field-group"><label>DPS after falloff</label><input type="number" step="any" min="0" value={falloffDps} onChange={(e) => setFalloffDps(e.target.value)} /></div>
                  <div className="field-group"><label>Body after falloff</label><input type="number" step="any" min="0" value={falloffBody} onChange={(e) => setFalloffBody(e.target.value)} /></div>
                </div>
              </div>
            )}

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <div>
                {editingWeapon && onOpenNerfBuff && (
                  <button
                    type="button"
                    className="balance-trigger-btn"
                    onClick={() => onOpenNerfBuff(editingWeapon)}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <polyline points="17 11 12 6 7 11" />
                      <polyline points="7 13 12 18 17 13" />
                    </svg>
                    <span>Nerf / Buff</span>
                  </button>
                )}
              </div>
              <button type="submit" className="primary" disabled={!isUnlocked}>{editingWeapon ? "Save changes" : "Save weapon"}</button>
            </div>
            </div>
          </form>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {errorMsg && <div className="alert-box alert-err">{errorMsg}</div>}
            <p className="muted">
              Paste weapon analysis text (Discord format or manual notes), then click &quot;Parse &amp; Analyze&quot;. Highlighted cells indicate unread values to double-check before saving.
            </p>
            <textarea
              rows={8}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder={"> Jack o'Lantern Rifle - Variant: Primary Rifle\n- Tier **A** - 95%\n- Stats: DPS: 526 (B), Body: 50 (A), HS: 86 (A+), RPS: 10.5 (B-), Spread: 1.1 (B+), Half: 50% (Average)"}
            />
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="primary" onClick={handleParseText}>Parse &amp; Analyze</button>
              {parsedItems.length > 0 && (
                <button type="button" className="primary" onClick={handleSaveParsed}>
                  Save {parsedItems.length} weapon{parsedItems.length > 1 ? "s" : ""}
                </button>
              )}
            </div>

            {parsedItems.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Category</th>
                      <th>DPS</th>
                      <th>Body</th>
                      <th>HS</th>
                      <th>RPS</th>
                      <th>Spread</th>
                      <th>Reviewer</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedItems.map((item, idx) => {
                      const unc = new Set(item.uncertainFields || []);
                      const updateStat = (key: string, val: string) => {
                        const next = [...parsedItems];
                        next[idx] = {
                          ...next[idx],
                          stats: { ...next[idx].stats, [key]: val === "" ? null : Number(val) }
                        };
                        setParsedItems(next);
                      };

                      return (
                        <tr key={idx}>
                          <td>
                            <input
                              type="text"
                              value={item.name}
                              onChange={(e) => {
                                const next = [...parsedItems];
                                next[idx] = { ...next[idx], name: e.target.value };
                                setParsedItems(next);
                              }}
                            />
                          </td>
                          <td>
                            {item.loadout} / {item.subloadout}
                            {item.miscSubtype ? ` (${miscArchetypeLabel(item.loadout, item.miscSubtype) || item.miscSubtype})` : ""}
                            {item.rarity ? ` [${item.rarity}]` : ""}
                            {item.limited ? " (Limited)" : ""}
                          </td>
                          <td className={unc.has("dps") ? "uncertain-cell" : ""}>
                            <input type="number" step="any" style={{ width: 72 }} value={item.stats.dps ?? ""} onChange={(e) => updateStat("dps", e.target.value)} />
                          </td>
                          <td className={unc.has("body") ? "uncertain-cell" : ""}>
                            <input type="number" step="any" style={{ width: 64 }} value={item.stats.body ?? ""} onChange={(e) => updateStat("body", e.target.value)} />
                          </td>
                          <td className={unc.has("hs") ? "uncertain-cell" : ""}>
                            <input type="number" step="any" style={{ width: 64 }} value={item.stats.hs ?? ""} onChange={(e) => updateStat("hs", e.target.value)} />
                          </td>
                          <td className={unc.has("rps") ? "uncertain-cell" : ""}>
                            <input type="number" step="any" style={{ width: 64 }} value={item.stats.rps ?? ""} onChange={(e) => updateStat("rps", e.target.value)} />
                          </td>
                          <td className={unc.has("spread") ? "uncertain-cell" : ""}>
                            <input
                              type="number"
                              step="any"
                              style={{ width: 64 }}
                              value={item.spread ?? ""}
                              onChange={(e) => {
                                const next = [...parsedItems];
                                next[idx] = { ...next[idx], spread: e.target.value === "" ? null : Number(e.target.value) };
                                setParsedItems(next);
                              }}
                            />
                          </td>
                          <td>
                            {item.reviewerTier || "-"} {item.reviewerPerfection != null ? `${item.reviewerPerfection}%` : ""}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
