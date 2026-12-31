"use client";

import { useState } from "react";
import { STAT_LABELS, StudComparisonResult } from "@/lib/engine";

export interface ChartWeaponItem {
  id: string;
  name: string;
  loadout: string;
  subloadout: string;
  finalScore: number;
  displayTier: string;
  displayPerfection: number;
  spreadBars: number[] | null;
  spreadEffective: number | null;
  ttkAvg: number | null;
  ttkTier: string | null;
  statResults: Record<string, { value: number | null; score: number | null; tier: string | null; perfection: number | null }>;
}

const RADAR_AXES = ["dps", "body", "hs", "rps", "ammo", "spread"] as const;
const SERIES_COLORS = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];
const SERIES_FILLS = ["var(--series-1-fill)", "var(--series-2-fill)", "var(--series-3-fill)"];

function polarPoint(cx: number, cy: number, radius: number, index: number, total: number) {
  const angle = -Math.PI / 2 + (index * 2 * Math.PI) / total;
  return {
    x: cx + radius * Math.cos(angle),
    y: cy + radius * Math.sin(angle)
  };
}

export function WeaponRadarChart({
  weapons,
  title = "6-Stat Radar Profile (Score 0-100)"
}: {
  weapons: ChartWeaponItem[];
  title?: string;
}) {
  const [focusedIdx, setFocusedIdx] = useState<number | null>(null);
  const [hoveredAxis, setHoveredAxis] = useState<number | null>(null);

  const cx = 160;
  const cy = 148;
  const maxR = 104;
  const rings = [25, 50, 75, 100];

  const activeAxisKey = hoveredAxis !== null ? RADAR_AXES[hoveredAxis] : null;

  return (
    <div className="viz-card">
      <div className="viz-head">
        <span className="viz-title">{title}</span>
        {weapons.length > 1 && (
          <div className="viz-legend">
            {weapons.map((w, idx) => (
              <button
                key={w.id}
                type="button"
                className={`viz-legend-item ${focusedIdx === idx ? "is-focus" : ""}`}
                onMouseEnter={() => setFocusedIdx(idx)}
                onMouseLeave={() => setFocusedIdx(null)}
                onClick={() => setFocusedIdx((cur) => (cur === idx ? null : idx))}
              >
                <span className="viz-dot" style={{ background: SERIES_COLORS[idx % 3] }} />
                <span>{w.name}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="viz-radar-wrap">
        <svg viewBox="0 0 320 296" className="viz-radar-svg" role="img" aria-label={title}>
          {rings.map((ring) => {
            const r = (ring / 100) * maxR;
            const pts = RADAR_AXES.map((_, i) => {
              const p = polarPoint(cx, cy, r, i, RADAR_AXES.length);
              return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
            }).join(" ");
            return <polygon key={ring} points={pts} className="radar-ring" />;
          })}

          {RADAR_AXES.map((axis, i) => {
            const end = polarPoint(cx, cy, maxR, i, RADAR_AXES.length);
            const lbl = polarPoint(cx, cy, maxR + 22, i, RADAR_AXES.length);
            const isHover = hoveredAxis === i;
            return (
              <g key={axis}>
                <line
                  x1={cx}
                  y1={cy}
                  x2={end.x}
                  y2={end.y}
                  className={isHover ? "radar-axis active" : "radar-axis"}
                />
                <text
                  x={lbl.x}
                  y={lbl.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className={isHover ? "radar-label active" : "radar-label"}
                  onMouseEnter={() => setHoveredAxis(i)}
                  onMouseLeave={() => setHoveredAxis(null)}
                  onClick={() => setHoveredAxis((cur) => (cur === i ? null : i))}
                >
                  {(STAT_LABELS as Record<string, string>)[axis]}
                </text>
              </g>
            );
          })}

          {weapons.map((w, wIdx) => {
            const pts = RADAR_AXES.map((axis, i) => {
              const score = w.statResults[axis]?.score ?? 0;
              const r = (Math.max(4, Math.min(100, score)) / 100) * maxR;
              return polarPoint(cx, cy, r, i, RADAR_AXES.length);
            });
            const poly = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
            const dimmed = focusedIdx !== null && focusedIdx !== wIdx;
            return (
              <g
                key={w.id}
                style={{ opacity: dimmed ? 0.2 : 1, transition: "opacity 0.18s ease" }}
              >
                <polygon
                  points={poly}
                  fill={SERIES_FILLS[wIdx % 3]}
                  stroke={SERIES_COLORS[wIdx % 3]}
                  strokeWidth={focusedIdx === wIdx ? 2.6 : 2}
                  strokeLinejoin="round"
                />
                {pts.map((p, i) => (
                  <circle
                    key={i}
                    cx={p.x}
                    cy={p.y}
                    r={hoveredAxis === i ? 5 : 3.4}
                    fill={SERIES_COLORS[wIdx % 3]}
                    className="radar-vertex"
                    onMouseEnter={() => setHoveredAxis(i)}
                    onMouseLeave={() => setHoveredAxis(null)}
                    onClick={() => setHoveredAxis((cur) => (cur === i ? null : i))}
                  />
                ))}
              </g>
            );
          })}
        </svg>

        <div className="viz-axis-readout">
          {activeAxisKey ? (
            <>
              <span className="viz-readout-label">
                {(STAT_LABELS as Record<string, string>)[activeAxisKey]}
              </span>
              <div className="viz-readout-list">
                {weapons.map((w, idx) => {
                  const st = w.statResults[activeAxisKey];
                  return (
                    <span key={w.id} className="viz-readout-chip">
                      <span className="viz-dot" style={{ background: SERIES_COLORS[idx % 3] }} />
                      <span>{w.name}:</span>
                      <strong>
                        {st && st.value !== null
                          ? `${activeAxisKey === "ammo" && st.value === -1 ? "INF" : st.value} (${st.tier}, ${Math.round(st.score ?? 0)})`
                          : "-"}
                      </strong>
                    </span>
                  );
                })}
              </div>
            </>
          ) : (
            <span className="muted">Tap or hover any vertex or axis label to inspect stat scores.</span>
          )}
        </div>
      </div>
    </div>
  );
}

export function CompareSpreadLineChart({ weapons }: { weapons: ChartWeaponItem[] }) {
  const [hoverShot, setHoverShot] = useState<number | null>(null);
  const [focusedIdx, setFocusedIdx] = useState<number | null>(null);

  const wSvg = 460;
  const hSvg = 232;
  const padL = 34;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const plotW = wSvg - padL - padR;
  const plotH = hSvg - padT - padB;

  const xOf = (shotIdx: number) => padL + (shotIdx / 9) * plotW;
  const yOf = (val: number) => padT + (1 - Math.max(0, Math.min(8, val)) / 8) * plotH;

  const yTicks = [0, 2, 4, 6, 8];

  const getBarsFor = (w: ChartWeaponItem): number[] | null => {
    if (w.spreadBars && w.spreadBars.length === 10) return w.spreadBars;
    if (w.spreadEffective !== null) return Array(10).fill(w.spreadEffective);
    return null;
  };

  return (
    <div className="viz-card">
      <div className="viz-head">
        <span className="viz-title">10-Shot Spread Curve (Scale 0-8)</span>
        <div className="viz-legend">
          {weapons.map((w, idx) => (
            <button
              key={w.id}
              type="button"
              className={`viz-legend-item ${focusedIdx === idx ? "is-focus" : ""}`}
              onMouseEnter={() => setFocusedIdx(idx)}
              onMouseLeave={() => setFocusedIdx(null)}
              onClick={() => setFocusedIdx((cur) => (cur === idx ? null : idx))}
            >
              <span className="viz-dot" style={{ background: SERIES_COLORS[idx % 3] }} />
              <span>{w.name}</span>
            </button>
          ))}
        </div>
      </div>

      <svg
        viewBox={`0 0 ${wSvg} ${hSvg}`}
        className="viz-line-svg"
        role="img"
        aria-label="10-shot spread curve comparison"
        onMouseLeave={() => setHoverShot(null)}
      >
        {yTicks.map((tick) => {
          const y = yOf(tick);
          return (
            <g key={tick}>
              <line x1={padL} y1={y} x2={wSvg - padR} y2={y} className="line-grid" />
              <text x={padL - 8} y={y} textAnchor="end" dominantBaseline="central" className="line-tick">
                {tick}
              </text>
            </g>
          );
        })}

        {Array.from({ length: 10 }, (_, i) => {
          const x = xOf(i);
          return (
            <g key={i}>
              <text x={x} y={hSvg - 10} textAnchor="middle" className={hoverShot === i ? "line-tick active" : "line-tick"}>
                {i + 1}
              </text>
              <rect
                x={x - plotW / 18}
                y={padT}
                width={plotW / 9}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoverShot(i)}
                onClick={() => setHoverShot((cur) => (cur === i ? null : i))}
              />
            </g>
          );
        })}

        {hoverShot !== null && (
          <line
            x1={xOf(hoverShot)}
            y1={padT}
            x2={xOf(hoverShot)}
            y2={padT + plotH}
            className="line-crosshair"
          />
        )}

        {weapons.map((w, wIdx) => {
          const bars = getBarsFor(w);
          if (!bars) return null;
          const pts = bars.map((v, i) => `${xOf(i).toFixed(1)},${yOf(v).toFixed(1)}`).join(" ");
          const dimmed = focusedIdx !== null && focusedIdx !== wIdx;
          return (
            <g
              key={w.id}
              style={{ opacity: dimmed ? 0.2 : 1, transition: "opacity 0.18s ease" }}
            >
              <polyline
                fill="none"
                stroke={SERIES_COLORS[wIdx % 3]}
                strokeWidth={focusedIdx === wIdx ? 3 : 2.2}
                strokeLinejoin="round"
                strokeLinecap="round"
                points={pts}
              />
              {bars.map((v, i) => (
                <circle
                  key={i}
                  cx={xOf(i)}
                  cy={yOf(v)}
                  r={hoverShot === i ? 4.8 : 2.8}
                  fill={SERIES_COLORS[wIdx % 3]}
                  style={{ pointerEvents: "none" }}
                />
              ))}
            </g>
          );
        })}
      </svg>

      <div className="viz-axis-readout">
        {hoverShot !== null ? (
          <>
            <span className="viz-readout-label">Bar {hoverShot + 1} ({(hoverShot + 1) * 10}% ammo)</span>
            <div className="viz-readout-list">
              {weapons.map((w, idx) => {
                const bars = getBarsFor(w);
                return (
                  <span key={w.id} className="viz-readout-chip">
                    <span className="viz-dot" style={{ background: SERIES_COLORS[idx % 3] }} />
                    <span>{w.name}:</span>
                    <strong>{bars ? bars[hoverShot] : "-"}</strong>
                  </span>
                );
              })}
            </div>
          </>
        ) : (
          <span className="muted">Tap or move across the chart (Bars 1 to 10) to compare per-shot spread.</span>
        )}
      </div>
    </div>
  );
}

export function StudFalloffCompareChart({
  studComparison
}: {
  studComparison: StudComparisonResult;
}) {
  const [metric, setMetric] = useState<"dps" | "damagePct" | "ttkAvg">("dps");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [focusedSlot, setFocusedSlot] = useState<number | null>(null);

  const checkpoints = studComparison.checkpoints || [0, 20, 40, 50, 60, 80, 100, 120, 150];
  const series = studComparison.series || [];

  const wSvg = 460;
  const hSvg = 236;
  const padL = 42;
  const padR = 16;
  const padT = 18;
  const padB = 32;
  const plotW = wSvg - padL - padR;
  const plotH = hSvg - padT - padB;

  const maxStud = Math.max(...checkpoints, 150);

  const allValues: number[] = [];
  for (const s of series) {
    for (const pt of s.samples) {
      const v = pt[metric];
      if (typeof v === "number" && Number.isFinite(v)) {
        allValues.push(v);
      }
    }
  }
  const rawMax = allValues.length > 0 ? Math.max(...allValues) : 100;
  const yMax =
    metric === "damagePct"
      ? 100
      : metric === "ttkAvg"
        ? Math.max(0.2, Number((rawMax * 1.15).toFixed(2)))
        : Math.max(100, Math.ceil((rawMax * 1.08) / 50) * 50);

  const xOf = (studs: number) => padL + (Math.max(0, Math.min(maxStud, studs)) / maxStud) * plotW;
  const yOf = (val: number) => padT + (1 - Math.max(0, Math.min(yMax, val)) / yMax) * plotH;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) =>
    metric === "ttkAvg" ? Number((yMax * f).toFixed(2)) : Math.round(yMax * f)
  );

  return (
    <div className="viz-card">
      <div className="viz-head">
        <span className="viz-title">Stud Distance &amp; Falloff Curve (0-150 Studs)</span>
        <div className="quick-chips">
          {(
            [
              ["dps", "Effective DPS"],
              ["damagePct", "Damage %"],
              ["ttkAvg", "200HP TTK (s)"]
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={`quick-chip ${metric === k ? "active" : ""}`}
              onClick={() => setMetric(k)}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      <div className="viz-legend" style={{ marginBottom: 8 }}>
        {series.map((s) => (
          <button
            key={s.slotIdx}
            type="button"
            className={`viz-legend-item ${focusedSlot === s.slotIdx ? "is-focus" : ""}`}
            onMouseEnter={() => setFocusedSlot(s.slotIdx)}
            onMouseLeave={() => setFocusedSlot(null)}
            onClick={() => setFocusedSlot((cur) => (cur === s.slotIdx ? null : s.slotIdx))}
          >
            <span className="viz-dot" style={{ background: SERIES_COLORS[s.slotIdx % 3] }} />
            <span>
              {s.displayName}{" "}
              {s.hasStudFalloff ? `(${s.startStuds}->${s.endStuds}st, ${s.minDamagePct}%)` : "(No falloff)"}
            </span>
          </button>
        ))}
      </div>

      <svg
        viewBox={`0 0 ${wSvg} ${hSvg}`}
        className="viz-line-svg"
        role="img"
        aria-label="Stud distance and damage falloff comparison chart"
        onMouseLeave={() => setHoverIdx(null)}
      >
        {yTicks.map((tick, idx) => {
          const y = yOf(tick);
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={wSvg - padR} y2={y} className="line-grid" />
              <text x={padL - 8} y={y} textAnchor="end" dominantBaseline="central" className="line-tick">
                {metric === "damagePct" ? `${tick}%` : metric === "ttkAvg" ? `${tick}s` : tick}
              </text>
            </g>
          );
        })}

        {checkpoints.map((st, i) => {
          const x = xOf(st);
          const prev = i > 0 ? xOf(checkpoints[i - 1]) : padL;
          const next = i < checkpoints.length - 1 ? xOf(checkpoints[i + 1]) : wSvg - padR;
          const hitX = i === 0 ? padL : (prev + x) / 2;
          const hitW = (i === checkpoints.length - 1 ? wSvg - padR : (x + next) / 2) - hitX;
          return (
            <g key={st}>
              <text x={x} y={hSvg - 10} textAnchor="middle" className={hoverIdx === i ? "line-tick active" : "line-tick"}>
                {st}st
              </text>
              <rect
                x={hitX}
                y={padT}
                width={Math.max(8, hitW)}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoverIdx(i)}
                onClick={() => setHoverIdx((cur) => (cur === i ? null : i))}
              />
            </g>
          );
        })}

        {hoverIdx !== null && checkpoints[hoverIdx] !== undefined && (
          <line
            x1={xOf(checkpoints[hoverIdx])}
            y1={padT}
            x2={xOf(checkpoints[hoverIdx])}
            y2={padT + plotH}
            className="line-crosshair"
          />
        )}

        {series.map((s) => {
          const validPts = s.samples.filter((pt) => typeof pt[metric] === "number");
          if (validPts.length === 0) return null;
          const polyPts = validPts
            .map((pt) => `${xOf(pt.studs).toFixed(1)},${yOf(Number(pt[metric])).toFixed(1)}`)
            .join(" ");
          const dimmed = focusedSlot !== null && focusedSlot !== s.slotIdx;
          const color = SERIES_COLORS[s.slotIdx % 3];
          return (
            <g
              key={s.slotIdx}
              style={{ opacity: dimmed ? 0.22 : 1, transition: "opacity 0.18s ease" }}
            >
              <polyline
                fill="none"
                stroke={color}
                strokeWidth={focusedSlot === s.slotIdx ? 3 : 2.3}
                strokeLinejoin="round"
                strokeLinecap="round"
                points={polyPts}
              />
              {validPts.map((pt, pIdx) => (
                <circle
                  key={pIdx}
                  cx={xOf(pt.studs)}
                  cy={yOf(Number(pt[metric]))}
                  r={hoverIdx !== null && checkpoints[hoverIdx] === pt.studs ? 4.8 : 2.8}
                  fill={color}
                  style={{ pointerEvents: "none" }}
                />
              ))}
            </g>
          );
        })}
      </svg>

      <div className="viz-axis-readout">
        {hoverIdx !== null && checkpoints[hoverIdx] !== undefined ? (
          <>
            <span className="viz-readout-label">At {checkpoints[hoverIdx]} studs</span>
            <div className="viz-readout-list">
              {series.map((s) => {
                const pt = s.samples[hoverIdx];
                return (
                  <span key={s.slotIdx} className="viz-readout-chip">
                    <span className="viz-dot" style={{ background: SERIES_COLORS[s.slotIdx % 3] }} />
                    <span>{s.displayName}:</span>
                    <strong>
                      {pt
                        ? metric === "damagePct"
                          ? `${pt.damagePct}%`
                          : metric === "ttkAvg"
                            ? pt.ttkAvg != null
                              ? `${pt.ttkAvg}s`
                              : "-"
                            : `${pt.dps ?? "-"} DPS (${pt.damagePct}%)`
                        : "-"}
                    </strong>
                  </span>
                );
              })}
            </div>
          </>
        ) : (
          <span className="muted">
            {studComparison.crossoverNote ||
              "Tap or hover across 0 to 150 studs to inspect effective DPS, retained damage %, and 200 HP TTK drop-off."}
          </span>
        )}
      </div>
    </div>
  );
}
