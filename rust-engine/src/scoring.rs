use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

use crate::archetype::{archetype_key, find_archetype, normalize_rarity, resolve_misc_subtype, ArchetypeDef};
use crate::constants::{
    default_thresholds_for, default_weights_for, fly_swatter_rate, tier_range, vampire_rate,
    STAT_KEYS, THRESHOLD_SCORES, TIERS, TTK_THRESHOLDS,
};

pub const INFINITE_AMMO: f64 = -1.0;

pub fn is_infinite_ammo(val: Option<f64>) -> bool {
    val.is_some_and(|x| (x - INFINITE_AMMO).abs() < 1e-6)
}

pub fn clamp(val: f64, min: f64, max: f64) -> f64 {
    val.max(min).min(max)
}

pub fn round_dec(val: f64, places: i32) -> f64 {
    let factor = 10_f64.powi(places);
    (val * factor).round() / factor
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpreadMetrics {
    pub bars: Option<Vec<f64>>,
    pub spread_avg: f64,
    pub spread_max: f64,
    pub cap_bar: Option<usize>,
    pub effective: f64,
    pub is_summary: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatEval {
    pub value: Option<f64>,
    pub score: Option<f64>,
    pub tier: Option<String>,
    pub perfection: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtkSimResult {
    pub shots_body: i64,
    pub shots_head: i64,
    pub ttk_body: f64,
    pub ttk_head: f64,
    pub ttk_avg: f64,
    pub ttk_score: f64,
    pub ttk_tier: String,
    pub ttk_perfection: i64,
    pub ttk_bonus: f64,
    /// Seconds of spin-up before the first shot (minigun). 0 for others.
    #[serde(default)]
    pub spin_up: f64,
    /// TTK from a cold trigger pull, spin-up included.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cold_ttk: Option<f64>,
    /// Short explanation of how the archetype changed the simulation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mechanic_note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VampireHealResult {
    pub level: u8,
    pub rate_pct: i64,
    pub heal_body: Option<f64>,
    pub heal_head: Option<f64>,
    pub heal_per_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatSetEval {
    pub stat_results: BTreeMap<String, StatEval>,
    pub ttk_sim: Option<TtkSimResult>,
    pub score: f64,
    pub tier: String,
    pub perfection: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TraitsInput {
    #[serde(default)]
    pub fly_swatter: u8,
    #[serde(default)]
    pub vampire: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SettingsInput {
    #[serde(default)]
    pub thresholds: BTreeMap<String, BTreeMap<String, Vec<f64>>>,
    #[serde(default)]
    pub weights: BTreeMap<String, BTreeMap<String, f64>>,
    #[serde(default)]
    pub half_direction: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalibrationResult {
    pub thresholds: BTreeMap<String, Vec<f64>>,
    pub conflicts: BTreeMap<String, bool>,
}

pub fn sub_key(loadout: &str, subloadout: &str) -> String {
    format!("{}:{}", loadout, subloadout)
}

pub fn json_to_opt_f64(val: Option<&Value>) -> Option<f64> {
    match val {
        Some(Value::Number(n)) => n.as_f64().filter(|x| x.is_finite()),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                trimmed.replace(',', ".").parse::<f64>().ok().filter(|x| x.is_finite())
            }
        }
        _ => None,
    }
}

pub fn compute_spread_metrics_value(spread_val: Option<&Value>) -> Option<SpreadMetrics> {
    match spread_val {
        Some(Value::Array(arr)) if arr.len() == 10 => {
            let mut bars = Vec::with_capacity(10);
            for item in arr {
                let n = json_to_opt_f64(Some(item))?;
                bars.push(n);
            }
            let sum: f64 = bars.iter().sum();
            let spread_avg = sum / 10.0;
            let spread_max = bars.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
            let mut cap_bar = 10usize;
            for i in 0..10 {
                let mut stops = true;
                for j in (i + 1)..10 {
                    if bars[j] > bars[i] + 1e-6 {
                        stops = false;
                        break;
                    }
                }
                if stops && bars[i] >= spread_max - 1e-6 {
                    cap_bar = i + 1;
                    break;
                }
            }
            let effective = 0.65 * spread_avg + 0.35 * spread_max;
            Some(SpreadMetrics {
                bars: Some(bars),
                spread_avg: round_dec(spread_avg, 3),
                spread_max: round_dec(spread_max, 3),
                cap_bar: Some(cap_bar),
                effective: round_dec(effective, 3),
                is_summary: false,
            })
        }
        Some(Value::Number(n)) => {
            let val = n.as_f64().filter(|x| x.is_finite())?;
            Some(SpreadMetrics {
                bars: None,
                spread_avg: val,
                spread_max: val,
                cap_bar: None,
                effective: val,
                is_summary: true,
            })
        }
        _ => None,
    }
}

pub fn score_stat(value: Option<f64>, threshold_values: &[f64], lower_is_better: bool) -> Option<f64> {
    let x = value.filter(|v| v.is_finite())?;
    if threshold_values.len() < THRESHOLD_SCORES.len() {
        return Some(50.0);
    }

    if lower_is_better {
        let v0 = threshold_values[0];
        let v1 = threshold_values[1];
        let vlast = threshold_values[THRESHOLD_SCORES.len() - 1];
        if x >= v0 {
            let span = v1 - v0;
            if span.abs() < 1e-9 {
                return Some(THRESHOLD_SCORES[0]);
            }
            let extra = THRESHOLD_SCORES[0] + ((x - v0) / span) * (THRESHOLD_SCORES[1] - THRESHOLD_SCORES[0]);
            return Some(clamp(extra, 0.0, 100.0));
        }
        if x <= vlast {
            return Some(100.0);
        }
        for i in 0..(THRESHOLD_SCORES.len() - 1) {
            let av = threshold_values[i];
            let bv = threshold_values[i + 1];
            if x <= av && x >= bv {
                let denom = bv - av;
                if denom.abs() < 1e-9 {
                    return Some(THRESHOLD_SCORES[i + 1]);
                }
                let t = (x - av) / denom;
                return Some(clamp(
                    THRESHOLD_SCORES[i] + t * (THRESHOLD_SCORES[i + 1] - THRESHOLD_SCORES[i]),
                    0.0,
                    100.0,
                ));
            }
        }
    } else {
        let v0 = threshold_values[0];
        let last_idx = THRESHOLD_SCORES.len() - 1;
        let vlast = threshold_values[last_idx];
        let vprev = threshold_values[last_idx - 1];
        if x <= v0 {
            if v0 <= 0.0 {
                return Some(0.0);
            }
            let ratio = x / v0;
            return Some(clamp(ratio * THRESHOLD_SCORES[0], 0.0, 100.0));
        }
        if x >= vlast {
            let span = vlast - vprev;
            if span.abs() < 1e-9 {
                return Some(100.0);
            }
            let extra = THRESHOLD_SCORES[last_idx]
                + ((x - vlast) / span) * (THRESHOLD_SCORES[last_idx] - THRESHOLD_SCORES[last_idx - 1]);
            return Some(clamp(extra, 0.0, 100.0));
        }
        for i in 0..last_idx {
            let av = threshold_values[i];
            let bv = threshold_values[i + 1];
            if x >= av && x <= bv {
                let denom = bv - av;
                if denom.abs() < 1e-9 {
                    return Some(THRESHOLD_SCORES[i + 1]);
                }
                let t = (x - av) / denom;
                return Some(clamp(
                    THRESHOLD_SCORES[i] + t * (THRESHOLD_SCORES[i + 1] - THRESHOLD_SCORES[i]),
                    0.0,
                    100.0,
                ));
            }
        }
    }
    Some(50.0)
}

pub fn tier_from_score(score: f64) -> &'static str {
    let s = clamp(if score.is_finite() { score } else { 0.0 }, 0.0, 100.0);
    for tier in TIERS {
        if let Some((_, max)) = tier_range(tier) {
            if s < max || tier == "WTF+" {
                return tier;
            }
        }
    }
    "WTF+"
}

pub fn perfection_from_score(score: f64, tier: Option<&str>) -> i64 {
    let s = clamp(if score.is_finite() { score } else { 0.0 }, 0.0, 100.0);
    let t = tier.unwrap_or_else(|| tier_from_score(s));
    let (min, max) = tier_range(t).unwrap_or((30.0, 42.0));
    let raw = ((s - min) / (max - min)) * 100.0;
    clamp(raw.round(), 1.0, 100.0) as i64
}

pub fn parse_tier_to_approx_score(tier_str: &str) -> Option<f64> {
    let clean = tier_str.trim();
    if clean.is_empty() {
        return None;
    }
    if clean.eq_ignore_ascii_case("average") {
        return Some(36.0);
    }
    let upper = clean.to_ascii_uppercase();
    let (base, mod_ch) = if let Some((min, max)) = tier_range(&upper) {
        return Some((min + max) / 2.0);
    } else if upper.ends_with('+') || upper.ends_with('-') {
        let last = upper.chars().last()?;
        let head = upper[..upper.len() - 1].trim();
        (head, Some(last))
    } else {
        (upper.as_str(), None)
    };
    let (min, max) = tier_range(base)?;
    let mid = (min + max) / 2.0;
    let half_span = (max - min) * 0.3;
    match mod_ch {
        Some('+') => Some(mid + half_span),
        Some('-') => Some(mid - half_span),
        _ => Some(mid),
    }
}

pub fn simulate_ttk_200(stats: &BTreeMap<String, Option<f64>>, fire_mode: &str) -> Option<TtkSimResult> {
    simulate_ttk_200_ext(stats, fire_mode, None)
}

/// 200 HP kill simulation with archetype mechanics (spin-up, arrow draw,
/// shell-by-shell reload, raygun splash). `arch = None` is the classic sim.
pub fn simulate_ttk_200_ext(
    stats: &BTreeMap<String, Option<f64>>,
    fire_mode: &str,
    arch: Option<&ArchetypeDef>,
) -> Option<TtkSimResult> {
    let raw_body = stats.get("body").and_then(|v| *v)?;
    let rps = stats.get("rps").and_then(|v| *v)?;
    if raw_body <= 0.0 || rps <= 0.0 {
        return None;
    }
    let raw_hs = stats.get("hs").and_then(|v| *v).unwrap_or(0.0);
    let ammo = stats.get("ammo").and_then(|v| *v);

    // Raygun: every hit explodes for the same damage again.
    let splash = arch.map(|a| a.explosion_mult).unwrap_or(0.0);
    let body = raw_body * (1.0 + splash);
    let hs = if raw_hs > 0.0 { raw_hs + raw_body * splash } else { 0.0 };
    let per_shot_delay = arch.map(|a| a.per_shot_delay).unwrap_or(0.0);
    let shell_reload = arch.map(|a| a.shell_reload).unwrap_or(0.0);
    let ttk_scale = arch.map(|a| a.ttk_scale).unwrap_or(1.0).max(0.1);
    let spin_up = arch.map(|a| a.spin_up).unwrap_or(0.0);
    let spin_w = arch.map(|a| a.spin_up_weight).unwrap_or(0.0);

    let shots_body = (200.0 / body).ceil() as i64;
    let shots_head = if hs > 0.0 {
        (200.0 / hs).ceil() as i64
    } else {
        shots_body
    };

    let reload_penalty = |shots: i64| -> f64 {
        match ammo {
            // Shell-fed weapons load one shell at a time for every shot past the mag.
            Some(a) if a > 0.0 && shell_reload > 0.0 && (shots as f64) > a => {
                ((shots as f64) - a).max(0.0) * shell_reload
            }
            Some(a) if a > 0.0 && (shots as f64) > a => (((shots - 1) as f64) / a).floor() * 1.5,
            _ => 0.0,
        }
    };

    let time_for_shots = |shots: i64| -> f64 {
        if shots <= 1 {
            return 0.0;
        }
        let s_minus = (shots - 1) as f64;
        let draw = s_minus * per_shot_delay;
        if fire_mode == "Burst" {
            let fast_rps = rps * 2.0;
            let bursts_needed = ((shots - 1) / 3) as f64;
            let burst_cooldown = bursts_needed * 0.28;
            s_minus / fast_rps + burst_cooldown + reload_penalty(shots) + draw
        } else if fire_mode == "Semi" {
            s_minus / rps + s_minus * 0.03 + reload_penalty(shots) + draw
        } else {
            s_minus / rps + reload_penalty(shots) + draw
        }
    };

    let ttk_body = time_for_shots(shots_body);
    let ttk_head = time_for_shots(shots_head);
    let active_avg = 0.6 * ttk_body + 0.4 * ttk_head;
    // Only part of the spin-up is scored: in a real fight the barrel is often already turning.
    let ttk_avg = active_avg + spin_up * spin_w;
    let scored = ttk_avg / ttk_scale;

    let ttk_score = round_dec(score_stat(Some(scored), &TTK_THRESHOLDS, true).unwrap_or(0.0), 2);
    let ttk_tier = tier_from_score(ttk_score).to_string();
    let ttk_perfection = perfection_from_score(ttk_score, Some(&ttk_tier));

    let ttk_bonus = if scored <= 0.15 {
        8.0
    } else if scored <= 0.3 {
        6.0
    } else if scored <= 0.45 {
        4.0
    } else if scored <= 0.65 {
        2.0
    } else {
        0.0
    };

    let mechanic_note = arch.map(|a| match a.id {
        "minigun" => format!(
            "{}s spin-up. Active TTK {}s, cold start {}s.",
            spin_up,
            round_dec(active_avg, 3),
            round_dec(active_avg + spin_up, 3)
        ),
        "bow" => format!("{}s arrow draw added between shots.", per_shot_delay),
        "explosive" | "bomb" => match ammo {
            _ if is_infinite_ammo(ammo) => "Infinite ammo (INF) — no reload delay between blasts.".to_string(),
            Some(a) if a <= 1.0 => format!("1 round. Reloads {}s after every blast.", shell_reload),
            Some(a) => format!("{} rounds, shells reload one by one ({}s each).", a, shell_reload),
            None => "Ammo unknown, reload not simulated.".to_string(),
        },
        "raygun" => format!(
            "Hit {} + blast {} = {} per body hit.",
            raw_body,
            round_dec(raw_body * splash, 1),
            round_dec(body, 1)
        ),
        "drill" => "Contact range only. Score lowered for reach.".to_string(),
        "thrower" => "Short reach pellet cone.".to_string(),
        "semi_laser" => "Long range, tap per shot.".to_string(),
        "auto_laser" => "Long range, hold to spam.".to_string(),
        "shotgun" => "Pellet spread, wider is better.".to_string(),
        "one_tap_spread" => "Several projectiles per tap.".to_string(),
        _ => a.summary.to_string(),
    });

    Some(TtkSimResult {
        shots_body,
        shots_head,
        ttk_body: round_dec(ttk_body, 3),
        ttk_head: round_dec(ttk_head, 3),
        ttk_avg: round_dec(ttk_avg, 3),
        ttk_score,
        ttk_tier,
        ttk_perfection,
        ttk_bonus,
        spin_up,
        cold_ttk: if spin_up > 0.0 { Some(round_dec(active_avg + spin_up, 3)) } else { None },
        mechanic_note,
    })
}

pub fn apply_fly_swatter(stats: &BTreeMap<String, Option<f64>>, level: u8) -> BTreeMap<String, Option<f64>> {
    let rate = fly_swatter_rate(level);
    let mut next = stats.clone();
    if rate <= 0.0 {
        return next;
    }
    let mult = 1.0 + rate;
    if let Some(Some(b)) = next.get("body") {
        next.insert("body".to_string(), Some(round_dec(b * mult, 1)));
    }
    if let Some(Some(h)) = next.get("hs") {
        next.insert("hs".to_string(), Some(round_dec(h * mult, 1)));
    }
    if let Some(Some(d)) = next.get("dps") {
        next.insert("dps".to_string(), Some(round_dec(d * mult, 1)));
    } else if let (Some(Some(b)), Some(Some(r))) = (next.get("body"), next.get("rps")) {
        next.insert("dps".to_string(), Some(round_dec(b * r, 1)));
    }
    next
}

pub fn compute_vampire_heal(stats: &BTreeMap<String, Option<f64>>, level: u8) -> Option<VampireHealResult> {
    let rate = vampire_rate(level);
    if rate <= 0.0 {
        return None;
    }
    let body = stats.get("body").and_then(|v| *v);
    let hs = stats.get("hs").and_then(|v| *v);
    let dps = stats.get("dps").and_then(|v| *v);
    Some(VampireHealResult {
        level,
        rate_pct: (rate * 100.0).round() as i64,
        heal_body: body.map(|b| round_dec(b * rate, 1)),
        heal_head: hs.map(|h| round_dec(h * rate, 1)),
        heal_per_sec: dps.map(|d| round_dec(d * rate, 1)),
    })
}

pub fn compute_stat_set_score(
    stats: &BTreeMap<String, Option<f64>>,
    spread_metrics: Option<&SpreadMetrics>,
    thresholds: &BTreeMap<String, Vec<f64>>,
    weights: &BTreeMap<String, f64>,
    half_lower_is_better: bool,
    spread_lower_is_better: bool,
    subloadout: &str,
    fire_mode: &str,
    arch: Option<&ArchetypeDef>,
) -> StatSetEval {
    let fallback_th = default_thresholds_for("Primary:Rifle");
    let mut stat_results = BTreeMap::new();
    let mut weighted_sum = 0.0;
    let mut weight_total = 0.0;

    for key in STAT_KEYS {
        let raw_val = if key == "spread" {
            spread_metrics.map(|sm| sm.effective)
        } else {
            stats.get(key).and_then(|v| *v)
        };

        let Some(val) = raw_val else {
            stat_results.insert(
                key.to_string(),
                StatEval {
                    value: None,
                    score: None,
                    tier: None,
                    perfection: None,
                },
            );
            continue;
        };

        if key == "ammo" && is_infinite_ammo(Some(val)) {
            stat_results.insert(
                key.to_string(),
                StatEval {
                    value: Some(INFINITE_AMMO),
                    score: Some(100.0),
                    tier: Some("WTF+".to_string()),
                    perfection: Some(100),
                },
            );
            let w = *weights.get(key).unwrap_or(&0.0);
            if w > 0.0 {
                weighted_sum += 100.0 * w;
                weight_total += w;
            }
            continue;
        }

        let lower = (key == "spread" && spread_lower_is_better) || (key == "half" && half_lower_is_better);
        let th = thresholds
            .get(key)
            .or_else(|| fallback_th.get(key))
            .map(|v| v.as_slice())
            .unwrap_or(&[]);
        let s = score_stat(Some(val), th, lower).unwrap_or(50.0);
        let t = tier_from_score(s);
        let p = perfection_from_score(s, Some(t));
        stat_results.insert(
            key.to_string(),
            StatEval {
                value: Some(val),
                score: Some(round_dec(s, 2)),
                tier: Some(t.to_string()),
                perfection: Some(p),
            },
        );

        let w = *weights.get(key).unwrap_or(&0.0);
        if w > 0.0 {
            weighted_sum += s * w;
            weight_total += w;
        }
    }

    let weighted_mean = if weight_total > 0.0 {
        weighted_sum / weight_total
    } else {
        0.0
    };

    let core_keys = ["dps", "body", "hs", "rps", "spread"];
    let core_scores: Vec<f64> = core_keys
        .iter()
        .filter_map(|k| stat_results.get(*k).and_then(|r| r.score))
        .collect();

    let ttk_sim = simulate_ttk_200_ext(stats, fire_mode, arch);
    let ttk_bonus = ttk_sim.as_ref().map(|t| t.ttk_bonus).unwrap_or(0.0);
    let combined_base = match &ttk_sim {
        Some(t) => 0.75 * weighted_mean + 0.25 * t.ttk_score,
        None => weighted_mean,
    };

    let body_val = stats.get("body").and_then(|v| *v).unwrap_or(0.0);
    let one_hit_sniper_bonus = if subloadout == "Sniper" && body_val >= 250.0 {
        14.0
    } else {
        0.0
    };
    let fire_mode_bonus = match fire_mode {
        "Auto" => 1.5,
        "Semi" => -1.5,
        _ => 0.0,
    } + arch.map(|a| a.range_adjust).unwrap_or(0.0);

    let final_score = if core_scores.len() >= 2 {
        let min_core = core_scores.iter().cloned().fold(f64::INFINITY, f64::min);
        let spread_score = stat_results.get("spread").and_then(|r| r.score);
        let dps_score = stat_results.get("dps").and_then(|r| r.score);
        let hs_score = stat_results.get("hs").and_then(|r| r.score);

        let spread_penalty = match spread_score {
            Some(ss) if ss < 20.0 => (20.0 - ss) * 0.15,
            _ => 0.0,
        };
        let synergy_bonus = match (dps_score, hs_score, spread_score) {
            (Some(d), Some(h), Some(sp)) if d >= 60.0 && h >= 60.0 && sp >= 60.0 => 4.0,
            _ => 0.0,
        };
        clamp(
            0.92 * combined_base
                + 0.08 * min_core
                - spread_penalty
                + synergy_bonus
                + one_hit_sniper_bonus
                + ttk_bonus
                + fire_mode_bonus,
            0.0,
            100.0,
        )
    } else {
        clamp(
            combined_base + one_hit_sniper_bonus + ttk_bonus + fire_mode_bonus,
            0.0,
            100.0,
        )
    };

    let tier = tier_from_score(final_score).to_string();
    let perfection = perfection_from_score(final_score, Some(&tier));

    StatSetEval {
        stat_results,
        ttk_sim,
        score: round_dec(final_score, 2),
        tier,
        perfection,
    }
}

pub fn extract_stats_map(val: Option<&Value>) -> BTreeMap<String, Option<f64>> {
    let mut map = BTreeMap::new();
    if let Some(Value::Object(obj)) = val {
        for (k, v) in obj {
            if k == "ammo" {
                if let Some(s) = v.as_str() {
                    let t = s.trim();
                    if t.eq_ignore_ascii_case("inf")
                        || t.eq_ignore_ascii_case("infinite")
                        || t == "∞"
                    {
                        map.insert(k.clone(), Some(INFINITE_AMMO));
                        continue;
                    }
                }
            }
            let parsed = json_to_opt_f64(Some(v));
            if k == "ammo" && is_infinite_ammo(parsed) {
                map.insert(k.clone(), Some(INFINITE_AMMO));
            } else {
                map.insert(k.clone(), parsed);
            }
        }
    }
    map
}

pub fn analyze_weapon_json(weapon: &Value, settings: &SettingsInput, traits: Option<&TraitsInput>) -> Value {
    let mut out = weapon.as_object().cloned().unwrap_or_default();
    let loadout = out
        .get("loadout")
        .and_then(|v| v.as_str())
        .unwrap_or("Primary");
    let subloadout = out
        .get("subloadout")
        .and_then(|v| v.as_str())
        .unwrap_or("Rifle");
    let fire_mode = out
        .get("fireMode")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("Auto");

    let raw_stats_pre = extract_stats_map(out.get("stats"));
    let spread_pre = compute_spread_metrics_value(out.get("spread")).map(|s| s.effective);
    let name_str = out.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let resolved = if subloadout == "Misc" {
        resolve_misc_subtype(
            loadout,
            out.get("miscSubtype").and_then(|v| v.as_str()),
            &name_str,
            &raw_stats_pre,
            spread_pre,
        )
    } else {
        None
    };
    let arch: Option<&ArchetypeDef> = resolved.and_then(|(id, _)| find_archetype(loadout, id));

    let key = match arch {
        Some(a) => archetype_key(loadout, a.id),
        None => sub_key(loadout, subloadout),
    };
    let thresholds = settings
        .thresholds
        .get(&key)
        .cloned()
        .unwrap_or_else(|| default_thresholds_for(&key));
    let weights = settings
        .weights
        .get(&key)
        .cloned()
        .unwrap_or_else(|| default_weights_for(&key));
    let half_lower = settings.half_direction.as_deref() != Some("larger_better");
    let spread_lower = match arch {
        Some(a) => !a.spread_ascending,
        None => subloadout != "Shotgun",
    };

    let fly_lvl = traits.map(|t| t.fly_swatter).unwrap_or(0);
    let vamp_lvl = traits.map(|t| t.vampire).unwrap_or(0);

    let raw_stats = extract_stats_map(out.get("stats"));
    let effective_stats = apply_fly_swatter(&raw_stats, fly_lvl);
    let vampire_heal = compute_vampire_heal(&effective_stats, vamp_lvl);

    let spread_metrics = compute_spread_metrics_value(out.get("spread"));
    let base_eval = compute_stat_set_score(
        &effective_stats,
        spread_metrics.as_ref(),
        &thresholds,
        &weights,
        half_lower,
        spread_lower,
        subloadout,
        fire_mode,
        arch,
    );

    let mut falloff_eval: Option<StatSetEval> = None;
    let mut stud_analysis: Option<StudAnalysisResult> = None;
    let mut final_score = base_eval.score;
    let mut has_falloff = false;

    if let Some(f_obj) = out.get("falloff").and_then(|f| f.as_object()).cloned() {
        let explicitly_disabled = f_obj
            .get("enabled")
            .and_then(|v| v.as_bool())
            .is_some_and(|b| !b);

        if !explicitly_disabled {
            let opt_start = json_to_opt_f64(f_obj.get("startStuds"));
            let opt_end = json_to_opt_f64(f_obj.get("endStuds"));
            let opt_min_pct = json_to_opt_f64(f_obj.get("minDamagePct"));
            let enabled_flag = f_obj.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
            let after_val = f_obj.get("afterStats").filter(|v| v.is_object());

            let has_stud_cfg = enabled_flag || opt_start.is_some() || opt_end.is_some() || opt_min_pct.is_some();

            if has_stud_cfg || after_val.is_some() {
                let mut merged = raw_stats.clone();
                if let Some(av) = after_val {
                    for (k, v) in extract_stats_map(Some(av)) {
                        if v.is_some() {
                            merged.insert(k, v);
                        }
                    }
                }

                let inferred_pct = opt_min_pct.or_else(|| {
                    for k in ["body", "hs", "dps"] {
                        if let (Some(Some(b)), Some(Some(a))) = (raw_stats.get(k), merged.get(k)) {
                            if *b > 0.0 && (*a - *b).abs() > 1e-6 {
                                return Some(round_dec((a / b) * 100.0, 1));
                            }
                        }
                    }
                    None
                });

                if has_stud_cfg {
                    let s_studs = opt_start.unwrap_or(50.0).max(0.0);
                    let e_studs = opt_end.unwrap_or((s_studs + 70.0).max(120.0)).max(s_studs + 1.0);
                    let m_pct = clamp(inferred_pct.unwrap_or(60.0), 1.0, 100.0);
                    let mult = m_pct / 100.0;

                    let explicit_after = after_val.map(|av| extract_stats_map(Some(av))).unwrap_or_default();
                    for k in ["dps", "body", "hs"] {
                        let has_explicit = explicit_after.get(k).and_then(|v| *v).is_some();
                        if !has_explicit {
                            if let Some(Some(base_v)) = raw_stats.get(k) {
                                merged.insert(k.to_string(), Some(round_dec(base_v * mult, 2)));
                            }
                        }
                    }

                    let sa = compute_stud_analysis(&effective_stats, fire_mode, s_studs, e_studs, m_pct);
                    let close_w = (sa.close_weight_pct as f64) / 100.0;
                    stud_analysis = Some(sa);

                    let after_spread = after_val
                        .and_then(|av| av.get("spread"))
                        .filter(|v| !v.is_null())
                        .and_then(|v| compute_spread_metrics_value(Some(v)))
                        .or_else(|| spread_metrics.clone());
                    let merged_eff = apply_fly_swatter(&merged, fly_lvl);
                    let fe = compute_stat_set_score(
                        &merged_eff,
                        after_spread.as_ref(),
                        &thresholds,
                        &weights,
                        half_lower,
                        spread_lower,
                        subloadout,
                        fire_mode,
                        arch,
                    );
                    final_score = round_dec(close_w * base_eval.score + (1.0 - close_w) * fe.score, 2);
                    falloff_eval = Some(fe);
                    has_falloff = true;
                } else if let Some(av) = after_val {
                    let after_spread = av
                        .get("spread")
                        .filter(|v| !v.is_null())
                        .and_then(|v| compute_spread_metrics_value(Some(v)))
                        .or_else(|| spread_metrics.clone());
                    let merged_eff = apply_fly_swatter(&merged, fly_lvl);
                    let fe = compute_stat_set_score(
                        &merged_eff,
                        after_spread.as_ref(),
                        &thresholds,
                        &weights,
                        half_lower,
                        spread_lower,
                        subloadout,
                        fire_mode,
                        arch,
                    );
                    final_score = round_dec((base_eval.score + fe.score) / 2.0, 2);
                    falloff_eval = Some(fe);
                    has_falloff = true;
                }
            }
        }
    }

    let system_tier = tier_from_score(final_score).to_string();
    let system_perfection = perfection_from_score(final_score, Some(&system_tier));
    let manual_tier = out
        .get("manualTier")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    let display_tier = manual_tier.unwrap_or_else(|| system_tier.clone());
    let display_perfection = system_perfection;

    out.insert(
        "spreadMetrics".to_string(),
        serde_json::to_value(&spread_metrics).unwrap_or(Value::Null),
    );
    out.insert(
        "baseEval".to_string(),
        serde_json::to_value(&base_eval).unwrap_or(Value::Null),
    );
    out.insert(
        "falloffEval".to_string(),
        serde_json::to_value(&falloff_eval).unwrap_or(Value::Null),
    );
    out.insert(
        "studAnalysis".to_string(),
        serde_json::to_value(&stud_analysis).unwrap_or(Value::Null),
    );
    out.insert("hasFalloff".to_string(), Value::Bool(has_falloff));
    match arch {
        Some(a) => {
            out.insert("miscSubtypeResolved".to_string(), Value::String(a.id.to_string()));
            out.insert("miscSubtypeInferred".to_string(), Value::Bool(resolved.map(|r| r.1).unwrap_or(false)));
            out.insert(
                "archetype".to_string(),
                json!({
                    "id": a.id,
                    "label": a.label,
                    "summary": a.summary,
                    "rangeClass": a.range_class,
                    "spinUp": a.spin_up,
                    "calibrationKey": key,
                    "spreadAscending": a.spread_ascending
                }),
            );
        }
        None => {
            out.insert("miscSubtypeResolved".to_string(), Value::Null);
            out.insert("archetype".to_string(), Value::Null);
        }
    }
    if let Some(r) = out.get("rarity").and_then(|v| v.as_str()).map(|s| s.to_string()) {
        out.insert(
            "rarity".to_string(),
            normalize_rarity(&r).map(|x| Value::String(x.to_string())).unwrap_or(Value::Null),
        );
    }
    out.insert(
        "vampireHeal".to_string(),
        serde_json::to_value(&vampire_heal).unwrap_or(Value::Null),
    );
    out.insert(
        "finalScore".to_string(),
        serde_json::json!(final_score),
    );
    out.insert("systemTier".to_string(), Value::String(system_tier));
    out.insert(
        "systemPerfection".to_string(),
        serde_json::json!(system_perfection),
    );
    out.insert("displayTier".to_string(), Value::String(display_tier));
    out.insert(
        "displayPerfection".to_string(),
        serde_json::json!(display_perfection),
    );

    Value::Object(out)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudSamplePoint {
    pub studs: f64,
    pub damage_pct: f64,
    pub dps: Option<f64>,
    pub body: Option<f64>,
    pub hs: Option<f64>,
    pub ttk_avg: Option<f64>,
    pub shots_body: Option<i64>,
    pub shots_head: Option<i64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudAnalysisResult {
    pub enabled: bool,
    pub start_studs: f64,
    pub end_studs: f64,
    pub min_damage_pct: f64,
    pub drop_pct: f64,
    pub start_tier: String,
    pub retain_tier: String,
    pub range_score: f64,
    pub range_tier: String,
    pub range_perfection: i64,
    pub close_weight_pct: i64,
    pub far_weight_pct: i64,
    pub mid_studs: f64,
    pub mid_damage_pct: f64,
    pub optimal_kill_studs: Option<f64>,
    pub base_shots_body: Option<i64>,
    pub far_shots_body: Option<i64>,
    pub keeps_kill_breakpoint: bool,
    pub summary_note: String,
    pub samples: Vec<StudSamplePoint>,
}

pub const STUD_CHECKPOINTS: [f64; 9] = [0.0, 20.0, 40.0, 50.0, 60.0, 80.0, 100.0, 120.0, 150.0];
const STUD_START_THRESHOLDS: [f64; 10] = [10.0, 20.0, 30.0, 40.0, 50.0, 62.0, 75.0, 88.0, 100.0, 120.0];
const STUD_END_THRESHOLDS: [f64; 10] = [35.0, 55.0, 75.0, 95.0, 115.0, 135.0, 155.0, 175.0, 200.0, 230.0];
const STUD_RETAIN_THRESHOLDS: [f64; 10] = [20.0, 35.0, 45.0, 55.0, 62.0, 70.0, 78.0, 85.0, 92.0, 98.0];

pub fn damage_mult_at_studs(studs: f64, start_studs: f64, end_studs: f64, min_pct: f64) -> f64 {
    let min_mult = clamp(min_pct / 100.0, 0.01, 1.0);
    if studs <= start_studs {
        1.0
    } else if studs >= end_studs || (end_studs - start_studs).abs() < 1e-6 {
        min_mult
    } else {
        let t = (studs - start_studs) / (end_studs - start_studs);
        1.0 - t * (1.0 - min_mult)
    }
}

pub fn compute_stud_analysis(
    effective_stats: &BTreeMap<String, Option<f64>>,
    fire_mode: &str,
    raw_start_studs: f64,
    raw_end_studs: f64,
    raw_min_pct: f64,
) -> StudAnalysisResult {
    let start_studs = round_dec(raw_start_studs.max(0.0), 1);
    let end_studs = round_dec(raw_end_studs.max(start_studs + 1.0), 1);
    let min_damage_pct = round_dec(clamp(raw_min_pct, 1.0, 100.0), 1);
    let drop_pct = round_dec((100.0 - min_damage_pct).max(0.0), 1);

    let start_score = score_stat(Some(start_studs), &STUD_START_THRESHOLDS, false).unwrap_or(50.0);
    let end_score = score_stat(Some(end_studs), &STUD_END_THRESHOLDS, false).unwrap_or(50.0);
    let retain_score = score_stat(Some(min_damage_pct), &STUD_RETAIN_THRESHOLDS, false).unwrap_or(50.0);

    let start_tier = tier_from_score(start_score).to_string();
    let retain_tier = tier_from_score(retain_score).to_string();

    let range_score = round_dec(
        clamp(0.42 * start_score + 0.18 * end_score + 0.40 * retain_score, 0.0, 100.0),
        2,
    );
    let range_tier = tier_from_score(range_score).to_string();
    let range_perfection = perfection_from_score(range_score, Some(&range_tier));

    let close_w = clamp(0.35 + (start_studs / 200.0), 0.40, 0.78);
    let close_weight_pct = (close_w * 100.0).round() as i64;
    let far_weight_pct = 100 - close_weight_pct;

    let mid_studs = round_dec((start_studs + end_studs) / 2.0, 1);
    let mid_damage_pct = round_dec((100.0 + min_damage_pct) / 2.0, 1);

    let base_dps = effective_stats.get("dps").and_then(|v| *v);
    let base_body = effective_stats.get("body").and_then(|v| *v);
    let base_hs = effective_stats.get("hs").and_then(|v| *v);

    let mut samples = Vec::with_capacity(STUD_CHECKPOINTS.len());
    for &d in &STUD_CHECKPOINTS {
        let mult = damage_mult_at_studs(d, start_studs, end_studs, min_damage_pct);
        let mut st = effective_stats.clone();
        let d_dps = base_dps.map(|v| round_dec(v * mult, 2));
        let d_body = base_body.map(|v| round_dec(v * mult, 2));
        let d_hs = base_hs.map(|v| round_dec(v * mult, 2));
        st.insert("dps".to_string(), d_dps);
        st.insert("body".to_string(), d_body);
        st.insert("hs".to_string(), d_hs);

        let sim = simulate_ttk_200(&st, fire_mode);
        samples.push(StudSamplePoint {
            studs: d,
            damage_pct: round_dec(mult * 100.0, 1),
            dps: d_dps,
            body: d_body,
            hs: d_hs,
            ttk_avg: sim.as_ref().map(|s| s.ttk_avg),
            shots_body: sim.as_ref().map(|s| s.shots_body),
            shots_head: sim.as_ref().map(|s| s.shots_head),
        });
    }

    let (base_shots_body, far_shots_body, optimal_kill_studs, keeps_kill_breakpoint) =
        if let Some(b_body) = base_body.filter(|v| *v > 0.0) {
            let base_shots = (200.0 / b_body).ceil().max(1.0) as i64;
            let far_body = (b_body * (min_damage_pct / 100.0)).max(0.01);
            let far_shots = (200.0 / far_body).ceil().max(1.0) as i64;
            let req_body = 200.0 / (base_shots as f64);
            let req_mult = clamp(req_body / b_body, 0.0, 1.0);
            let min_mult = min_damage_pct / 100.0;

            if min_mult >= req_mult || (1.0 - min_mult).abs() < 1e-6 {
                (Some(base_shots), Some(far_shots), Some(end_studs.max(150.0)), true)
            } else {
                let frac = clamp((1.0 - req_mult) / (1.0 - min_mult), 0.0, 1.0);
                let break_studs = round_dec(start_studs + frac * (end_studs - start_studs), 1);
                (Some(base_shots), Some(far_shots), Some(break_studs), false)
            }
        } else {
            (None, None, None, false)
        };

    let summary_note = format!(
        "Full damage up to {} studs, drops to {}% by {} studs",
        start_studs, min_damage_pct, end_studs
    );

    StudAnalysisResult {
        enabled: true,
        start_studs,
        end_studs,
        min_damage_pct,
        drop_pct,
        start_tier,
        retain_tier,
        range_score,
        range_tier,
        range_perfection,
        close_weight_pct,
        far_weight_pct,
        mid_studs,
        mid_damage_pct,
        optimal_kill_studs,
        base_shots_body,
        far_shots_body,
        keeps_kill_breakpoint,
        summary_note,
        samples,
    }
}

pub fn calibrate_thresholds_for_sub_loadout(
    weapons: &[Value],
    settings: &SettingsInput,
    loadout: &str,
    subloadout: &str,
    misc_subtype: Option<&str>,
) -> CalibrationResult {
    let arch: Option<&ArchetypeDef> = if subloadout == "Misc" {
        misc_subtype.and_then(|id| find_archetype(loadout, id))
    } else {
        None
    };
    let key = match arch {
        Some(a) => archetype_key(loadout, a.id),
        None => sub_key(loadout, subloadout),
    };
    let mut base = default_thresholds_for(&key);
    let mut conflicts = BTreeMap::new();
    let half_lower = settings.half_direction.as_deref() != Some("larger_better");
    let spread_lower = match arch {
        Some(a) => !a.spread_ascending,
        None => subloadout != "Shotgun",
    };

    let matching: Vec<&Value> = weapons
        .iter()
        .filter(|w| {
            let same = w.get("loadout").and_then(|v| v.as_str()) == Some(loadout)
                && w.get("subloadout").and_then(|v| v.as_str()) == Some(subloadout);
            if !same {
                return false;
            }
            match arch {
                Some(a) => {
                    let stats = extract_stats_map(w.get("stats"));
                    let sp = compute_spread_metrics_value(w.get("spread")).map(|s| s.effective);
                    let name = w.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    resolve_misc_subtype(loadout, w.get("miscSubtype").and_then(|v| v.as_str()), name, &stats, sp)
                        .map(|(id, _)| id == a.id)
                        .unwrap_or(false)
                }
                None => true,
            }
        })
        .collect();

    for stat_key in STAT_KEYS {
        let mut points: Vec<(f64, f64)> = Vec::new();
        for w in &matching {
            let t_str = w
                .get("manualTier")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .or_else(|| w.get("reviewerTier").and_then(|v| v.as_str()));
            let Some(ts) = t_str else { continue };
            let Some(target_score) = parse_tier_to_approx_score(ts) else {
                continue;
            };
            let val = if stat_key == "spread" {
                compute_spread_metrics_value(w.get("spread")).map(|sm| sm.effective)
            } else {
                json_to_opt_f64(w.get("stats").and_then(|s| s.get(stat_key)))
            };
            if let Some(v) = val {
                if stat_key == "ammo" && is_infinite_ammo(Some(v)) {
                    continue;
                }
                points.push((v, target_score));
            }
        }

        let mut has_conflict = false;
        for i in 0..points.len() {
            for j in (i + 1)..points.len() {
                let max_v = points[i].0.abs().max(points[j].0.abs()).max(1.0);
                if (points[i].0 - points[j].0).abs() / max_v < 0.06
                    && (points[i].1 - points[j].1).abs() >= 14.0
                {
                    has_conflict = true;
                }
            }
        }
        if has_conflict {
            conflicts.insert(stat_key.to_string(), true);
        }

        if points.len() >= 2 {
            let lower = (stat_key == "spread" && spread_lower) || (stat_key == "half" && half_lower);
            if let Some(arr) = base.get(stat_key) {
                let mut updated = arr.clone();
                for (idx, anchor) in THRESHOLD_SCORES.iter().enumerate() {
                    let mut near: Vec<f64> = points
                        .iter()
                        .filter(|(_, s)| (s - anchor).abs() <= 8.0)
                        .map(|(v, _)| *v)
                        .collect();
                    if !near.is_empty() {
                        near.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
                        let mid = if near.len() % 2 == 1 {
                            near[(near.len() - 1) / 2]
                        } else {
                            (near[near.len() / 2 - 1] + near[near.len() / 2]) / 2.0
                        };
                        updated[idx] = round_dec((updated[idx] + mid) / 2.0, 2);
                    }
                }
                for i in 1..updated.len() {
                    if lower && updated[i] > updated[i - 1] {
                        updated[i] = updated[i - 1];
                    }
                    if !lower && updated[i] < updated[i - 1] {
                        updated[i] = updated[i - 1];
                    }
                }
                base.insert(stat_key.to_string(), updated);
            }
        }
    }

    CalibrationResult {
        thresholds: base,
        conflicts,
    }
}

fn tier_rank_index(tier: &str) -> i32 {
    TIERS
        .iter()
        .position(|t| *t == tier)
        .map(|i| i as i32)
        .unwrap_or(0)
}

pub fn compare_analyzed_weapons(weapons: &[Value]) -> Value {
    let n = weapons.len();
    if n == 0 {
        return json!({
            "ranking": [],
            "rows": [],
            "verdict": null
        });
    }

    let names: Vec<String> = weapons
        .iter()
        .enumerate()
        .map(|(i, w)| {
            w.get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("Weapon")
                .to_string()
                + &{
                    // Disambiguate if two slots have the exact same weapon name
                    let raw = w.get("name").and_then(|v| v.as_str()).unwrap_or("Weapon");
                    let dup_count = weapons
                        .iter()
                        .filter(|other| other.get("name").and_then(|v| v.as_str()) == Some(raw))
                        .count();
                    if dup_count > 1 {
                        format!(" (#{})", i + 1)
                    } else {
                        String::new()
                    }
                }
        })
        .collect();

    let mut stat_wins = vec![0usize; n];
    let mut win_labels_per_slot: Vec<Vec<String>> = vec![Vec::new(); n];
    let mut rows: Vec<Value> = Vec::new();
    let mut active_dimensions = 0usize;

    // 1. Overall Score row
    let scores: Vec<f64> = weapons
        .iter()
        .map(|w| w.get("finalScore").and_then(|v| v.as_f64()).unwrap_or(0.0))
        .collect();
    let max_score = scores.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    let score_winners: Vec<usize> = scores
        .iter()
        .enumerate()
        .filter(|(_, s)| (*s - max_score).abs() < 1e-6)
        .map(|(i, _)| i)
        .collect();
    let mut sorted_scores = scores.clone();
    sorted_scores.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
    let score_delta_label = if n < 2 || score_winners.len() > 1 {
        "Tied".to_string()
    } else {
        let gap = round_dec(sorted_scores[0] - sorted_scores[1], 2);
        format!("+{} pts", gap)
    };
    rows.push(json!({
        "key": "final",
        "label": "Overall Tier & Score",
        "winnerSlots": score_winners,
        "isTie": n >= 2 && sorted_scores.len() >= 2 && (sorted_scores[0] - sorted_scores[1]).abs() < 1e-6,
        "deltaLabel": score_delta_label
    }));

    // 2. TTK 200 HP row (lower seconds = better)
    let ttks: Vec<Option<f64>> = weapons
        .iter()
        .map(|w| {
            w.get("baseEval")
                .and_then(|b| b.get("ttkSim"))
                .and_then(|t| t.get("ttkAvg"))
                .and_then(|v| v.as_f64())
        })
        .collect();
    let valid_ttks: Vec<f64> = ttks.iter().filter_map(|x| *x).collect();
    if !valid_ttks.is_empty() {
        active_dimensions += 1;
        let min_ttk = valid_ttks.iter().cloned().fold(f64::INFINITY, f64::min);
        let ttk_winners: Vec<usize> = ttks
            .iter()
            .enumerate()
            .filter_map(|(i, v)| v.and_then(|val| if (val - min_ttk).abs() < 1e-6 { Some(i) } else { None }))
            .collect();
        if ttk_winners.len() == 1 && n >= 2 {
            stat_wins[ttk_winners[0]] += 1;
            win_labels_per_slot[ttk_winners[0]].push("200 HP TTK".to_string());
        }
        let mut sorted_ttk = valid_ttks.clone();
        sorted_ttk.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let is_tie = sorted_ttk.len() >= 2 && (sorted_ttk[1] - sorted_ttk[0]).abs() < 1e-6;
        let delta_label = if sorted_ttk.len() < 2 {
            "-".to_string()
        } else if is_tie {
            format!("Tied ({}s)", min_ttk)
        } else {
            format!("-{}s faster", round_dec(sorted_ttk[1] - sorted_ttk[0], 3))
        };
        rows.push(json!({
            "key": "ttk",
            "label": "200 HP Enemy TTK",
            "winnerSlots": ttk_winners,
            "isTie": is_tie,
            "deltaLabel": delta_label
        }));
    }

    // 3. Six core stats (DPS, Body, HS, RPS, Ammo, Spread)
    let subloadouts: Vec<&str> = weapons
        .iter()
        .map(|w| w.get("subloadout").and_then(|v| v.as_str()).unwrap_or("Rifle"))
        .collect();
    let same_subloadout = subloadouts.windows(2).all(| pair | pair[0] == pair[1]);

    for &(key, label) in &[
        ("dps", "DPS"),
        ("body", "Body Damage"),
        ("hs", "Headshot (HS)"),
        ("rps", "Fire Rate (RPS)"),
        ("ammo", "Ammo"),
        ("spread", "Effective Spread"),
    ] {
        let stat_entries: Vec<(Option<f64>, Option<f64>)> = weapons
            .iter()
            .map(|w| {
                let sr = w
                    .get("baseEval")
                    .and_then(|b| b.get("statResults"))
                    .and_then(|s| s.get(key));
                let val = sr.and_then(|r| r.get("value")).and_then(|v| v.as_f64());
                let sc = sr.and_then(|r| r.get("score")).and_then(|v| v.as_f64());
                (val, sc)
            })
            .collect();

        let effective_metric = |val: Option<f64>, sc: Option<f64>| -> Option<f64> {
            if key == "ammo" && is_infinite_ammo(val) {
                if !same_subloadout {
                    sc.or(Some(100.0))
                } else {
                    Some(1_000_000_000.0)
                }
            } else if key == "spread" || !same_subloadout {
                sc
            } else {
                val.or(sc)
            }
        };

        let valid_metrics: Vec<f64> = stat_entries
            .iter()
            .filter_map(|(val, sc)| effective_metric(*val, *sc))
            .collect();

        if valid_metrics.is_empty() {
            continue;
        }
        active_dimensions += 1;

        let best_metric = valid_metrics.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        let winners: Vec<usize> = stat_entries
            .iter()
            .enumerate()
            .filter_map(|(i, (val, sc))| {
                effective_metric(*val, *sc)
                    .and_then(|mv| if (mv - best_metric).abs() < 1e-6 { Some(i) } else { None })
            })
            .collect();

        if winners.len() == 1 && n >= 2 {
            stat_wins[winners[0]] += 1;
            win_labels_per_slot[winners[0]].push(label.to_string());
        }

        let mut sorted_m = valid_metrics.clone();
        sorted_m.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
        let is_tie = sorted_m.len() >= 2 && (sorted_m[0] - sorted_m[1]).abs() < 1e-6;
        let has_inf_ammo = key == "ammo" && stat_entries.iter().any(|(v, _)| is_infinite_ammo(*v));

        let delta_label = if sorted_m.len() < 2 {
            "-".to_string()
        } else if is_tie {
            if has_inf_ammo {
                "Tied (INF)".to_string()
            } else {
                "Tied".to_string()
            }
        } else if has_inf_ammo {
            "Infinite Ammo (INF)".to_string()
        } else if key != "spread" && same_subloadout {
            let mut raw_vals: Vec<f64> = stat_entries.iter().filter_map(|(v, _)| *v).collect();
            raw_vals.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
            if raw_vals.len() >= 2 {
                format!("+{} {}", round_dec(raw_vals[0] - raw_vals[1], 2), label)
            } else {
                format!("+{} score", round_dec(sorted_m[0] - sorted_m[1], 1))
            }
        } else if key == "spread" && same_subloadout {
            let mut raw_vals: Vec<f64> = stat_entries.iter().filter_map(|(v, _)| *v).collect();
            raw_vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            if raw_vals.len() >= 2 {
                let diff = round_dec((raw_vals[1] - raw_vals[0]).abs(), 3);
                if subloadouts[0] == "Shotgun" {
                    format!("+{} pellet spread", diff)
                } else {
                    format!("-{} tighter", diff)
                }
            } else {
                format!("+{} score", round_dec(sorted_m[0] - sorted_m[1], 1))
            }
        } else {
            format!("+{} class score", round_dec(sorted_m[0] - sorted_m[1], 1))
        };

        rows.push(json!({
            "key": key,
            "label": label,
            "winnerSlots": winners,
            "isTie": is_tie,
            "deltaLabel": delta_label
        }));
    }

    // 3b. Stud Range & Post-Falloff comparison when at least one weapon has studAnalysis
    let any_stud = weapons
        .iter()
        .any(|w| w.get("studAnalysis").is_some_and(|s| !s.is_null()));

    let mut stud_comparison = Value::Null;
    let mut stud_crossover_note: Option<String> = None;

    if any_stud {
        let mut series: Vec<Value> = Vec::with_capacity(n);
        let mut range_scores: Vec<f64> = Vec::with_capacity(n);
        let mut far_scores: Vec<f64> = Vec::with_capacity(n);

        for (i, w) in weapons.iter().enumerate() {
            let close_sc = w
                .get("baseEval")
                .and_then(|b| b.get("score"))
                .and_then(|v| v.as_f64())
                .unwrap_or(scores[i]);
            let far_sc = w
                .get("falloffEval")
                .and_then(|f| f.get("score"))
                .and_then(|v| v.as_f64())
                .unwrap_or(close_sc);
            far_scores.push(far_sc);

            if let Some(sa) = w.get("studAnalysis").filter(|s| s.is_object()) {
                let r_sc = sa.get("rangeScore").and_then(|v| v.as_f64()).unwrap_or(50.0);
                range_scores.push(r_sc);
                series.push(json!({
                    "slotIdx": i,
                    "displayName": names[i],
                    "hasStudFalloff": true,
                    "startStuds": sa.get("startStuds").cloned().unwrap_or(json!(50.0)),
                    "endStuds": sa.get("endStuds").cloned().unwrap_or(json!(120.0)),
                    "minDamagePct": sa.get("minDamagePct").cloned().unwrap_or(json!(60.0)),
                    "optimalKillStuds": sa.get("optimalKillStuds").cloned().unwrap_or(Value::Null),
                    "keepsKillBreakpoint": sa.get("keepsKillBreakpoint").cloned().unwrap_or(json!(false)),
                    "rangeScore": r_sc,
                    "rangeTier": sa.get("rangeTier").cloned().unwrap_or(json!("B")),
                    "closeScore": close_sc,
                    "farScore": far_sc,
                    "samples": sa.get("samples").cloned().unwrap_or(json!([]))
                }));
            } else {
                range_scores.push(100.0);
                let sr = w.get("baseEval").and_then(|b| b.get("statResults"));
                let b_dps = sr.and_then(|s| s.get("dps")).and_then(|r| r.get("value")).and_then(|v| v.as_f64());
                let b_body = sr.and_then(|s| s.get("body")).and_then(|r| r.get("value")).and_then(|v| v.as_f64());
                let b_hs = sr.and_then(|s| s.get("hs")).and_then(|r| r.get("value")).and_then(|v| v.as_f64());
                let sim = w.get("baseEval").and_then(|b| b.get("ttkSim"));
                let ttk_v = sim.and_then(|s| s.get("ttkAvg")).and_then(|v| v.as_f64());
                let sb_v = sim.and_then(|s| s.get("shotsBody")).and_then(|v| v.as_u64());
                let sh_v = sim.and_then(|s| s.get("shotsHead")).and_then(|v| v.as_u64());

                let flat_samples: Vec<Value> = STUD_CHECKPOINTS
                    .iter()
                    .map(|&d| {
                        json!({
                            "studs": d,
                            "damagePct": 100.0,
                            "dps": b_dps,
                            "body": b_body,
                            "hs": b_hs,
                            "ttkAvg": ttk_v,
                            "shotsBody": sb_v,
                            "shotsHead": sh_v
                        })
                    })
                    .collect();

                series.push(json!({
                    "slotIdx": i,
                    "displayName": names[i],
                    "hasStudFalloff": false,
                    "startStuds": 150.0,
                    "endStuds": 150.0,
                    "minDamagePct": 100.0,
                    "optimalKillStuds": 150.0,
                    "keepsKillBreakpoint": true,
                    "rangeScore": 100.0,
                    "rangeTier": "WTF+",
                    "closeScore": close_sc,
                    "farScore": close_sc,
                    "samples": flat_samples
                }));
            }
        }

        active_dimensions += 1;
        let best_r = range_scores.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        let r_winners: Vec<usize> = range_scores
            .iter()
            .enumerate()
            .filter_map(|(i, s)| if (*s - best_r).abs() < 1e-6 { Some(i) } else { None })
            .collect();
        if r_winners.len() == 1 && n >= 2 {
            stat_wins[r_winners[0]] += 1;
            win_labels_per_slot[r_winners[0]].push("Stud Falloff Range".to_string());
        }
        let mut sorted_r = range_scores.clone();
        sorted_r.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
        let r_tie = sorted_r.len() >= 2 && (sorted_r[0] - sorted_r[1]).abs() < 1e-6;
        rows.push(json!({
            "key": "stud_range",
            "label": "Stud Falloff Range",
            "winnerSlots": r_winners,
            "isTie": r_tie,
            "deltaLabel": if sorted_r.len() < 2 { "-".to_string() } else if r_tie { "Tied".to_string() } else { format!("+{} range score", round_dec(sorted_r[0] - sorted_r[1], 1)) }
        }));

        active_dimensions += 1;
        let best_far = far_scores.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        let far_winners: Vec<usize> = far_scores
            .iter()
            .enumerate()
            .filter_map(|(i, s)| if (*s - best_far).abs() < 1e-6 { Some(i) } else { None })
            .collect();
        if far_winners.len() == 1 && n >= 2 {
            stat_wins[far_winners[0]] += 1;
            win_labels_per_slot[far_winners[0]].push("Long-Range Score".to_string());
        }
        let mut sorted_far = far_scores.clone();
        sorted_far.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
        let far_tie = sorted_far.len() >= 2 && (sorted_far[0] - sorted_far[1]).abs() < 1e-6;
        rows.push(json!({
            "key": "far_eval",
            "label": "Long-Range Score (Max Studs)",
            "winnerSlots": far_winners,
            "isTie": far_tie,
            "deltaLabel": if sorted_far.len() < 2 { "-".to_string() } else if far_tie { "Tied".to_string() } else { format!("+{} pts at max studs", round_dec(sorted_far[0] - sorted_far[1], 2)) }
        }));

        if n >= 2 {
            let dps_at = |slot: usize, d: f64| -> f64 {
                let w = &weapons[slot];
                let base_d = w
                    .get("baseEval")
                    .and_then(|b| b.get("statResults"))
                    .and_then(|s| s.get("dps"))
                    .and_then(|r| r.get("value"))
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                if let Some(sa) = w.get("studAnalysis").filter(|s| s.is_object()) {
                    let st = sa.get("startStuds").and_then(|v| v.as_f64()).unwrap_or(50.0);
                    let en = sa.get("endStuds").and_then(|v| v.as_f64()).unwrap_or(120.0);
                    let mp = sa.get("minDamagePct").and_then(|v| v.as_f64()).unwrap_or(60.0);
                    base_d * damage_mult_at_studs(d, st, en, mp)
                } else {
                    base_d
                }
            };

            let leader_at = |d: f64| -> usize {
                let mut best_i = 0;
                let mut best_v = f64::NEG_INFINITY;
                for i in 0..n {
                    let v = dps_at(i, d);
                    if v > best_v {
                        best_v = v;
                        best_i = i;
                    }
                }
                best_i
            };

            let close_leader = leader_at(0.0);
            let far_leader = leader_at(125.0);
            if close_leader == far_leader {
                stud_crossover_note = Some(format!(
                    "Stud Range Verdict: {} maintains higher effective DPS across every distance from 0 to 150 studs.",
                    names[close_leader]
                ));
            } else {
                let mut cross_stud: usize = 125;
                for step in 1usize..=150 {
                    if leader_at(step as f64) != close_leader {
                        cross_stud = step;
                        break;
                    }
                }
                let new_leader = leader_at(cross_stud as f64);
                stud_crossover_note = Some(format!(
                    "Stud Range Crossover: {} hits harder up close (0 to {} studs), while {} overtakes from {}+ studs onward thanks to better damage retention.",
                    names[close_leader],
                    cross_stud.saturating_sub(1),
                    names[new_leader],
                    cross_stud
                ));
            }
        }

        stud_comparison = json!({
            "checkpoints": STUD_CHECKPOINTS,
            "series": series,
            "crossoverNote": stud_crossover_note
        });
    }

    // 4. Overall composite ranking across selected weapons
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| {
        let ta = tier_rank_index(
            weapons[a]
                .get("displayTier")
                .and_then(|v| v.as_str())
                .unwrap_or("F"),
        );
        let tb = tier_rank_index(
            weapons[b]
                .get("displayTier")
                .and_then(|v| v.as_str())
                .unwrap_or("F"),
        );
        tb.cmp(&ta)
            .then_with(|| {
                scores[b]
                    .partial_cmp(&scores[a])
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| stat_wins[b].cmp(&stat_wins[a]))
            .then_with(|| {
                let ttk_a = ttks[a].unwrap_or(999.0);
                let ttk_b = ttks[b].unwrap_or(999.0);
                ttk_a
                    .partial_cmp(&ttk_b)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
    });

    let best_slot = order[0];
    let best_tier = weapons[best_slot]
        .get("displayTier")
        .and_then(|v| v.as_str())
        .unwrap_or("C")
        .to_string();
    let best_tier_idx = tier_rank_index(&best_tier);
    let best_perf = weapons[best_slot]
        .get("displayPerfection")
        .and_then(|v| v.as_i64())
        .unwrap_or(50);
    let best_score = scores[best_slot];

    let ranking: Vec<Value> = order
        .iter()
        .enumerate()
        .map(|(rank_pos, &slot_idx)| {
            let w = &weapons[slot_idx];
            let d_tier = w
                .get("displayTier")
                .and_then(|v| v.as_str())
                .unwrap_or("C");
            let d_perf = w
                .get("displayPerfection")
                .and_then(|v| v.as_i64())
                .unwrap_or(50);
            let t_idx = tier_rank_index(d_tier);
            json!({
                "rank": rank_pos + 1,
                "slotIdx": slot_idx,
                "id": w.get("id").and_then(|v| v.as_str()).unwrap_or(""),
                "displayName": names[slot_idx],
                "displayTier": d_tier,
                "displayPerfection": d_perf,
                "finalScore": scores[slot_idx],
                "statWins": stat_wins[slot_idx],
                "totalDimensions": active_dimensions,
                "winLabels": win_labels_per_slot[slot_idx],
                "scoreDeltaFromBest": round_dec(scores[slot_idx] - best_score, 2),
                "tierStepsFromBest": best_tier_idx - t_idx
            })
        })
        .collect();

    let verdict = if n >= 2 {
        let runner_slot = order[1];
        let runner_tier = weapons[runner_slot]
            .get("displayTier")
            .and_then(|v| v.as_str())
            .unwrap_or("C")
            .to_string();
        let runner_tier_idx = tier_rank_index(&runner_tier);
        let runner_perf = weapons[runner_slot]
            .get("displayPerfection")
            .and_then(|v| v.as_i64())
            .unwrap_or(50);
        let runner_score = scores[runner_slot];

        let tier_gap = best_tier_idx - runner_tier_idx;
        let score_gap = round_dec(best_score - runner_score, 2);
        let perf_gap = best_perf - runner_perf;
        let is_overall_tie = tier_gap == 0
            && score_gap.abs() < 0.01
            && stat_wins[best_slot] == stat_wins[runner_slot];

        let headline = if is_overall_tie {
            format!(
                "{} and {} are tied overall at Tier {} (score {}/100).",
                names[best_slot], names[runner_slot], best_tier, best_score
            )
        } else if tier_gap > 0 {
            let lvl_word = if tier_gap == 1 { "tier" } else { "tiers" };
            format!(
                "{} is better overall at Tier {} ({}% perfection, score {}), {} {} above {} (Tier {}).",
                names[best_slot],
                best_tier,
                best_perf,
                best_score,
                tier_gap,
                lvl_word,
                names[runner_slot],
                runner_tier
            )
        } else {
            let perf_note = if perf_gap > 0 {
                format!(", +{}% perfection", perf_gap)
            } else {
                String::new()
            };
            format!(
                "{} is better overall within Tier {} ({}% perfection, score {} vs {}, +{} pts{}).",
                names[best_slot],
                best_tier,
                best_perf,
                best_score,
                runner_score,
                score_gap,
                perf_note
            )
        };

        let mut reasons: Vec<String> = Vec::new();
        if !win_labels_per_slot[best_slot].is_empty() {
            reasons.push(format!(
                "{} leads outright in {} of {} combat metrics ({}).",
                names[best_slot],
                stat_wins[best_slot],
                active_dimensions,
                win_labels_per_slot[best_slot].join(", ")
            ));
        }

        if let Some(ref c_note) = stud_crossover_note {
            reasons.push(c_note.clone());
        }

        for &other_slot in &order[1..] {
            if !win_labels_per_slot[other_slot].is_empty() {
                reasons.push(format!(
                    "{} still holds a specific edge in {}, worth considering if your playstyle favors those stats.",
                    names[other_slot],
                    win_labels_per_slot[other_slot].join(", ")
                ));
            }
        }

        Some(json!({
            "isTie": is_overall_tie,
            "winnerSlot": best_slot,
            "winnerName": names[best_slot],
            "winnerTier": best_tier,
            "winnerPerfection": best_perf,
            "winnerScore": best_score,
            "winnerStatWins": stat_wins[best_slot],
            "totalDimensions": active_dimensions,
            "runnerUpSlot": runner_slot,
            "runnerUpName": names[runner_slot],
            "runnerUpTier": runner_tier,
            "tierGapSteps": tier_gap,
            "scoreMargin": score_gap,
            "headline": headline,
            "reasons": reasons
        }))
    } else {
        None
    };

    json!({
        "ranking": ranking,
        "rows": rows,
        "verdict": verdict,
        "studComparison": stud_comparison
    })
}
