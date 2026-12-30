"use client";

import { useState, useEffect } from "react";
import { sanitizeImageUrl } from "@/lib/safeUrl";

const ALLOWED_BANNER_MIMES = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp"]);
const MAX_RAW_BANNER_BYTES = 10 * 1024 * 1024;

export type TemplateMode = "Event" | "Battlepass" | "Bundle";
export type TemplateTheme = "glacier" | "obsidian" | "crimson" | "cyber" | "emerald" | "solar";

export interface TemplatePage {
  id: string;
  name: string;
  mode: TemplateMode;
  subtitle?: string;
  themePreset: TemplateTheme;
  bannerImage?: string;
  worthNote?: string;
  builtIn?: boolean;
}

export const DEFAULT_TEMPLATE_PAGES: TemplatePage[] = [
  {
    id: "christmas-event",
    name: "Christmas Event",
    mode: "Event",
    subtitle: "Winter Glacier theme and exclusive Christmas Event weapon collection.",
    themePreset: "glacier",
    bannerImage: "/christmas-banner.png",
    builtIn: true
  }
];

const THEME_OPTIONS: { id: TemplateTheme; label: string }[] = [
  { id: "glacier", label: "Winter Glacier" },
  { id: "obsidian", label: "Obsidian Gold" },
  { id: "crimson", label: "Bloodmoon Crimson" },
  { id: "cyber", label: "Cyber Indigo" },
  { id: "emerald", label: "Emerald Venom" },
  { id: "solar", label: "Solar Forge" }
];

const MODE_OPTIONS: { id: TemplateMode; label: string; desc: string }[] = [
  { id: "Event", label: "Event", desc: "Seasonal event (Event 101 Analyze)" },
  { id: "Battlepass", label: "Battlepass", desc: "Season pass (Battlepass 101 Analyze)" },
  { id: "Bundle", label: "Bundle", desc: "Store bundle (Bundle 101 Analyze)" }
];

interface TemplateModalProps {
  open: boolean;
  editingPage: TemplatePage | null;
  onClose: () => void;
  onSave: (page: TemplatePage) => void;
}

function compressBannerImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read image file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file."));
      img.onload = () => {
        const maxW = 1100;
        const scale = img.width > maxW ? maxW / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(String(reader.result));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL("image/jpeg", 0.8));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function TemplateModal({ open, editingPage, onClose, onSave }: TemplateModalProps) {
  const [mode, setMode] = useState<TemplateMode>("Event");
  const [name, setName] = useState("");
  const [subtitle, setSubtitle] = useState("");
  const [themePreset, setThemePreset] = useState<TemplateTheme>("crimson");
  const [bannerImage, setBannerImage] = useState("");
  const [worthNote, setWorthNote] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (!open) return;
    setErrorMsg("");
    if (editingPage) {
      setMode(editingPage.mode);
      setName(editingPage.name);
      setSubtitle(editingPage.subtitle || "");
      setThemePreset(editingPage.themePreset);
      setBannerImage(editingPage.bannerImage || "");
      setWorthNote(editingPage.worthNote || "");
    } else {
      setMode("Event");
      setName("");
      setSubtitle("");
      setThemePreset("crimson");
      setBannerImage("");
      setWorthNote("");
    }
  }, [open, editingPage]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onPaste = async (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (ALLOWED_BANNER_MIMES.has(item.type.toLowerCase())) {
          const blob = item.getAsFile();
          if (blob && blob.size <= MAX_RAW_BANNER_BYTES) {
            e.preventDefault();
            try {
              const dataUrl = await compressBannerImage(new File([blob], "banner.png", { type: item.type }));
              const safe = sanitizeImageUrl(dataUrl, true);
              if (safe) setBannerImage(safe);
            } catch {
              setErrorMsg("Failed to process banner image from clipboard.");
            }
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

  if (!open) return null;

  const handleBannerUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg("");
    if (!ALLOWED_BANNER_MIMES.has(file.type.toLowerCase())) {
      setErrorMsg("Only PNG, JPEG, or WebP banner images are allowed.");
      e.target.value = "";
      return;
    }
    if (file.size > MAX_RAW_BANNER_BYTES) {
      setErrorMsg("Banner image must be 10 MB or smaller.");
      e.target.value = "";
      return;
    }
    try {
      const dataUrl = await compressBannerImage(file);
      const safe = sanitizeImageUrl(dataUrl, true);
      if (!safe) {
        setErrorMsg("Banner image could not be validated.");
        return;
      }
      setBannerImage(safe);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load banner image.");
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setErrorMsg("Template page name is required.");
      return;
    }

    const defaultSub =
      mode === "Battlepass"
        ? `${cleanName} weapon collection and Battlepass tier analysis.`
        : mode === "Bundle"
          ? `${cleanName} weapon lineup and value breakdown.`
          : `Dedicated weapon collection for ${cleanName}.`;

    const payload: TemplatePage = {
      id: editingPage?.id || `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      mode,
      subtitle: subtitle.trim() || defaultSub,
      themePreset,
      bannerImage: bannerImage || undefined,
      worthNote: worthNote.trim() || undefined,
      builtIn: editingPage?.builtIn
    };

    onSave(payload);
  };

  const previewModeClass =
    mode === "Battlepass"
      ? "mode-badge-battlepass"
      : mode === "Bundle"
        ? "mode-badge-bundle"
        : "mode-badge-event";

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-box">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <h2 style={{ fontSize: "1.08rem" }}>{editingPage ? "Edit template page" : "Create template page"}</h2>
          <button type="button" onClick={onClose}>Close</button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {errorMsg && <div className="alert-box alert-err">{errorMsg}</div>}

          <div className="field-group">
            <label>Page mode</label>
            <div className="mode-cards" role="group" aria-label="Select template mode">
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`mode-card ${mode === opt.id ? "active" : ""}`}
                  onClick={() => setMode(opt.id)}
                >
                  <strong>{opt.label}</strong>
                  <span>{opt.desc}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="grid-2">
            <div className="field-group">
              <label>{mode} name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={
                  mode === "Battlepass"
                    ? "e.g. Season 6 Battlepass"
                    : mode === "Bundle"
                      ? "e.g. Rose Thorn Bundle"
                      : "e.g. Halloween Event"
                }
              />
            </div>
            <div className="field-group">
              <label>Short subtitle (optional)</label>
              <input
                type="text"
                value={subtitle}
                onChange={(e) => setSubtitle(e.target.value)}
                placeholder="Shown beneath banner title"
              />
            </div>
          </div>

          <div className="field-group">
            <label>Page theme preset</label>
            <div className="theme-swatch-grid">
              {THEME_OPTIONS.map((th) => (
                <button
                  key={th.id}
                  type="button"
                  className={`theme-swatch-btn ${themePreset === th.id ? "active" : ""}`}
                  onClick={() => setThemePreset(th.id)}
                >
                  <span className={`theme-swatch-dot swatch-${th.id}`} aria-hidden="true" />
                  <span>{th.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="card-recess" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: "0.84rem", fontWeight: 600 }}>Custom banner image (optional, supports Ctrl+V)</span>
              {bannerImage && (
                <button type="button" className="ghost" onClick={() => setBannerImage("")}>
                  Remove image
                </button>
              )}
            </div>
            <input type="file" accept="image/*" onChange={handleBannerUpload} />
          </div>

          {(mode === "Bundle" || mode === "Battlepass") && (
            <div className="field-group">
              <label>Worth buying note (optional, included in Copy All)</label>
              <input
                type="text"
                value={worthNote}
                onChange={(e) => setWorthNote(e.target.value)}
                placeholder="e.g. Strong meta pick for duels and arcade"
              />
            </div>
          )}

          {(() => {
            const safePreviewBanner = sanitizeImageUrl(bannerImage, true);
            return (
          <div>
            <div className="muted" style={{ marginBottom: 8 }}>Banner preview</div>
            <div
              className={`christmas-banner ${!safePreviewBanner ? `banner-preset-${themePreset}` : ""}`}
              style={{
                ...(safePreviewBanner ? { backgroundImage: `url("${safePreviewBanner}")` } : {}),
                marginBottom: 0,
                cursor: "default"
              }}
            >
              <div className="christmas-banner-content">
                <div className="christmas-banner-title">
                  <span>{name.trim() || `${mode} Name`}</span>
                  <span className={`mode-badge ${previewModeClass}`}>{mode}</span>
                </div>
                <div className="christmas-banner-sub">
                  {subtitle.trim() || `Dedicated ${mode} page styled with ${THEME_OPTIONS.find((t) => t.id === themePreset)?.label}.`}
                </div>
              </div>
            </div>
          </div>
            );
          })()}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="primary">
              {editingPage ? "Save changes" : `Create ${mode} page`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
