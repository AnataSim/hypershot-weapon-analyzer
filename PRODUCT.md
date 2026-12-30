# Hypershot Weapon Analyzer

## Product Purpose
Web application for Roblox Hypershot players and weapon analysts to input weapon statistics (manually, via screenshot OCR, paste text, or JSON), score each stat per sub-loadout, simulate 200 HP TTK with Fire Mode rhythm (Auto, Semi, Burst) and Traits (Fly Swatter, Vampire), and rank weapons from F to WTF+ with Perfection Tier (1-100%).

## Surface Mode
**Operate** — An analytical tool where players scan rankings, compare stats side-by-side, inspect 10-shot spread curves, and copy formatted Event 101 Analyze blocks.

## Core User Tasks
- Filter and browse weapons across Loadout (`All`, `Primary`, `Secondary`) and Sub-Loadout (`Rifle`, `SMG`, `Shotgun`, `Sniper`, `Misc`, `Pistol`, `Automatic`).
- Toggle active Traits (`Fly Swatter I-III`, `Vampire I-III`) for live recalculation.
- Switch into the seasonal **Christmas Event** pixel-art winter theme and filter/add winter weapons.
- Add weapons via gated Fire Mode form + Python RapidOCR/ML screenshot reader + automatic hsvalues.com weapon photo lookup + Obtainable source.
- Inspect 10-bar spread charts, compare 2-3 weapons, view image-only tier lists, calibrate thresholds/weights, and copy single or all weapons to clipboard.
