"use client";

import { clamp } from "@/lib/engine";

export interface SpreadMetrics {
  bars: number[] | null;
  spreadAvg: number;
  spreadMax: number;
  capBar: number | null;
  effective: number;
  isSummary: boolean;
}

export function SpreadChart({ metrics }: { metrics: SpreadMetrics | null }) {
  if (!metrics) {
    return (
      <div className="spread-box">
        <div className="muted">No spread data entered yet.</div>
      </div>
    );
  }

  if (metrics.isSummary || !metrics.bars) {
    return (
      <div className="spread-box">
        <div className="spread-header">
          <span className="spread-title">Spread for each shot</span>
          <span className="tag warn">summary</span>
        </div>
        <div className="spread-summary">
          <span className="spread-metric-pill">
            Average<strong>{metrics.spreadAvg}</strong>
          </span>
          <span className="spread-metric-pill">
            Max<strong>{metrics.spreadMax}</strong>
          </span>
          <span className="spread-metric-pill">
            Effective (65/35)<strong>{metrics.effective}</strong>
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="spread-box">
      <div className="spread-header">
        <span className="spread-title">Spread for each shot</span>
        <span className="muted">Scale 0 to 8 (each bar = 10% ammo)</span>
      </div>
      <div className="spread-stage">
        <div className="spread-bars">
          {metrics.bars.map((val, idx) => {
            const ratio = clamp(Number(val) / 8, 0, 1);
            const scaled = Math.max(0.025, ratio);
            const labelShift = Math.round((1 - scaled) * 144);
            const isCap = metrics.capBar === idx + 1;
            return (
              <div
                className={`spread-col ${isCap ? "is-cap" : ""}`}
                key={idx}
                title={`Bar ${idx + 1} (${(idx + 1) * 10}% ammo): ${val}${isCap ? ", cap point" : ""}`}
              >
                <div className="spread-bar-track">
                  <span className="spread-val" style={{ transform: `translateY(${labelShift}px)` }}>{val}</span>
                  <div className="spread-bar-shell">
                    <div
                      className="spread-bar"
                      style={{ transform: `scaleY(${scaled})` }}
                    />
                  </div>
                </div>
                <span className="spread-idx">{idx + 1}</span>
              </div>
            );
          })}
        </div>
      </div>
      <div className="spread-summary">
        <span className="spread-metric-pill">
          spreadAvg<strong>{metrics.spreadAvg}</strong>
        </span>
        <span className="spread-metric-pill">
          spreadMax<strong>{metrics.spreadMax}</strong>
        </span>
        <span className="spread-metric-pill">
          capBar<strong>bar {metrics.capBar}</strong>
        </span>
        <span className="spread-metric-pill">
          Effective (65/35)<strong>{metrics.effective}</strong>
        </span>
      </div>
    </div>
  );
}
