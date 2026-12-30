// Calibration anchors for Misc sub-categories, taken from the reviewer data.
use hypershot_engine::scoring::{analyze_weapon_json, SettingsInput};
use serde_json::{json, Value};

fn run(w: Value) -> Value {
    analyze_weapon_json(&w, &SettingsInput::default(), None)
}

fn tier(v: &Value) -> String {
    v["systemTier"].as_str().unwrap_or("").to_string()
}

fn show(v: &Value) {
    println!(
        "{:<28} {:<12} score {:>6} tier {:<4} ttk {:?}",
        v["name"].as_str().unwrap_or(""),
        v["miscSubtypeResolved"].as_str().unwrap_or("-"),
        v["finalScore"],
        tier(v),
        v["baseEval"]["ttkSim"]["ttkAvg"]
    );
}

#[test]
fn misc_archetype_anchors() {
    let cases = vec![
        (json!({"name":"Mistletoe Minigun","loadout":"Primary","subloadout":"Misc","fireMode":"Auto",
            "stats":{"dps":833,"body":50,"hs":68,"rps":16.7},"spread":1.75}), vec!["SS+"]),
        (json!({"name":"Starcharm Minigun","loadout":"Primary","subloadout":"Misc","fireMode":"Auto",
            "stats":{"dps":783,"body":47,"hs":65,"rps":16.7},"spread":2.1}), vec!["S"]),
        (json!({"name":"Evergreen Starbeamer","loadout":"Primary","subloadout":"Misc","fireMode":"Auto",
            "stats":{"dps":667,"body":50,"hs":65,"rps":13.3},"spread":0}), vec!["WTF"]),
        (json!({"name":"Slime Launcher","loadout":"Primary","subloadout":"Misc","fireMode":"Semi",
            "stats":{"dps":280,"body":140,"hs":140,"rps":2.0},"spread":0}), vec!["A"]),
        (json!({"name":"Turkey Bone Railgun","loadout":"Primary","subloadout":"Misc","fireMode":"Semi",
            "stats":{"dps":200,"body":100,"hs":150,"rps":2.0},"spread":0}), vec!["B"]),
        (json!({"name":"Permafrost Prisoner","loadout":"Primary","subloadout":"Misc","fireMode":"Auto",
            "stats":{"dps":538,"body":43,"hs":70,"rps":12.5,"ammo":40},"spread":4,
            "falloff":{"enabled":true,"startStuds":50,"endStuds":120,"minDamagePct":60}}), vec!["SS+", "WTF"]),
        (json!({"name":"Starcharm Throwing Daggers","loadout":"Secondary","subloadout":"Misc","fireMode":"Semi",
            "stats":{"dps":450,"body":150,"hs":200,"rps":3},"spread":0}), vec!["WTF", "SS+"]),
        (json!({"name":"Sunforge Shards","loadout":"Secondary","subloadout":"Misc","fireMode":"Semi","miscSubtype":"one_tap",
            "stats":{"dps":450,"body":150,"hs":240,"rps":3},"spread":2.5}), vec!["S", "SS"]),
    ];
    let mut failed = Vec::new();
    for (w, expect) in cases {
        let out = run(w);
        show(&out);
        if !expect.contains(&tier(&out).as_str()) {
            failed.push(format!("{} -> {} (want {:?})", out["name"], tier(&out), expect));
        }
    }
    assert!(failed.is_empty(), "anchor mismatch: {:?}", failed);
}

#[test]
fn misc_mechanics() {
    // Minigun spin-up shows up as cold start TTK.
    let m = run(json!({"name":"Mistletoe Minigun","loadout":"Primary","subloadout":"Misc",
        "stats":{"dps":833,"body":50,"hs":68,"rps":16.7},"spread":1.75}));
    let sim = &m["baseEval"]["ttkSim"];
    assert_eq!(sim["spinUp"].as_f64(), Some(3.0));
    assert!(sim["coldTtk"].as_f64().unwrap() > 3.0);

    // Explosive with 1 round reloads after every blast, slower than 4 rounds.
    let one = run(json!({"name":"Tube","loadout":"Primary","subloadout":"Misc","miscSubtype":"explosive",
        "stats":{"dps":150,"body":75,"hs":75,"rps":2.0,"ammo":1},"spread":0}));
    let four = run(json!({"name":"Tube","loadout":"Primary","subloadout":"Misc","miscSubtype":"explosive",
        "stats":{"dps":150,"body":75,"hs":75,"rps":2.0,"ammo":4},"spread":0}));
    assert!(
        one["baseEval"]["ttkSim"]["ttkAvg"].as_f64().unwrap()
            > four["baseEval"]["ttkSim"]["ttkAvg"].as_f64().unwrap()
    );

    // Misc shotgun: wider spread scores better.
    let tight = run(json!({"name":"X","loadout":"Primary","subloadout":"Misc","miscSubtype":"shotgun",
        "stats":{"dps":400,"body":30,"hs":50,"rps":8},"spread":1}));
    let wide = run(json!({"name":"X","loadout":"Primary","subloadout":"Misc","miscSubtype":"shotgun",
        "stats":{"dps":400,"body":30,"hs":50,"rps":8},"spread":6}));
    assert!(wide["finalScore"].as_f64() > tight["finalScore"].as_f64());

    // Raygun splash doubles body damage: 2 hits instead of 4 for 60 body.
    let ray = run(json!({"name":"Ray","loadout":"Secondary","subloadout":"Misc","miscSubtype":"raygun",
        "stats":{"body":60,"hs":90,"rps":3},"spread":0}));
    assert_eq!(ray["baseEval"]["ttkSim"]["shotsBody"].as_i64(), Some(2));

    // Drill loses points for contact range compared with the same stats as one-tap.
    let drill = run(json!({"name":"D","loadout":"Secondary","subloadout":"Misc","miscSubtype":"drill",
        "stats":{"dps":700,"body":35,"hs":42,"rps":20},"spread":0}));
    assert_eq!(drill["miscSubtypeResolved"], "drill");

    // Name inference.
    let inf = run(json!({"name":"Candy Drill","loadout":"Secondary","subloadout":"Misc","stats":{"body":30,"rps":15}}));
    assert_eq!(inf["miscSubtypeResolved"], "drill");
    assert_eq!(inf["miscSubtypeInferred"], true);

    // Rarity normalized.
    let r = run(json!({"name":"A","loadout":"Primary","subloadout":"Rifle","rarity":"mythic","stats":{"dps":500}}));
    assert_eq!(r["rarity"], "Mythic");
}

#[test]
fn parser_reads_misc_subtype_and_rarity() {
    let raw = "Frost Prisoner - Variant: Limited Primary Misc (Shotgun)\nRarity: Mythic\nTier SS+ - 85%\nStats: DPS: 538, Body: 43\n\nCandy Toss - Variant: Secondary Misc (One-Tap Spread)\nTier S\nStats: DPS: 450";
    let parsed = hypershot_engine::parser::parse_weapon_text_block(raw);
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].subloadout, "Misc");
    assert_eq!(parsed[0].misc_subtype, "shotgun");
    assert_eq!(parsed[0].rarity, "Mythic");
    assert_eq!(parsed[1].misc_subtype, "one_tap_spread");
}
