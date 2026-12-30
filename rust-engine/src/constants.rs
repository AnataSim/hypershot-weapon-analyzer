use std::collections::BTreeMap;

pub const TIERS: [&str; 11] = [
    "F", "E", "D", "C", "B", "A", "S", "SS", "SS+", "WTF", "WTF+",
];

pub const STAT_KEYS: [&str; 7] = ["dps", "body", "hs", "rps", "ammo", "spread", "half"];

pub const THRESHOLD_SCORES: [f64; 10] = [5.0, 25.0, 36.0, 48.0, 60.0, 71.0, 80.5, 88.5, 94.5, 98.5];

pub const TTK_THRESHOLDS: [f64; 10] = [0.95, 0.70, 0.55, 0.45, 0.36, 0.30, 0.25, 0.20, 0.14, 0.0];

pub fn stat_label(key: &str) -> &'static str {
    match key {
        "dps" => "DPS",
        "body" => "Body",
        "hs" => "HS",
        "rps" => "RPS",
        "ammo" => "Ammo",
        "spread" => "Spread",
        "half" => "Half",
        _ => "",
    }
}

pub fn tier_range(tier: &str) -> Option<(f64, f64)> {
    match tier {
        "F" => Some((0.0, 10.0)),
        "E" => Some((10.0, 20.0)),
        "D" => Some((20.0, 30.0)),
        "C" => Some((30.0, 42.0)),
        "B" => Some((42.0, 54.0)),
        "A" => Some((54.0, 66.0)),
        "S" => Some((66.0, 76.0)),
        "SS" => Some((76.0, 85.0)),
        "SS+" => Some((85.0, 92.0)),
        "WTF" => Some((92.0, 97.0)),
        "WTF+" => Some((97.0, 100.0)),
        _ => None,
    }
}

pub fn fly_swatter_rate(level: u8) -> f64 {
    match level {
        1 => 0.10,
        2 => 0.15,
        3 => 0.20,
        _ => 0.0,
    }
}

pub fn vampire_rate(level: u8) -> f64 {
    match level {
        1 => 0.10,
        2 => 0.20,
        3 => 0.30,
        _ => 0.0,
    }
}

/// Splits "Primary:Misc:minigun" into ("Primary", "minigun").
fn split_archetype_key(key: &str) -> Option<(&str, &str)> {
    let mut parts = key.split(':');
    let lo = parts.next()?;
    let sub = parts.next()?;
    let arch = parts.next()?;
    if sub == "Misc" {
        Some((lo, arch))
    } else {
        None
    }
}

pub fn default_weights_for(key: &str) -> BTreeMap<String, f64> {
    if let Some((lo, arch)) = split_archetype_key(key) {
        if let Some(w) = crate::archetype::archetype_weights(lo, arch) {
            return w;
        }
        return default_weights_for(&format!("{}:Misc", lo));
    }
    let vals: [f64; 7] = match key {
        "Primary:Rifle" | "Primary:SMG" | "Secondary:Pistol" | "Secondary:Automatic" => {
            [35.0, 10.0, 10.0, 15.0, 5.0, 20.0, 5.0]
        }
        "Primary:Sniper" | "Primary:Shotgun" | "Secondary:Shotgun" => {
            [20.0, 20.0, 25.0, 10.0, 10.0, 15.0, 0.0]
        }
        "Primary:Misc" | "Secondary:Misc" => [30.0, 15.0, 15.0, 15.0, 10.0, 15.0, 0.0],
        _ => [35.0, 10.0, 10.0, 15.0, 5.0, 20.0, 5.0],
    };
    let mut map = BTreeMap::new();
    for (k, v) in STAT_KEYS.iter().zip(vals.iter()) {
        map.insert((*k).to_string(), *v);
    }
    map
}

pub fn default_thresholds_for(key: &str) -> BTreeMap<String, Vec<f64>> {
    if let Some((lo, arch)) = split_archetype_key(key) {
        if let Some(t) = crate::archetype::archetype_thresholds(lo, arch) {
            return t;
        }
        return default_thresholds_for(&format!("{}:Misc", lo));
    }
    let half = vec![95.0, 70.0, 50.0, 38.0, 25.0, 15.0, 8.0, 4.0, 1.0, 0.0];
    let spread_std = vec![4.5, 3.0, 2.25, 1.5, 1.0, 0.75, 0.5, 0.25, 0.1, 0.0];
    let spread_sg = vec![0.5, 1.5, 2.25, 3.2, 4.2, 5.2, 6.0, 6.8, 7.4, 8.0];

    let (dps, body, hs, rps, ammo, spread) = match key {
        "Primary:Rifle" => (
            vec![320.0, 410.0, 467.0, 526.0, 549.0, 558.0, 575.0, 600.0, 680.0, 760.0],
            vec![25.0, 35.0, 42.0, 46.0, 50.0, 56.0, 62.0, 68.0, 72.0, 75.0],
            vec![40.0, 52.0, 60.0, 68.0, 78.0, 85.0, 92.0, 100.0, 110.0, 120.0],
            vec![6.0, 8.0, 9.0, 10.2, 11.0, 12.0, 12.8, 13.8, 14.5, 16.0],
            vec![12.0, 18.0, 24.0, 28.0, 30.0, 33.0, 36.0, 40.0, 50.0, 60.0],
            spread_std,
        ),
        "Primary:SMG" => (
            vec![420.0, 500.0, 550.0, 590.0, 625.0, 720.0, 800.0, 845.0, 873.0, 920.0],
            vec![20.0, 28.0, 37.0, 44.0, 48.0, 52.0, 56.0, 60.0, 65.0, 72.0],
            vec![30.0, 42.0, 52.0, 58.0, 63.0, 68.0, 72.0, 78.0, 85.0, 95.0],
            vec![8.0, 10.0, 11.5, 13.0, 14.5, 16.5, 17.3, 17.8, 18.2, 20.0],
            vec![20.0, 25.0, 30.0, 34.0, 38.0, 40.0, 45.0, 50.0, 60.0, 75.0],
            spread_std,
        ),
        "Primary:Shotgun" => (
            vec![260.0, 360.0, 420.0, 480.0, 520.0, 550.0, 575.0, 600.0, 640.0, 700.0],
            vec![40.0, 50.0, 60.0, 90.0, 140.0, 200.0, 260.0, 300.0, 350.0, 420.0],
            vec![45.0, 55.0, 60.0, 100.0, 160.0, 240.0, 310.0, 368.0, 420.0, 500.0],
            vec![0.8, 1.1, 1.3, 1.7, 2.5, 4.0, 6.0, 8.0, 10.0, 12.0],
            vec![2.0, 4.0, 6.0, 8.0, 12.0, 20.0, 32.0, 45.0, 60.0, 80.0],
            spread_sg,
        ),
        "Primary:Sniper" => (
            vec![130.0, 183.0, 214.0, 240.0, 265.0, 290.0, 315.0, 340.0, 357.0, 400.0],
            vec![95.0, 130.0, 150.0, 170.0, 190.0, 210.0, 230.0, 245.0, 250.0, 280.0],
            vec![180.0, 240.0, 270.0, 280.0, 290.0, 295.0, 298.0, 300.0, 320.0, 360.0],
            vec![0.7, 1.1, 1.4, 1.5, 1.7, 2.0, 2.3, 2.7, 3.2, 4.0],
            vec![1.0, 3.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0, 12.0, 15.0],
            spread_std,
        ),
        "Primary:Misc" => (
            vec![180.0, 260.0, 340.0, 430.0, 500.0, 580.0, 640.0, 667.0, 750.0, 833.0],
            vec![25.0, 35.0, 45.0, 50.0, 60.0, 75.0, 95.0, 120.0, 150.0, 200.0],
            vec![35.0, 50.0, 60.0, 65.0, 80.0, 100.0, 130.0, 165.0, 210.0, 270.0],
            vec![2.0, 4.0, 6.5, 9.0, 11.0, 12.5, 13.3, 15.0, 16.7, 19.0],
            vec![4.0, 12.0, 25.0, 40.0, 55.0, 68.0, 80.0, 110.0, 150.0, 220.0],
            spread_std,
        ),
        "Secondary:Pistol" => (
            vec![260.0, 360.0, 438.0, 475.0, 520.0, 580.0, 650.0, 720.0, 800.0, 890.0],
            vec![35.0, 55.0, 70.0, 80.0, 90.0, 105.0, 120.0, 140.0, 160.0, 185.0],
            vec![70.0, 110.0, 150.0, 165.0, 185.0, 205.0, 230.0, 260.0, 295.0, 330.0],
            vec![3.5, 5.0, 6.2, 7.2, 8.5, 10.0, 11.8, 13.5, 15.5, 18.0],
            vec![6.0, 9.0, 12.0, 15.0, 18.0, 22.0, 26.0, 32.0, 38.0, 45.0],
            spread_std,
        ),
        "Secondary:Automatic" => (
            vec![310.0, 410.0, 475.0, 530.0, 590.0, 655.0, 725.0, 795.0, 860.0, 940.0],
            vec![16.0, 22.0, 27.0, 32.0, 38.0, 46.0, 55.0, 64.0, 75.0, 88.0],
            vec![26.0, 36.0, 44.0, 52.0, 60.0, 72.0, 85.0, 98.0, 115.0, 135.0],
            vec![7.5, 9.5, 10.5, 11.8, 13.5, 15.2, 16.8, 18.2, 19.5, 21.5],
            vec![15.0, 20.0, 25.0, 30.0, 36.0, 45.0, 55.0, 65.0, 80.0, 100.0],
            spread_std,
        ),
        "Secondary:Shotgun" => (
            vec![240.0, 340.0, 410.0, 475.0, 535.0, 610.0, 690.0, 770.0, 850.0, 930.0],
            vec![130.0, 195.0, 240.0, 280.0, 315.0, 355.0, 405.0, 455.0, 515.0, 590.0],
            vec![180.0, 245.0, 290.0, 325.0, 350.0, 368.0, 415.0, 475.0, 540.0, 620.0],
            vec![0.8, 1.1, 1.3, 1.5, 1.7, 2.0, 2.4, 2.8, 3.2, 3.8],
            vec![2.0, 3.0, 4.0, 5.0, 6.0, 8.0, 10.0, 12.0, 14.0, 18.0],
            spread_sg,
        ),
        "Secondary:Misc" => (
            vec![200.0, 290.0, 350.0, 415.0, 460.0, 510.0, 590.0, 670.0, 760.0, 860.0],
            vec![40.0, 70.0, 90.0, 110.0, 130.0, 142.0, 155.0, 180.0, 210.0, 250.0],
            vec![60.0, 100.0, 130.0, 155.0, 175.0, 190.0, 205.0, 225.0, 235.0, 250.0],
            vec![1.0, 1.5, 2.0, 2.3, 2.6, 2.8, 3.0, 3.6, 4.4, 5.5],
            vec![1.0, 3.0, 5.0, 8.0, 12.0, 16.0, 22.0, 30.0, 40.0, 55.0],
            spread_std,
        ),
        _ => return default_thresholds_for("Primary:Rifle"),
    };

    let mut map = BTreeMap::new();
    map.insert("dps".to_string(), dps);
    map.insert("body".to_string(), body);
    map.insert("hs".to_string(), hs);
    map.insert("rps".to_string(), rps);
    map.insert("ammo".to_string(), ammo);
    map.insert("spread".to_string(), spread);
    map.insert("half".to_string(), half);
    map
}
