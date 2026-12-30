//! Misc sub-categories (archetypes) and weapon rarity.
//!
//! Primary Misc and Secondary Misc hold very different weapons (a bow, a
//! minigun, a drill...). Each archetype gets its own calibration key
//! (`Primary:Misc:minigun`), its own thresholds and weights, its own spread
//! direction, and a firing mechanic that changes the 200 HP TTK simulation.

use std::collections::BTreeMap;

use crate::constants::STAT_KEYS;

#[derive(Debug, Clone, Copy)]
pub struct ArchetypeDef {
    pub id: &'static str,
    pub loadout: &'static str,
    pub label: &'static str,
    pub summary: &'static str,
    pub default_fire_mode: &'static str,
    /// true = larger spread is better (pellet coverage, like shotguns)
    pub spread_ascending: bool,
    /// Multiplies the global TTK thresholds. Slow-by-design weapons get >1.
    pub ttk_scale: f64,
    /// Seconds before the first bullet leaves the barrel (minigun spin-up).
    pub spin_up: f64,
    /// How much of the spin-up counts in the scored TTK (0..1).
    pub spin_up_weight: f64,
    /// Extra delay between two shots (arrow draw / nock).
    pub per_shot_delay: f64,
    /// Seconds to load one shell. Used when ammo is known and runs out.
    pub shell_reload: f64,
    /// Extra splash damage as a fraction of the hit damage (raygun = 1.0).
    pub explosion_mult: f64,
    pub range_class: &'static str,
    /// Flat score shift for engagement range (contact weapons lose points).
    pub range_adjust: f64,
    pub allows_stud: bool,
}

const fn def(
    id: &'static str,
    loadout: &'static str,
    label: &'static str,
    summary: &'static str,
    default_fire_mode: &'static str,
    spread_ascending: bool,
    ttk_scale: f64,
) -> ArchetypeDef {
    ArchetypeDef {
        id,
        loadout,
        label,
        summary,
        default_fire_mode,
        spread_ascending,
        ttk_scale,
        spin_up: 0.0,
        spin_up_weight: 0.0,
        per_shot_delay: 0.0,
        shell_reload: 0.0,
        explosion_mult: 0.0,
        range_class: "mid",
        range_adjust: 0.0,
        allows_stud: false,
    }
}

pub const ARCHETYPES: [ArchetypeDef; 12] = [
    // ---- Primary Misc ----
    ArchetypeDef {
        per_shot_delay: 0.2,
        range_class: "long",
        ..def("bow", "Primary", "Bow", "Shoot, nock the next arrow, shoot. Delay between arrows.", "Semi", false, 1.9)
    },
    ArchetypeDef {
        shell_reload: 0.35,
        range_class: "mid",
        ..def("explosive", "Primary", "Explosive", "Blast, reload, blast. Shells load one by one.", "Semi", false, 1.4)
    },
    ArchetypeDef {
        range_class: "long",
        ..def("semi_laser", "Primary", "Semi Laser", "Long range beam, tap one shot at a time.", "Semi", false, 1.2)
    },
    ArchetypeDef {
        range_class: "long",
        ..def("auto_laser", "Primary", "Auto Laser", "Long range beam you can hold and spam.", "Auto", false, 1.0)
    },
    ArchetypeDef {
        range_class: "short",
        allows_stud: true,
        ..def("shotgun", "Primary", "Shotgun", "Pellet spread like a regular shotgun.", "Auto", true, 1.0)
    },
    ArchetypeDef {
        spin_up: 3.0,
        spin_up_weight: 0.08,
        range_class: "mid",
        ..def("minigun", "Primary", "Minigun", "3 second spin-up before the first bullet.", "Auto", false, 1.0)
    },
    // ---- Secondary Misc ----
    ArchetypeDef {
        range_class: "contact",
        range_adjust: -5.0,
        ..def("drill", "Secondary", "Drill", "Contact range only, has to touch the enemy.", "Auto", false, 1.0)
    },
    ArchetypeDef {
        explosion_mult: 1.0,
        range_class: "mid",
        ..def("raygun", "Secondary", "Raygun", "Semi, each hit explodes for the same damage again.", "Semi", false, 1.25)
    },
    ArchetypeDef {
        range_class: "mid",
        ..def("one_tap", "Secondary", "One-Tap", "Semi you can spam, no explosion.", "Semi", false, 1.25)
    },
    ArchetypeDef {
        range_class: "short",
        ..def("one_tap_spread", "Secondary", "One-Tap Spread", "Semi, several projectiles per tap that scatter.", "Semi", false, 1.25)
    },
    ArchetypeDef {
        range_class: "short",
        range_adjust: -2.0,
        allows_stud: true,
        ..def("thrower", "Secondary", "Thrower", "Mini shotgun with a short reach.", "Semi", true, 1.0)
    },
    ArchetypeDef {
        shell_reload: 0.4,
        range_class: "mid",
        ..def("bomb", "Secondary", "Bomb", "Semi, few rounds, RPG-like blast but smaller.", "Semi", false, 1.7)
    },
];

pub fn find_archetype(loadout: &str, id: &str) -> Option<&'static ArchetypeDef> {
    ARCHETYPES.iter().find(|a| a.loadout == loadout && a.id == id)
}

pub fn archetype_key(loadout: &str, id: &str) -> String {
    format!("{}:Misc:{}", loadout, id)
}

/// Explicit `miscSubtype` wins. Otherwise guess from the name, then stats.
/// Returns (id, inferred).
pub fn resolve_misc_subtype(
    loadout: &str,
    explicit: Option<&str>,
    name: &str,
    stats: &BTreeMap<String, Option<f64>>,
    spread_eff: Option<f64>,
) -> Option<(&'static str, bool)> {
    if let Some(e) = explicit.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if let Some(a) = find_archetype(loadout, e) {
            return Some((a.id, false));
        }
    }
    let n = name.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| n.contains(w));
    let g = |k: &str| stats.get(k).and_then(|v| *v);
    let rps = g("rps").unwrap_or(0.0);
    let dps = g("dps").unwrap_or(0.0);
    let body = g("body").unwrap_or(0.0);
    let spread = spread_eff.unwrap_or(0.0);

    let id = if loadout == "Primary" {
        if has(&["minigun", "gatling"]) {
            "minigun"
        } else if has(&["bow", "crossbow", "arrow"]) {
            "bow"
        } else if has(&["launcher", "rpg", "grenade", "rocket", "bazooka", "mortar", "explosive"]) {
            "explosive"
        } else if has(&["railgun", "rail gun"]) {
            "semi_laser"
        } else if has(&["starbeamer", "beam", "laser", "raygun", "ray gun", "plasma"]) {
            if rps >= 6.0 { "auto_laser" } else { "semi_laser" }
        } else if has(&["prisoner", "shotgun", "scatter", "blunderbuss"]) || spread >= 3.5 {
            "shotgun"
        } else if rps >= 15.0 && dps >= 650.0 {
            "minigun"
        } else if rps >= 6.0 {
            "auto_laser"
        } else if body >= 120.0 {
            "explosive"
        } else {
            "semi_laser"
        }
    } else if has(&["drill", "chainsaw", "saw"]) {
        "drill"
    } else if has(&["raygun", "ray gun", "blaster ray", "zapper"]) {
        "raygun"
    } else if has(&["bomb", "grenade", "dynamite", "pie", "snowball", "c4"]) {
        "bomb"
    } else if has(&["thrower", "flame", "torch"]) {
        "thrower"
    } else if has(&["shards", "scatter", "fan", "spread"]) || spread >= 2.25 {
        "one_tap_spread"
    } else if rps >= 6.0 && spread < 1.0 && body < 60.0 {
        "drill"
    } else {
        "one_tap"
    };
    Some((id, true))
}

fn build(
    dps: [f64; 10],
    body: [f64; 10],
    hs: [f64; 10],
    rps: [f64; 10],
    ammo: [f64; 10],
    spread: [f64; 10],
) -> BTreeMap<String, Vec<f64>> {
    let mut m = BTreeMap::new();
    m.insert("dps".to_string(), dps.to_vec());
    m.insert("body".to_string(), body.to_vec());
    m.insert("hs".to_string(), hs.to_vec());
    m.insert("rps".to_string(), rps.to_vec());
    m.insert("ammo".to_string(), ammo.to_vec());
    m.insert("spread".to_string(), spread.to_vec());
    m.insert("half".to_string(), vec![95.0, 70.0, 50.0, 38.0, 25.0, 15.0, 8.0, 4.0, 1.0, 0.0]);
    m
}

const SPREAD_TIGHT: [f64; 10] = [3.0, 2.0, 1.5, 1.0, 0.6, 0.35, 0.2, 0.1, 0.05, 0.0];
const SPREAD_STD: [f64; 10] = [4.5, 3.0, 2.25, 1.5, 1.0, 0.75, 0.5, 0.25, 0.1, 0.0];
const SPREAD_LOOSE: [f64; 10] = [7.0, 5.5, 4.5, 3.5, 2.8, 2.2, 1.6, 1.0, 0.5, 0.0];
const SPREAD_PELLET: [f64; 10] = [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 5.5, 8.0];

/// Calibrated thresholds per archetype. Anchors come from the reviewer data:
/// Mistletoe Minigun SS+, Starcharm Minigun S, Evergreen Starbeamer WTF,
/// Permafrost Prisoner SS+, Slime Launcher A, Turkey Bone Railgun B,
/// Starcharm Throwing Daggers WTF, Sunforge Shards S.
pub fn archetype_thresholds(loadout: &str, id: &str) -> Option<BTreeMap<String, Vec<f64>>> {
    let t = match (loadout, id) {
        ("Primary", "bow") => build(
            [60.0, 90.0, 110.0, 130.0, 150.0, 170.0, 190.0, 210.0, 240.0, 280.0],
            [50.0, 70.0, 85.0, 100.0, 115.0, 130.0, 150.0, 170.0, 200.0, 250.0],
            [80.0, 110.0, 140.0, 165.0, 190.0, 215.0, 240.0, 270.0, 300.0, 360.0],
            [0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.7, 2.0, 2.4, 3.0],
            [0.5, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0, 15.0],
            SPREAD_TIGHT,
        ),
        ("Primary", "explosive") => build(
            [120.0, 170.0, 210.0, 250.0, 290.0, 330.0, 370.0, 420.0, 480.0, 560.0],
            [60.0, 85.0, 105.0, 125.0, 150.0, 175.0, 200.0, 230.0, 270.0, 320.0],
            [60.0, 85.0, 105.0, 125.0, 150.0, 175.0, 200.0, 230.0, 270.0, 320.0],
            [0.5, 0.8, 1.1, 1.5, 2.0, 2.5, 3.0, 3.6, 4.4, 5.5],
            [0.5, 1.0, 2.0, 3.0, 4.0, 6.0, 8.0, 10.0, 14.0, 20.0],
            SPREAD_STD,
        ),
        ("Primary", "semi_laser") => build(
            [110.0, 150.0, 180.0, 210.0, 240.0, 270.0, 310.0, 350.0, 400.0, 470.0],
            [50.0, 70.0, 88.0, 106.0, 126.0, 146.0, 170.0, 200.0, 240.0, 290.0],
            [70.0, 100.0, 128.0, 156.0, 186.0, 216.0, 250.0, 285.0, 325.0, 375.0],
            [0.6, 1.0, 1.4, 1.9, 2.5, 3.1, 3.8, 4.8, 5.8, 7.5],
            [1.0, 3.0, 5.0, 8.0, 12.0, 16.0, 20.0, 25.0, 30.0, 40.0],
            SPREAD_TIGHT,
        ),
        ("Primary", "auto_laser") => build(
            [300.0, 400.0, 470.0, 530.0, 580.0, 630.0, 667.0, 700.0, 750.0, 830.0],
            [18.0, 26.0, 32.0, 37.0, 42.0, 46.0, 50.0, 54.0, 60.0, 70.0],
            [25.0, 36.0, 44.0, 50.0, 56.0, 61.0, 65.0, 70.0, 78.0, 90.0],
            [4.0, 6.0, 7.5, 9.0, 10.5, 12.0, 13.3, 14.5, 16.0, 18.0],
            [10.0, 20.0, 30.0, 40.0, 50.0, 60.0, 75.0, 90.0, 120.0, 160.0],
            SPREAD_STD,
        ),
        ("Primary", "shotgun") => build(
            [160.0, 220.0, 270.0, 320.0, 360.0, 400.0, 440.0, 480.0, 530.0, 600.0],
            [10.0, 14.0, 18.0, 22.0, 26.0, 30.0, 34.0, 39.0, 45.0, 56.0],
            [15.0, 22.0, 29.0, 36.0, 43.0, 50.0, 57.0, 64.0, 73.0, 88.0],
            [1.0, 2.0, 4.0, 6.0, 8.0, 9.5, 10.5, 11.5, 13.0, 15.0],
            [4.0, 8.0, 12.0, 18.0, 24.0, 28.0, 32.0, 38.0, 46.0, 60.0],
            SPREAD_PELLET,
        ),
        ("Primary", "minigun") => build(
            [350.0, 450.0, 530.0, 600.0, 700.0, 760.0, 800.0, 825.0, 860.0, 920.0],
            [20.0, 28.0, 34.0, 40.0, 45.0, 48.0, 50.0, 53.0, 58.0, 65.0],
            [30.0, 40.0, 48.0, 55.0, 61.0, 65.0, 68.0, 72.0, 78.0, 88.0],
            [6.0, 8.0, 10.0, 12.0, 13.5, 15.0, 16.0, 17.0, 18.5, 20.0],
            [30.0, 50.0, 70.0, 90.0, 110.0, 130.0, 150.0, 180.0, 220.0, 300.0],
            [4.0, 3.2, 2.6, 2.3, 2.15, 2.0, 1.9, 1.75, 1.5, 1.0],
        ),
        ("Secondary", "drill") => build(
            [250.0, 350.0, 450.0, 550.0, 650.0, 750.0, 850.0, 950.0, 1100.0, 1300.0],
            [10.0, 15.0, 20.0, 25.0, 30.0, 35.0, 40.0, 50.0, 60.0, 75.0],
            [12.0, 18.0, 24.0, 30.0, 36.0, 42.0, 50.0, 60.0, 72.0, 90.0],
            [4.0, 6.0, 8.0, 10.0, 12.0, 14.0, 16.0, 18.0, 20.0, 24.0],
            [10.0, 20.0, 40.0, 60.0, 80.0, 100.0, 130.0, 160.0, 200.0, 300.0],
            SPREAD_LOOSE,
        ),
        ("Secondary", "raygun") => build(
            [100.0, 150.0, 200.0, 250.0, 300.0, 350.0, 400.0, 460.0, 530.0, 620.0],
            [25.0, 35.0, 45.0, 55.0, 65.0, 75.0, 90.0, 105.0, 125.0, 150.0],
            [35.0, 50.0, 65.0, 80.0, 95.0, 110.0, 130.0, 150.0, 175.0, 210.0],
            [1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 5.0, 6.0, 7.5],
            [2.0, 4.0, 6.0, 8.0, 10.0, 12.0, 15.0, 18.0, 22.0, 30.0],
            SPREAD_STD,
        ),
        ("Secondary", "one_tap") => build(
            [200.0, 290.0, 350.0, 400.0, 440.0, 470.0, 520.0, 600.0, 700.0, 820.0],
            [40.0, 70.0, 90.0, 110.0, 125.0, 138.0, 150.0, 170.0, 200.0, 240.0],
            [60.0, 100.0, 130.0, 150.0, 165.0, 180.0, 195.0, 215.0, 235.0, 260.0],
            [1.0, 1.5, 2.0, 2.3, 2.6, 2.8, 3.0, 3.6, 4.4, 5.5],
            [1.0, 3.0, 5.0, 8.0, 12.0, 16.0, 22.0, 30.0, 40.0, 55.0],
            SPREAD_STD,
        ),
        ("Secondary", "one_tap_spread") => build(
            [200.0, 290.0, 350.0, 400.0, 440.0, 470.0, 520.0, 600.0, 700.0, 820.0],
            [40.0, 70.0, 90.0, 110.0, 125.0, 138.0, 150.0, 170.0, 200.0, 240.0],
            [60.0, 100.0, 130.0, 150.0, 165.0, 180.0, 195.0, 215.0, 235.0, 260.0],
            [1.0, 1.5, 2.0, 2.3, 2.6, 2.8, 3.0, 3.6, 4.4, 5.5],
            [1.0, 3.0, 5.0, 8.0, 12.0, 16.0, 22.0, 30.0, 40.0, 55.0],
            SPREAD_LOOSE,
        ),
        ("Secondary", "thrower") => build(
            [150.0, 220.0, 280.0, 340.0, 400.0, 460.0, 520.0, 580.0, 650.0, 750.0],
            [20.0, 35.0, 50.0, 70.0, 90.0, 110.0, 130.0, 150.0, 180.0, 220.0],
            [25.0, 45.0, 65.0, 90.0, 115.0, 140.0, 165.0, 190.0, 225.0, 270.0],
            [0.8, 1.2, 1.6, 2.0, 2.5, 3.0, 4.0, 5.0, 6.5, 8.0],
            [2.0, 3.0, 4.0, 6.0, 8.0, 10.0, 12.0, 15.0, 20.0, 30.0],
            SPREAD_PELLET,
        ),
        ("Secondary", "bomb") => build(
            [80.0, 120.0, 160.0, 200.0, 240.0, 280.0, 320.0, 370.0, 430.0, 500.0],
            [40.0, 60.0, 80.0, 100.0, 120.0, 140.0, 165.0, 190.0, 220.0, 260.0],
            [40.0, 60.0, 80.0, 100.0, 120.0, 140.0, 165.0, 190.0, 220.0, 260.0],
            [0.3, 0.5, 0.8, 1.1, 1.4, 1.8, 2.2, 2.7, 3.3, 4.0],
            [0.5, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0, 6.0, 8.0, 12.0],
            SPREAD_STD,
        ),
        _ => return None,
    };
    Some(t)
}

/// Weights per archetype in STAT_KEYS order: dps, body, hs, rps, ammo, spread, half.
pub fn archetype_weights(loadout: &str, id: &str) -> Option<BTreeMap<String, f64>> {
    let vals: [f64; 7] = match (loadout, id) {
        ("Primary", "bow") => [20.0, 25.0, 25.0, 10.0, 5.0, 15.0, 0.0],
        ("Primary", "explosive") => [30.0, 30.0, 5.0, 15.0, 10.0, 10.0, 0.0],
        ("Primary", "semi_laser") => [25.0, 20.0, 25.0, 15.0, 5.0, 10.0, 0.0],
        ("Primary", "auto_laser") => [35.0, 10.0, 10.0, 15.0, 5.0, 25.0, 0.0],
        ("Primary", "shotgun") => [30.0, 15.0, 15.0, 15.0, 10.0, 15.0, 0.0],
        ("Primary", "minigun") => [35.0, 10.0, 10.0, 20.0, 5.0, 20.0, 0.0],
        ("Secondary", "drill") => [45.0, 10.0, 5.0, 25.0, 15.0, 0.0, 0.0],
        ("Secondary", "raygun") => [25.0, 25.0, 15.0, 15.0, 10.0, 10.0, 0.0],
        ("Secondary", "one_tap") => [30.0, 15.0, 15.0, 15.0, 10.0, 15.0, 0.0],
        ("Secondary", "one_tap_spread") => [30.0, 15.0, 15.0, 15.0, 10.0, 15.0, 0.0],
        ("Secondary", "thrower") => [30.0, 20.0, 15.0, 15.0, 10.0, 10.0, 0.0],
        ("Secondary", "bomb") => [25.0, 35.0, 5.0, 15.0, 15.0, 5.0, 0.0],
        _ => return None,
    };
    let mut m = BTreeMap::new();
    for (k, v) in STAT_KEYS.iter().zip(vals.iter()) {
        m.insert((*k).to_string(), *v);
    }
    Some(m)
}

pub const RARITIES: [&str; 7] = ["Secret", "Mythic", "Legendary", "Epic", "Rare", "Uncommon", "Common"];

pub fn normalize_rarity(raw: &str) -> Option<&'static str> {
    let r = raw.trim().to_lowercase();
    RARITIES.iter().copied().find(|x| x.to_lowercase() == r)
}
