"use client";

import { useState, useMemo, useRef } from "react";
import { resolveCleanWeaponImageSrc } from "@/lib/safeUrl";
import type { WeaponData } from "./InputModal";

function getInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");
}

function SearchSvg() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function ClearSvg({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6" y1="6" x2="18" y2="18" />
    </svg>
  );
}

function PlusSvg() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

interface CompareLogoPickerProps {
  weapons: WeaponData[];
  compareIds: string[];
  onChangeCompareIds: (next: string[]) => void;
}

export function CompareLogoPicker({
  weapons,
  compareIds,
  onChangeCompareIds
}: CompareLogoPickerProps) {
  const [query, setQuery] = useState("");
  const [activeSlot, setActiveSlot] = useState<number>(() => {
    const empty = compareIds.findIndex((id) => !id);
    return empty >= 0 ? empty : 0;
  });
  const searchRef = useRef<HTMLInputElement | null>(null);

  const filteredWeapons = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return weapons;
    return weapons.filter((w) =>
      `${w.name} ${w.loadout} ${w.subloadout} ${w.event || ""} ${w.obtainable || ""}`
        .toLowerCase()
        .includes(q)
    );
  }, [weapons, query]);

  const handleTileClick = (weaponId: string) => {
    const existingSlot = compareIds.indexOf(weaponId);
    if (existingSlot >= 0) {
      const next = [...compareIds];
      next[existingSlot] = "";
      onChangeCompareIds(next);
      setActiveSlot(existingSlot);
      return;
    }

    const next = [...compareIds];
    const target = activeSlot >= 0 && activeSlot <= 2 ? activeSlot : 0;
    next[target] = weaponId;
    onChangeCompareIds(next);

    const nextEmpty = next.findIndex((id) => !id);
    if (nextEmpty >= 0) {
      setActiveSlot(nextEmpty);
    } else {
      setActiveSlot((target + 1) % 3);
    }
  };

  const handleClearSlot = (e: React.MouseEvent, slotIdx: number) => {
    e.stopPropagation();
    const next = [...compareIds];
    next[slotIdx] = "";
    onChangeCompareIds(next);
    setActiveSlot(slotIdx);
  };

  return (
    <div className="logo-picker-shell">
      <div className="logo-picker-top">
        <div className="logo-slots-bar" role="group" aria-label="Comparison weapon slots">
          {[0, 1, 2].map((idx) => {
            const selected = weapons.find((w) => w.id === compareIds[idx]) || null;
            const isTarget = activeSlot === idx;
            const slotClass = `logo-slot slot-s${idx + 1} ${selected ? "filled" : "empty"} ${isTarget ? "targeted" : ""}`;
            return (
              <div
                key={idx}
                role="button"
                tabIndex={0}
                className={slotClass}
                aria-label={selected ? `Slot ${idx + 1}: ${selected.name}` : `Select slot ${idx + 1}`}
                onClick={() => {
                  setActiveSlot(idx);
                  searchRef.current?.focus();
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setActiveSlot(idx);
                    searchRef.current?.focus();
                  }
                }}
              >
                <span className={`logo-slot-num s${idx + 1}`}>{idx + 1}</span>
                {selected ? (
                  <>
                    {resolveCleanWeaponImageSrc(selected.imageUrl) ? (
                      <img src={resolveCleanWeaponImageSrc(selected.imageUrl)} alt={selected.name} className="logo-tile-img" />
                    ) : (
                      <span className="weapon-thumb-placeholder">{getInitials(selected.name)}</span>
                    )}
                    <button
                      type="button"
                      className="logo-slot-clear"
                      aria-label={`Clear slot ${idx + 1}`}
                      onClick={(e) => handleClearSlot(e, idx)}
                    >
                      <ClearSvg size={11} />
                    </button>
                    <span className="logo-hover-tip">{selected.name}</span>
                  </>
                ) : (
                  <span className="logo-slot-plus">
                    <PlusSvg />
                  </span>
                )}
              </div>
            );
          })}
        </div>

        <div className="logo-search-box">
          <span className="logo-search-icon">
            <SearchSvg />
          </span>
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search weapons..."
            aria-label="Search weapon logos"
          />
          {query && (
            <button
              type="button"
              className="logo-search-clear"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              <ClearSvg size={13} />
            </button>
          )}
        </div>
      </div>

      <div className="logo-arsenal-grid" role="listbox" aria-label="Weapon logo list">
        {filteredWeapons.length === 0 ? (
          <div className="muted" style={{ padding: "8px 4px" }}>
            No weapons matching &ldquo;{query}&rdquo;.
          </div>
        ) : (
          filteredWeapons.map((w) => {
            const slotIdx = compareIds.indexOf(w.id);
            const isPicked = slotIdx >= 0;
            const tileClass = `logo-tile ${w.rarity ? `rarity-frame rarity-${w.rarity.toLowerCase()}` : ""} ${isPicked ? `picked picked-s${slotIdx + 1}` : ""}`;
            return (
              <button
                key={w.id}
                type="button"
                role="option"
                aria-selected={isPicked}
                aria-label={w.name}
                className={tileClass}
                onClick={() => handleTileClick(w.id)}
              >
                {resolveCleanWeaponImageSrc(w.imageUrl) ? (
                  <img src={resolveCleanWeaponImageSrc(w.imageUrl)} alt={w.name} className="logo-tile-img" loading="lazy" />
                ) : (
                  <span className="weapon-thumb-placeholder">{getInitials(w.name)}</span>
                )}
                {isPicked && <span className={`logo-tile-badge s${slotIdx + 1}`}>{slotIdx + 1}</span>}
                <span className="logo-hover-tip">{w.name}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

interface SingleWeaponLogoPickerProps {
  weapons: WeaponData[];
  selectedId: string;
  onSelect: (id: string) => void;
  actions?: React.ReactNode;
}

export function SingleWeaponLogoPicker({
  weapons,
  selectedId,
  onSelect,
  actions
}: SingleWeaponLogoPickerProps) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);

  const filteredWeapons = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return weapons;
    return weapons.filter((w) =>
      `${w.name} ${w.loadout} ${w.subloadout} ${w.event || ""} ${w.obtainable || ""}`
        .toLowerCase()
        .includes(q)
    );
  }, [weapons, query]);

  return (
    <div className="logo-picker-shell">
      <div className="logo-picker-top">
        <div className="logo-search-box">
          <span className="logo-search-icon">
            <SearchSvg />
          </span>
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search weapons..."
            aria-label="Search weapon logo to inspect"
          />
          {query && (
            <button
              type="button"
              className="logo-search-clear"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              <ClearSvg size={13} />
            </button>
          )}
        </div>
        {actions && <div className="logo-picker-actions">{actions}</div>}
      </div>

      <div className="logo-arsenal-grid" role="listbox" aria-label="Select weapon logo to inspect">
        {filteredWeapons.length === 0 ? (
          <div className="muted" style={{ padding: "8px 4px" }}>
            No weapons matching &ldquo;{query}&rdquo;.
          </div>
        ) : (
          filteredWeapons.map((w) => {
            const active = w.id === selectedId;
            return (
              <button
                key={w.id}
                type="button"
                role="option"
                aria-selected={active}
                aria-label={w.name}
                className={`logo-tile ${w.rarity ? `rarity-frame rarity-${w.rarity.toLowerCase()}` : ""} ${active ? "picked picked-s1" : ""}`}
                onClick={() => onSelect(w.id)}
              >
                {resolveCleanWeaponImageSrc(w.imageUrl) ? (
                  <img src={resolveCleanWeaponImageSrc(w.imageUrl)} alt={w.name} className="logo-tile-img" loading="lazy" />
                ) : (
                  <span className="weapon-thumb-placeholder">{getInitials(w.name)}</span>
                )}
                <span className="logo-hover-tip">{w.name}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
