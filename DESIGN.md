# Design System - Hypershot Weapon Analyzer

Fused **Hallmark** (anti-slop Floor + Workbench macrostructure) and **Impeccable** (Operate mode precision + Craft Floor).

## Aesthetic Direction
Precision ballistic telemetry workbench. Zero nested card bloat, zero eyebrow kickers, zero tracked ALL-CAPS labels, zero decorative neon halos, zero Unicode icon substitutes, and GPU transform-only motion (`scaleX` / `scaleY` / `translateY` / `opacity`).

## Typography
- Primary & Display: `MiSans` (Xiaomi Sans) with `Inter` fallback via `--font-ui`.
- Numeric discipline: `font-variant-numeric: tabular-nums` on every stat, score, TTK, and spread figure.

## Token System
### Default Dark (Obsidian & Burnished Amber Gold)
- Surfaces: `--surface-0` (`#0b0e15`), `--surface-1` (`#111622`), `--surface-2` (`#171e2e`), `--surface-3` (`#1f293e`), `--surface-input` (`#090c13`)
- Inks: `--ink-1` (`#edf2fa`), `--ink-2` (`#b4c2d8`), `--ink-3` (`#8091ab`)
- Hairlines: `--rule` (`rgba(164, 184, 214, 0.14)`), `--rule-strong` (`rgba(164, 184, 214, 0.28)`)
- Accent: `--accent-1` (`#fef08a`), `--accent-2` (`#facc15`), `--accent-3` (`#eab308`), `--accent-4` (`#a16207`)

### Christmas / Winter Event (Deep Ice Glacier & Aurora Night)
- Re-derived tokens inside `.armory-layout.theme-christmas` backed by pixel-art `/winter-bg.png` (frozen glacier lake, spruce trees, aurora borealis).
- Surfaces: `--surface-0` (`#04101f`), translucent glacier slate `--surface-1` (`rgba(7, 22, 42, 0.84)`)
- Accent: Glacier cyan `--accent-2` (`#38bdf8`) and `--accent-3` (`#0284c7`)

## Signature Move
**Ballistic Telemetry Strip** - Each weapon entry pairs its silhouette, unified tier & score meter, hairline-divided tabular stat ledger, and proportional 0-8 burnished-gold 10-shot spread chart directly readable at a glance.

## Motion & Browser Surfaces
- All progress meters and spread bars animate strictly via GPU `transform: scaleX(...)` and `transform: scaleY(...)`.
- Full `@media (prefers-reduced-motion: reduce)` support.
- Custom `::selection`, `caret-color`, `:focus-visible`, and themed scrollbars.
