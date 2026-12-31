"use client";

import { useState, useEffect } from "react";
import {
  STAT_LABELS,
  MISC_ARCHETYPES,
  computeSpreadMetrics,
  previewStudConfig
} from "@/lib/engine";
import { SpreadChart } from "./SpreadChart";
import type { WeaponData, BalanceChangeEntry } from "./InputModal";

interface NerfBuffModalProps {
  open: boolean;
  weapon: WeaponData | null;
  onClose: () => void;
  onApplyBalance: (updated: WeaponData, changeType: "buff" | "nerf") => void;
}

const STAT_FIELDS = ["dps", "body", "hs", "rps", "ammo"] as const;

export function NerfBuffModal({
  open,
  weapon,
  onClose,
  onApplyBalance
}: NerfBuffModalProps) {
  const [changeType, setChangeType] = useState<"buff" | "nerf">("nerf");
  const [patchNote, setPatchNote] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const [dps, setDps] = useState("");
  const [body, setBody] = useState("");
  const [hs, setHs] = useState("");
  const [rps, setRps] = useState("");
  const [ammo, setAmmo] = useState("");
  const [infiniteAmmo, setInfiniteAmmo] = useState(false);
  const [isSummarySpread, setIsSummarySpread] = useState(false);
  const [singleSpread, setSingleSpread] = useState("");
  const [spreadBars, setSpreadBars] = useState<string[]>(Array(10).fill("0"));

  const [studEnabled, setStudEnabled] = useState(false);
  const [studStart, setStudStart] = useState("50");
  const [studEnd, setStudEnd] = useState("120");
  const [studMinPct, setStudMinPct] = useState("60");
  const [falloffNote, setFalloffNote] = useState("");
  const [falloffDps, setFalloffDps] = useState("");
  const [falloffBody, setFalloffBody] = useState("");

  // Screenshot OCR support inside the cloned Nerf/Buff menu
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState("");
  const [isDraggingImg, setIsDraggingImg] = useState(false);
  const [analyzingImage, setAnalyzingImage] = useState(false);
  const [ocrStatus, setOcrStatus] = useState("");

  useEffect(() => {
    if (!open || !weapon) return;
    setChangeType("nerf");
    setPatchNote("");
    setErrorMsg("");
    setOcrStatus("");
    setImageFile(null);

    setDps(weapon.stats?.dps != null ? String(weapon.stats.dps) : "");
    setBody(weapon.stats?.body != null ? String(weapon.stats.body) : "");
    setHs(weapon.stats?.hs != null ? String(weapon.stats.hs) : "");
    setRps(weapon.stats?.rps != null ? String(weapon.stats.rps) : "");
    if (weapon.stats?.ammo === -1) {
      setInfiniteAmmo(true);
      setAmmo("INF");
    } else {
      setInfiniteAmmo(false);
      setAmmo(weapon.stats?.ammo != null ? String(weapon.stats.ammo) : "");
    }

    if (typeof weapon.spread === "number") {
      setIsSummarySpread(true);
      setSingleSpread(String(weapon.spread));
      setSpreadBars(Array(10).fill(String(weapon.spread)));
    } else if (Array.isArray(weapon.spread)) {
      setIsSummarySpread(false);
      setSingleSpread("");
      setSpreadBars(weapon.spread.map((v) => String(v)));
    } else {
      setIsSummarySpread(false);
      setSingleSpread("");
      setSpreadBars(Array(10).fill("0"));
    }

    const hasStud = Boolean(
      weapon.falloff &&
        weapon.falloff.enabled !== false &&
        (weapon.falloff.enabled ||
          weapon.falloff.startStuds != null ||
          weapon.falloff.endStuds != null ||
          weapon.falloff.minDamagePct != null)
    );
    setStudEnabled(hasStud);
    setStudStart(weapon.falloff?.startStuds != null ? String(weapon.falloff.startStuds) : "50");
    setStudEnd(weapon.falloff?.endStuds != null ? String(weapon.falloff.endStuds) : "120");
    setStudMinPct(weapon.falloff?.minDamagePct != null ? String(weapon.falloff.minDamagePct) : "60");
    setFalloffNote(weapon.falloff?.note || "");
    setFalloffDps(weapon.falloff?.afterStats?.dps != null ? String(weapon.falloff.afterStats.dps) : "");
    setFalloffBody(weapon.falloff?.afterStats?.body != null ? String(weapon.falloff.afterStats.body) : "");
  }, [open, weapon]);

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
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            const ext = item.type.split("/")[1] || "png";
            setImageFile(new File([blob], `balance-patch.${ext}`, { type: item.type }));
            setOcrStatus("Clipboard screenshot ready. Click Analyze.");
            setErrorMsg("");
          }
          break;
        }
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  }, [open, onClose]);

  if (!open || !weapon) return null;

  const miscMeta =
    weapon.subloadout === "Misc" && weapon.miscSubtype
      ? (MISC_ARCHETYPES[weapon.loadout] || []).find((a) => a.id === weapon.miscSubtype)
      : null;
  const studAllowed = weapon.subloadout === "Shotgun" || Boolean(miscMeta?.allowsStud);

  const toNum = (s: string) => (s.trim() === "" ? null : Number(s.trim().replace(",", ".")));

  const fieldVals: Record<string, string> = { dps, body, hs, rps, ammo };
  const fieldSetters: Record<string, (v: string) => void> = {
    dps: setDps,
    body: setBody,
    hs: setHs,
    rps: setRps,
    ammo: setAmmo
  };

  const liveSpreadMetrics = computeSpreadMetrics(
    spreadBars.map((s) => Number((s || "0").trim().replace(",", ".")))
  );

  const liveStudPreview =
    studAllowed && studEnabled
      ? previewStudConfig({
          stats: {
            dps: toNum(dps),
            body: toNum(body),
            hs: toNum(hs),
            rps: toNum(rps),
            ammo: infiniteAmmo || /^(?:inf(?:inite)?|\u221e|-1)$/i.test(ammo.trim()) ? -1 : toNum(ammo)
          },
          fireMode: weapon.fireMode || "Auto",
          startStuds: Number(studStart) || 50,
          endStuds: Math.max((Number(studStart) || 50) + 1, Number(studEnd) || 120),
          minDamagePct: Math.min(100, Math.max(1, Number(studMinPct) || 60))
        })
      : null;

  const handleAnalyzeImage = async () => {
    if (!imageFile) {
      setErrorMsg("Select, drop, or paste (Ctrl+V) a post-patch screenshot first.");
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
      if (Array.isArray(data.spread) && data.spread.length === 10) {
        setIsSummarySpread(false);
        setSpreadBars(data.spread.map((v: number) => String(v)));
      }
      if (data.startStuds != null) setStudStart(String(data.startStuds));
      if (data.endStuds != null) setStudEnd(String(data.endStuds));
      if (data.minDamagePct != null) {
        setStudMinPct(String(data.minDamagePct));
        if (studAllowed) setStudEnabled(true);
      }
      setOcrStatus("New patch stats extracted. Review diffs below before applying.");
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
    setSpreadBars(
      Array.from({ length: 10 }, (_, idx) => {
        if (idx >= 5) return String(Number(b6.toFixed(2)));
        return String(Number((b1 + ((b6 - b1) * idx) / 5).toFixed(2)));
      })
    );
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");

    const isInfAmmo = infiniteAmmo || /^(?:inf(?:inite)?|\u221e|-1)$/i.test(ammo.trim());
    const newStats: Record<string, number | null> = {
      dps: toNum(dps),
      body: toNum(body),
      hs: toNum(hs),
      rps: toNum(rps),
      ammo: isInfAmmo ? -1 : toNum(ammo)
    };

    for (const [k, v] of Object.entries(newStats)) {
      if (k === "ammo" && v === -1) continue;
      if (v !== null && (Number.isNaN(v) || v < 0)) {
        setErrorMsg(`${(STAT_LABELS as Record<string, string>)[k]} cannot be negative.`);
        return;
      }
    }

    let newSpread: number[] | number | null = null;
    if (isSummarySpread) {
      const sv = toNum(singleSpread);
      if (sv !== null) {
        if (Number.isNaN(sv) || sv < 0 || sv > 8) {
          setErrorMsg("Spread must be between 0 and 8.");
          return;
        }
        newSpread = sv;
      }
    } else {
      const bars = spreadBars.map((s) => Number((s || "0").trim().replace(",", ".")));
      if (bars.some((v) => Number.isNaN(v) || v < 0 || v > 8)) {
        setErrorMsg("All 10 spread bars must be between 0 and 8.");
        return;
      }
      newSpread = bars;
    }

    let newFalloff: WeaponData["falloff"] = null;
    if (studAllowed) {
      if (studEnabled) {
        const sStart = toNum(studStart) ?? 50;
        const sEnd = toNum(studEnd) ?? 120;
        const sPct = toNum(studMinPct) ?? 60;
        if (sStart < 0 || sEnd <= sStart || sPct <= 0 || sPct > 100) {
          setErrorMsg("Check stud distance and retained damage percentage.");
          return;
        }
        const mult = sPct / 100;
        const afterStats: Record<string, number> = {};
        if (newStats.dps !== null) afterStats.dps = Number((newStats.dps * mult).toFixed(2));
        if (newStats.body !== null) afterStats.body = Number((newStats.body * mult).toFixed(2));
        if (newStats.hs !== null) afterStats.hs = Number((newStats.hs * mult).toFixed(2));
        newFalloff = {
          enabled: true,
          startStuds: sStart,
          endStuds: sEnd,
          minDamagePct: sPct,
          note: `Full damage up to ${sStart} studs, drops to ${sPct}% by ${sEnd} studs`,
          afterStats
        };
      }
    } else {
      const fDps = toNum(falloffDps);
      const fBody = toNum(falloffBody);
      if (falloffNote.trim() || fDps !== null || fBody !== null) {
        const afterStats: Record<string, number> = {};
        if (fDps !== null) afterStats.dps = fDps;
        if (fBody !== null) afterStats.body = fBody;
        newFalloff = {
          enabled: true,
          note: falloffNote.trim() || "Has falloff",
          afterStats
        };
      }
    }

    const entry: BalanceChangeEntry = {
      id: `bal-${Date.now()}`,
      type: changeType,
      date: new Date().toISOString(),
      note: patchNote.trim() || undefined,
      prevStats: { ...(weapon.stats || {}) },
      newStats,
      prevSpread: Array.isArray(weapon.spread) ? [...weapon.spread] : (weapon.spread ?? null),
      newSpread,
      prevFalloff: weapon.falloff || null,
      newFalloff
    };

    const nextBuffs = (weapon.buffCount || 0) + (changeType === "buff" ? 1 : 0);
    const nextNerfs = (weapon.nerfCount || 0) + (changeType === "nerf" ? 1 : 0);
    const history = [entry, ...(weapon.balanceHistory || [])].slice(0, 100);

    const updated: WeaponData = {
      ...weapon,
      stats: newStats,
      spread: newSpread,
      falloff: newFalloff,
      buffCount: nextBuffs,
      nerfCount: nextNerfs,
      lastBalanceType: changeType,
      balanceHistory: history
    };

    onApplyBalance(updated, changeType);
  };

  const renderStatDiff = (key: string) => {
    const oldVal = weapon.stats?.[key] ?? null;
    const newVal =
      key === "ammo" && (infiniteAmmo || /^(?:inf(?:inite)?|\u221e|-1)$/i.test(ammo.trim()))
        ? -1
        : toNum(fieldVals[key]);
    if (oldVal === null || newVal === null || Number.isNaN(newVal) || Math.abs(newVal - oldVal) < 1e-6) {
      return null;
    }
    if (key === "ammo" && (oldVal === -1 || newVal === -1)) {
      const isUp = newVal === -1;
      return (
        <span className={`balance-diff-tag ${isUp ? "is-buff" : "is-nerf"}`}>
          {oldVal === -1 ? "INF" : oldVal} -&gt; {newVal === -1 ? "INF" : newVal}
        </span>
      );
    }
    const delta = Number((newVal - oldVal).toFixed(2));
    const isUp = delta > 0;
    return (
      <span className={`balance-diff-tag ${isUp ? "is-buff" : "is-nerf"}`}>
        {oldVal} -&gt; {newVal} ({isUp ? `+${delta}` : delta})
      </span>
    );
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-box">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 12 }}>
          <div>
            <h2 style={{ fontSize: "1.08rem" }}>Nerf / Buff Patch: {weapon.name}</h2>
            <div className="muted" style={{ fontSize: "0.78rem" }}>
              Saving replaces the active default stats with this patch and archives the previous stats.
            </div>
          </div>
          <button type="button" onClick={onClose}>Close</button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {errorMsg && <div className="alert-box alert-err">{errorMsg}</div>}

          <div className="balance-type-grid" role="radiogroup" aria-label="Balance change type">
            <button
              type="button"
              role="radio"
              aria-checked={changeType === "buff"}
              className={`balance-type-btn is-buff ${changeType === "buff" ? "active" : ""}`}
              onClick={() => setChangeType("buff")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="12" y1="19" x2="12" y2="5" />
                <polyline points="5 12 12 5 19 12" />
              </svg>
              <div>
                <strong>Buff</strong>
                <span>Current buffs: {weapon.buffCount || 0}</span>
              </div>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={changeType === "nerf"}
              className={`balance-type-btn is-nerf ${changeType === "nerf" ? "active" : ""}`}
              onClick={() => setChangeType("nerf")}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <line x1="12" y1="5" x2="12" y2="19" />
                <polyline points="19 12 12 19 5 12" />
              </svg>
              <div>
                <strong>Nerf</strong>
                <span>Current nerfs: {weapon.nerfCount || 0}</span>
              </div>
            </button>
          </div>

          <div className="field-group">
            <label>Patch note (optional)</label>
            <input
              type="text"
              value={patchNote}
              onChange={(e) => setPatchNote(e.target.value)}
              placeholder="e.g. Balance update v1.4 — reduced DPS and spread"
            />
          </div>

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
                  <img src={imagePreviewUrl} alt="Patch screenshot preview" className="dropzone-preview" />
                )}
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: "0.86rem" }}>Input Image (updated stat screenshot)</div>
                  <div className="muted" style={{ fontSize: "0.78rem" }}>
                    Drop or paste (Ctrl+V) the post-patch stats screenshot to autofill new numbers.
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

          <div className="grid-3">
            {STAT_FIELDS.map((k) => (
              <div className="field-group" key={k}>
                <label style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 4 }}>
                  <span>{k === "ammo" ? "Ammo (optional)" : (STAT_LABELS as Record<string, string>)[k]}</span>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                    {renderStatDiff(k)}
                    {k === "ammo" && (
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
                    )}
                  </span>
                </label>
                {k === "ammo" ? (
                  infiniteAmmo ? (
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
                  )
                ) : (
                  <input
                    type="number"
                    step="any"
                    min="0"
                    value={fieldVals[k]}
                    onChange={(e) => fieldSetters[k](e.target.value)}
                  />
                )}
              </div>
            ))}
          </div>

          <div className="card-recess">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
              <span className="spread-title">Updated spread (scale 0 to 8)</span>
              <label className="inline-check">
                <input type="checkbox" checked={isSummarySpread} onChange={(e) => setIsSummarySpread(e.target.checked)} />
                Use single summary value
              </label>
            </div>

            {isSummarySpread ? (
              <div className="field-group">
                <label>Summary spread (0 - 8)</label>
                <input type="number" step="any" min="0" max="8" value={singleSpread} onChange={(e) => setSingleSpread(e.target.value)} />
              </div>
            ) : (
              <>
                <div className="quick-chips" style={{ marginBottom: 8 }}>
                  <span className="muted" style={{ fontSize: "0.76rem", alignSelf: "center" }}>Quick fill:</span>
                  <button type="button" className="quick-chip" onClick={() => applySpreadPreset("zero")}>Laser (0)</button>
                  <button type="button" className="quick-chip" onClick={() => applySpreadPreset("eight")}>Shotgun (8)</button>
                  <button type="button" className="quick-chip" onClick={() => applySpreadPreset("copy1")}>Match Bar 1</button>
                  <button type="button" className="quick-chip" onClick={() => applySpreadPreset("ramp6")}>Ramp Bar 1 to 6</button>
                </div>
                <div className="spread-inputs">
                  {spreadBars.map((val, idx) => (
                    <div className="field-group" key={idx}>
                      <label>Bar {idx + 1}</label>
                      <input
                        type="number"
                        step="any"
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
                <div style={{ marginTop: 12 }}>
                  <SpreadChart metrics={liveSpreadMetrics} />
                </div>
              </>
            )}
          </div>

          {studAllowed && (
            <div className="card-recess">
              <label className="inline-check" style={{ marginBottom: studEnabled ? 12 : 0 }}>
                <input type="checkbox" checked={studEnabled} onChange={(e) => setStudEnabled(e.target.checked)} />
                <span>Update Stud &amp; Damage Falloff</span>
              </label>
              {studEnabled && (
                <>
                  <div className="grid-3">
                    <div className="field-group">
                      <label>Full Damage Up To (Studs)</label>
                      <input type="number" step="1" min="0" value={studStart} onChange={(e) => setStudStart(e.target.value)} />
                    </div>
                    <div className="field-group">
                      <label>Max Falloff Distance (Studs)</label>
                      <input type="number" step="1" min="1" value={studEnd} onChange={(e) => setStudEnd(e.target.value)} />
                    </div>
                    <div className="field-group">
                      <label>Retained Damage (%)</label>
                      <input type="number" step="1" min="1" max="100" value={studMinPct} onChange={(e) => setStudMinPct(e.target.value)} />
                    </div>
                  </div>
                  {liveStudPreview && (
                    <div className="muted" style={{ fontSize: "0.78rem", marginTop: 8 }}>
                      Post-falloff preview: DPS {liveStudPreview.afterStats.dps ?? "-"} / Body {liveStudPreview.afterStats.body ?? "-"} / HS {liveStudPreview.afterStats.hs ?? "-"} ({liveStudPreview.studAnalysis.rangeTier})
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" onClick={onClose}>Cancel</button>
            <button type="submit" className={changeType === "buff" ? "balance-submit-buff" : "balance-submit-nerf"}>
              Apply {changeType === "buff" ? "Buff" : "Nerf"} &amp; Set as Default Stats
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
