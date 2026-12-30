"""
Skrip bantu untuk mempelajari data senjata Hypershot dari file JSON hasil export
dan menghasilkan rekomendasi threshold per Sub-Loadout beserta laporan konflik.
Pemakaian: python learn_thresholds.py hypershot-weapons.json
"""

import json
import statistics
import sys
from pathlib import Path

TIER_ANCHORS = {
    "F": 5.0,
    "E": 15.0,
    "D": 25.0,
    "C": 36.0,
    "AVERAGE": 36.0,
    "B": 48.0,
    "A": 60.0,
    "S": 71.0,
    "SS": 80.5,
    "SS+": 88.5,
    "WTF": 94.5,
    "WTF+": 98.5,
}

ANCHOR_SCORES = [5.0, 25.0, 36.0, 48.0, 60.0, 71.0, 80.5, 88.5, 94.5, 98.5]
STAT_KEYS = ["dps", "body", "hs", "rps", "ammo", "spread", "half"]


def tier_to_score(tier_str: str | None) -> float | None:
    if not tier_str:
        return None
    clean = tier_str.strip().upper()
    if clean in TIER_ANCHORS:
        return TIER_ANCHORS[clean]
    if clean.endswith("+") and clean[:-1] in TIER_ANCHORS:
        return TIER_ANCHORS[clean[:-1]] + 3.0
    if clean.endswith("-") and clean[:-1] in TIER_ANCHORS:
        return TIER_ANCHORS[clean[:-1]] - 3.0
    return None


def effective_spread(spread_val) -> float | None:
    if isinstance(spread_val, list) and len(spread_val) == 10:
        avg_v = sum(spread_val) / 10.0
        max_v = max(spread_val)
        return 0.65 * avg_v + 0.35 * max_v
    if isinstance(spread_val, (int, float)):
        return float(spread_val)
    return None


def analyze_dataset(weapons: list[dict]) -> dict:
    grouped: dict[str, list[dict]] = {}
    for w in weapons:
        key = f"{w.get('loadout', 'Primary')}:{w.get('subloadout', 'Rifle')}"
        grouped.setdefault(key, []).append(w)

    report = {}
    for key, items in grouped.items():
        conflicts = {}
        samples = {}
        for stat in STAT_KEYS:
            pts = []
            for w in items:
                score = tier_to_score(w.get("manualTier") or w.get("reviewerTier"))
                if score is None:
                    continue
                val = effective_spread(w.get("spread")) if stat == "spread" else (w.get("stats") or {}).get(stat)
                if isinstance(val, (int, float)):
                    pts.append((float(val), score, w.get("name", "")))

            stat_conflicts = []
            for i in range(len(pts)):
                for j in range(i + 1, len(pts)):
                    v1, s1, n1 = pts[i]
                    v2, s2, n2 = pts[j]
                    denom = max(abs(v1), abs(v2), 1.0)
                    if abs(v1 - v2) / denom < 0.06 and abs(s1 - s2) >= 14.0:
                        stat_conflicts.append(f"{n1} ({v1}) vs {n2} ({v2})")
            if stat_conflicts:
                conflicts[stat] = stat_conflicts

            if pts:
                anchor_vals = {}
                for anchor in ANCHOR_SCORES:
                    near = [v for (v, s, _) in pts if abs(s - anchor) <= 8.0]
                    if near:
                        anchor_vals[str(anchor)] = round(statistics.median(near), 3)
                samples[stat] = anchor_vals

        report[key] = {
            "weapon_count": len(items),
            "median_clusters": samples,
            "conflicts": conflicts,
        }
    return report


def main() -> None:
    if len(sys.argv) < 2:
        print("Pemakaian: python learn_thresholds.py <path-ke-hypershot-weapons.json>")
        sys.exit(1)

    path = Path(sys.argv[1])
    data = json.loads(path.read_text(encoding="utf-8"))
    weapons = data["weapons"] if isinstance(data, dict) and "weapons" in data else data
    report = analyze_dataset(weapons)
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
