pub mod archetype;
pub mod constants;
pub mod matcher;
pub mod parser;
pub mod scoring;
#[cfg(feature = "server")]
pub mod server;

use serde::Deserialize;
use serde_json::{json, Value};
use std::alloc::{alloc, dealloc, Layout};
use std::cell::RefCell;
use std::collections::BTreeMap;

use crate::parser::{
    format_all_weapons_copy_text, format_weapon_copy_text, infer_loadout_from_weapon_name,
    map_variant_text, parse_weapon_text_block, strip_discord_formatting,
};
use crate::scoring::{
    analyze_weapon_json, apply_fly_swatter, calibrate_thresholds_for_sub_loadout,
    compare_analyzed_weapons, compute_spread_metrics_value, compute_stud_analysis,
    compute_vampire_heal, extract_stats_map, json_to_opt_f64, parse_tier_to_approx_score,
    perfection_from_score, round_dec, score_stat, simulate_ttk_200, tier_from_score,
    SettingsInput, TraitsInput,
};

thread_local! {
    static LAST_OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[no_mangle]
pub extern "C" fn wasm_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let layout = Layout::from_size_align(len, 1).expect("valid layout");
    unsafe { alloc(layout) }
}

#[no_mangle]
pub extern "C" fn wasm_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let layout = Layout::from_size_align(len, 1).expect("valid layout");
    unsafe { dealloc(ptr, layout) }
}

#[no_mangle]
pub extern "C" fn wasm_last_ptr() -> *const u8 {
    LAST_OUTPUT.with(|buf| buf.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn wasm_last_len() -> usize {
    LAST_OUTPUT.with(|buf| buf.borrow().len())
}

fn set_output(bytes: Vec<u8>) {
    LAST_OUTPUT.with(|buf| {
        *buf.borrow_mut() = bytes;
    });
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScoreStatReq {
    value: Option<Value>,
    thresholds: Vec<f64>,
    #[serde(default)]
    lower_is_better: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PerfectionReq {
    score: f64,
    tier: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TtkReq {
    stats: Option<Value>,
    #[serde(default = "default_auto")]
    fire_mode: String,
}

fn default_auto() -> String {
    "Auto".to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TraitStatReq {
    stats: Option<Value>,
    #[serde(default)]
    level: u8,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalyzeReq {
    weapon: Value,
    #[serde(default)]
    settings: SettingsInput,
    traits: Option<TraitsInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalyzeBatchReq {
    weapons: Vec<Value>,
    #[serde(default)]
    settings: SettingsInput,
    traits: Option<TraitsInput>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CalibrateReq {
    weapons: Vec<Value>,
    #[serde(default)]
    settings: SettingsInput,
    loadout: String,
    subloadout: String,
    #[serde(default)]
    misc_subtype: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreviewStudReq {
    stats: Option<Value>,
    #[serde(default = "default_auto")]
    fire_mode: String,
    #[serde(default = "default_start_studs")]
    start_studs: f64,
    #[serde(default = "default_end_studs")]
    end_studs: f64,
    #[serde(default = "default_min_pct")]
    min_damage_pct: f64,
}

fn default_start_studs() -> f64 {
    50.0
}
fn default_end_studs() -> f64 {
    120.0
}
fn default_min_pct() -> f64 {
    60.0
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FormatAllReq {
    weapons: Vec<Value>,
    #[serde(default = "default_event_title")]
    event_title: String,
    #[serde(default = "default_event_mode")]
    mode: String,
    #[serde(default)]
    worth_note: String,
}

fn default_event_title() -> String {
    "Christmas Event".to_string()
}

fn default_event_mode() -> String {
    "Event".to_string()
}

pub fn dispatch(op: &str, payload: &str) -> Result<Value, String> {
    match op {
        "computeSpreadMetrics" => {
            let v: Value = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let sm = compute_spread_metrics_value(Some(&v));
            serde_json::to_value(sm).map_err(|e| e.to_string())
        }
        "scoreStat" => {
            let req: ScoreStatReq = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let val = json_to_opt_f64(req.value.as_ref());
            let s = score_stat(val, &req.thresholds, req.lower_is_better);
            Ok(json!(s))
        }
        "tierFromScore" => {
            let score: f64 = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            Ok(json!(tier_from_score(score)))
        }
        "perfectionFromScore" => {
            let req: PerfectionReq = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let p = perfection_from_score(req.score, req.tier.as_deref());
            Ok(json!(p))
        }
        "parseTierToApproxScore" => {
            let s: String = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            Ok(json!(parse_tier_to_approx_score(&s)))
        }
        "simulateTtk200" => {
            let req: TtkReq = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let stats = extract_stats_map(req.stats.as_ref());
            let sim = simulate_ttk_200(&stats, &req.fire_mode);
            serde_json::to_value(sim).map_err(|e| e.to_string())
        }
        "applyFlySwatter" => {
            let req: TraitStatReq = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let stats = extract_stats_map(req.stats.as_ref());
            let out: BTreeMap<String, Option<f64>> = apply_fly_swatter(&stats, req.level);
            serde_json::to_value(out).map_err(|e| e.to_string())
        }
        "computeVampireHeal" => {
            let req: TraitStatReq = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let stats = extract_stats_map(req.stats.as_ref());
            let res = compute_vampire_heal(&stats, req.level);
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "analyzeWeapon" => {
            let req: AnalyzeReq = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            Ok(analyze_weapon_json(&req.weapon, &req.settings, req.traits.as_ref()))
        }
        "analyzeWeaponsBatch" => {
            let req: AnalyzeBatchReq = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let out: Vec<Value> = req
                .weapons
                .iter()
                .map(|w| analyze_weapon_json(w, &req.settings, req.traits.as_ref()))
                .collect();
            Ok(Value::Array(out))
        }
        "stripDiscordFormatting" => {
            let line: String = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            Ok(json!(strip_discord_formatting(&line)))
        }
        "mapVariantText" => {
            let txt: String = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let (loadout, subloadout, limited) = map_variant_text(&txt);
            Ok(json!({ "loadout": loadout, "subloadout": subloadout, "limited": limited }))
        }
        "inferLoadoutFromWeaponName" => {
            let name: String = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let (loadout, subloadout) = infer_loadout_from_weapon_name(&name);
            Ok(json!({ "loadout": loadout, "subloadout": subloadout }))
        }
        "parseWeaponTextBlock" => {
            let raw: String = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let parsed = parse_weapon_text_block(&raw);
            serde_json::to_value(parsed).map_err(|e| e.to_string())
        }
        "calibrateThresholdsForSubLoadout" => {
            let req: CalibrateReq = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let res = calibrate_thresholds_for_sub_loadout(
                &req.weapons,
                &req.settings,
                &req.loadout,
                &req.subloadout,
                req.misc_subtype.as_deref(),
            );
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "defaultCalibrationFor" => {
            let key: String = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            Ok(json!({
                "thresholds": crate::constants::default_thresholds_for(&key),
                "weights": crate::constants::default_weights_for(&key)
            }))
        }
        "formatWeaponCopyText" => {
            let w: Value = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            Ok(json!(format_weapon_copy_text(&w)))
        }
        "formatAllWeaponsCopyText" => {
            let req: FormatAllReq = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            Ok(json!(format_all_weapons_copy_text(
                &req.weapons,
                &req.event_title,
                &req.mode,
                &req.worth_note
            )))
        }
        "compareWeaponsVerdict" => {
            let weapons: Vec<Value> = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            Ok(compare_analyzed_weapons(&weapons))
        }
        "previewStudConfig" => {
            let req: PreviewStudReq = serde_json::from_str(payload).map_err(|e| e.to_string())?;
            let stats = extract_stats_map(req.stats.as_ref());
            let sa = compute_stud_analysis(
                &stats,
                &req.fire_mode,
                req.start_studs,
                req.end_studs,
                req.min_damage_pct,
            );
            let mult = sa.min_damage_pct / 100.0;
            let after_dps = stats.get("dps").and_then(|v| *v).map(|v| round_dec(v * mult, 2));
            let after_body = stats.get("body").and_then(|v| *v).map(|v| round_dec(v * mult, 2));
            let after_hs = stats.get("hs").and_then(|v| *v).map(|v| round_dec(v * mult, 2));
            Ok(json!({
                "studAnalysis": sa,
                "afterStats": {
                    "dps": after_dps,
                    "body": after_body,
                    "hs": after_hs
                }
            }))
        }
        _ => Err(format!("Unknown operation: {}", op)),
    }
}

#[no_mangle]
pub extern "C" fn wasm_call(
    op_ptr: *const u8,
    op_len: usize,
    arg_ptr: *const u8,
    arg_len: usize,
) -> i32 {
    let op_bytes = unsafe { std::slice::from_raw_parts(op_ptr, op_len) };
    let arg_bytes = unsafe { std::slice::from_raw_parts(arg_ptr, arg_len) };

    let op = match std::str::from_utf8(op_bytes) {
        Ok(s) => s,
        Err(e) => {
            set_output(format!("{{\"error\":\"{}\"}}", e).into_bytes());
            return 1;
        }
    };
    let payload = match std::str::from_utf8(arg_bytes) {
        Ok(s) => s,
        Err(e) => {
            set_output(format!("{{\"error\":\"{}\"}}", e).into_bytes());
            return 1;
        }
    };

    match dispatch(op, payload) {
        Ok(val) => match serde_json::to_vec(&val) {
            Ok(bytes) => {
                set_output(bytes);
                0
            }
            Err(e) => {
                set_output(format!("{{\"error\":\"{}\"}}", e).into_bytes());
                1
            }
        },
        Err(msg) => {
            set_output(json!({ "error": msg }).to_string().into_bytes());
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scoring::SettingsInput;

    #[test]
    fn spread_and_tiers_match_spec() {
        let sm = compute_spread_metrics_value(Some(&json!([0, 0.45, 0.9, 1.35, 1.8, 2.25, 2.25, 2.25, 2.25, 2.25]))).unwrap();
        assert_eq!(sm.spread_max, 2.25);
        assert_eq!(sm.cap_bar, Some(6));
        assert!(!sm.is_summary);

        assert_eq!(tier_from_score(36.0), "C");
        assert_eq!(perfection_from_score(36.0, Some("C")), 50);
        assert_eq!(tier_from_score(98.0), "WTF+");
        assert_eq!(perfection_from_score(0.0, Some("F")), 1);
    }

    #[test]
    fn ttk_and_traits_work() {
        let mut stats = BTreeMap::new();
        stats.insert("dps".to_string(), Some(500.0));
        stats.insert("body".to_string(), Some(50.0));
        stats.insert("hs".to_string(), Some(100.0));
        stats.insert("rps".to_string(), Some(10.0));
        stats.insert("ammo".to_string(), Some(30.0));

        let boosted = apply_fly_swatter(&stats, 3);
        assert_eq!(boosted["body"], Some(60.0));
        assert_eq!(boosted["hs"], Some(120.0));
        assert_eq!(boosted["dps"], Some(600.0));

        let vamp = compute_vampire_heal(&boosted, 2).unwrap();
        assert_eq!(vamp.heal_body, Some(12.0));
        assert_eq!(vamp.heal_head, Some(24.0));
        assert_eq!(vamp.heal_per_sec, Some(120.0));

        let ttk_fast = simulate_ttk_200(&BTreeMap::from([
            ("body".to_string(), Some(250.0)),
            ("hs".to_string(), Some(300.0)),
            ("rps".to_string(), Some(1.4)),
            ("ammo".to_string(), Some(10.0)),
        ]), "Auto").unwrap();
        assert_eq!(ttk_fast.shots_body, 1);
        assert_eq!(ttk_fast.ttk_avg, 0.0);
        assert_eq!(ttk_fast.ttk_bonus, 8.0);
    }

    #[test]
    fn parser_and_shotgun_calibration_work() {
        let raw = [
            "Event 101 Analyze",
            "# Halloween Event",
            "Emerald Gaze of the Mummy - Variant: Primary Rifle",
            "Tier SS+ -5%",
            "Stats: DPS: 549 (A), Body: 50 (A), HS: 85 (A+), RPS: 11 (A), Spread: 0.8 (S)",
            "-# Obtainable: Halloween Crate",
            "# OP Weapon",
            "Sunforge Shards - Variant: Secondary Misc",
            "Tier S+",
            "Stats: DPS: 450 (S), Body: 150 (SS), HS: 240 (WTF+), RPS: 3 (SS), Spread: 2.5 (B)",
            "Worth Buat diambil? AMBIL GAS",
            "Bundle 101 Analyze",
            "# Solaris Aegis Bundle",
            "Solaris Aegis Scar",
            "Tier B-",
            "Stats: DPS: 533, Body: 48, HS: 80, RPS: 11.1, Spread: 1.5",
            "Solaris Aegis SMG",
            "Tier C",
            "Stats: DPS: 617 (A), Body: 37 (B), HS: 55 (B), RPS: 16.7 (S), Spread: 3.9 (F)",
            "Solaris Aegis Sniper",
            "Tier WTF+",
            "Stats: DPS: 214 (S), Body: 150 (B), HS: 300 (B), RPS: 1.4 (B), Ammo: 5 (B)",
        ].join("\n");

        let parsed = parse_weapon_text_block(&raw);
        assert_eq!(parsed.len(), 5);
        assert_eq!(parsed[0].reviewer_tier, "SS+");
        assert_eq!(parsed[0].reviewer_perfection, Some(5.0));
        assert_eq!(parsed[0].obtainable, "Halloween Crate");
        assert_eq!(parsed[1].reviewer_tier, "S+");
        assert_eq!(parsed[2].name, "Solaris Aegis Scar");
        assert_eq!(parsed[2].reviewer_tier, "B-");
        assert_eq!(parsed[3].subloadout, "SMG");
        assert_eq!(parsed[4].subloadout, "Sniper");
        assert_eq!(parsed[4].reviewer_tier, "WTF+");

        let cal = calibrate_thresholds_for_sub_loadout(
            &[
                json!({ "id": "sg1", "name": "SG1", "loadout": "Primary", "subloadout": "Shotgun", "reviewerTier": "C", "stats": { "dps": 420 }, "spread": 2.5 }),
                json!({ "id": "sg2", "name": "SG2", "loadout": "Primary", "subloadout": "Shotgun", "reviewerTier": "WTF+", "stats": { "dps": 650 }, "spread": 8.0 }),
            ],
            &SettingsInput::default(),
            "Primary",
            "Shotgun",
            None,
        );
        let sp = &cal.thresholds["spread"];
        assert!(sp[sp.len() - 1] > sp[0]);

        // Infinite Ammo (INF) end-to-end verification
        let inf_analyzed = analyze_weapon_json(
            &json!({
                "id": "w-fiery",
                "name": "Fiery Road Rager",
                "loadout": "Primary",
                "subloadout": "Sniper",
                "fireMode": "Semi",
                "stats": { "dps": 286, "body": 200, "hs": 300, "rps": 1.4, "ammo": "INF" },
                "spread": [0,0,0,0,0,0,0,0,0,0]
            }),
            &SettingsInput::default(),
            None,
        );
        assert_eq!(inf_analyzed["baseEval"]["statResults"]["ammo"]["value"], json!(-1.0));
        assert_eq!(inf_analyzed["baseEval"]["statResults"]["ammo"]["tier"], json!("WTF+"));
        assert_eq!(inf_analyzed["baseEval"]["statResults"]["ammo"]["score"], json!(100.0));
        let copy_txt = format_weapon_copy_text(&inf_analyzed);
        assert!(copy_txt.contains("Ammo: INF (WTF+)"));
        let reparsed = parse_weapon_text_block(&copy_txt);
        assert_eq!(reparsed[0].stats["ammo"], Some(-1.0));
    }
}
