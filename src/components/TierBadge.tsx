"use client";

import { DEFAULT_TIER_COLORS } from "@/lib/engine";

interface TierBadgeProps {
  tier?: string | null;
  mini?: boolean;
  tierColors?: Record<string, string>;
}

export function TierBadge({ tier, mini = false, tierColors }: TierBadgeProps) {
  const t = tier || "-";
  const bg = (tierColors && tierColors[t]) || (DEFAULT_TIER_COLORS as Record<string, string>)[t] || "#4b5563";
  const isWtf = t === "WTF" || t === "WTF+";
  return (
    <span className={`tier-badge ${mini ? "mini" : ""} ${isWtf ? "tier-wtf" : ""}`} style={{ background: bg }}>
      {t}
    </span>
  );
}
