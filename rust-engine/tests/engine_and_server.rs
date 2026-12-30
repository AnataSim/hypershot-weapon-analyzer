use hypershot_engine::dispatch;
use hypershot_engine::matcher::{match_weapon_catalog, CatalogWeapon};
use serde_json::{json, Value};

#[test]
fn weapon_catalog_matcher_100_percent_precision_and_recall() {
    let catalog: Vec<CatalogWeapon> = vec![
        ("Gingerbread Scar", "https://img/gingerbread-scar.png"),
        ("Gingerbread Shotgun", "https://img/gingerbread-shotgun.png"),
        ("Gingerbread Sniper", "https://img/gingerbread-sniper.png"),
        ("Mistletoe AK", "https://img/mistletoe-ak.png"),
        ("Permafrost Excecutioner", "https://img/permafrost-exec.png"),
        ("Starcharm Sword", "https://img/starcharm-sword.png"),
        ("Starcharm Minigun", "https://img/starcharm-minigun.png"),
        ("Starcharm Sniper", "https://img/starcharm-sniper.png"),
        ("Starcharm Throwing Daggers", "https://img/starcharm-daggers.png"),
        ("Emerald Mummy Gaze", "https://img/emerald-mummy.png"),
        ("Emerald Jade Hammer", "https://img/emerald-hammer.png"),
        ("Jade Hammer", "https://img/jade-hammer.png"),
        ("Emerald Cerberus", "https://img/emerald-cerberus.png"),
        ("Cerberus", "https://img/cerberus.png"),
        ("Apex Monarch", "https://img/apex-monarch.png"),
        ("Golden Singularity Apex Monarch", "https://img/golden-apex.png"),
        ("Apple Pie Scoped Ar", "https://img/apple-pie.png"),
        ("Heavenly Scoped AR", "https://img/heavenly-scoped.png"),
        ("Jack o' Lantern Rifle", "https://img/jack-rifle.png"),
        ("Jack O' Lantern Runes Ak", "https://img/jack-runes.png"),
        ("Dual Reaper Phantoms", "https://img/dual-reaper.png"),
        ("Nebula Akimbo AKs", "https://img/nebula-akimbo.png"),
        ("Dark TRex Pistol", "https://img/dark-trex.png"),
        ("Scorched Earth", "https://img/scorched-earth.png"),
        ("Project: OVERDRIVE", "https://img/overdrive.png"),
        ("Rose Thorn Blaster", "https://img/rose-blaster.png"),
        ("Pyrescale Carbine", "https://img/pyrescale.png"),
        ("Hacker Drum Gun", "https://img/hacker-drum.png"),
        ("Void Butterfly Knife", "https://img/void-bfk.png"),
    ]
    .into_iter()
    .map(|(name, url)| CatalogWeapon {
        name: name.to_string(),
        rarity: Some("legendary".to_string()),
        public_image_url: Some(url.to_string()),
    })
    .collect();

    // 1. TRUE POSITIVES: exact names + legitimate human spelling/ordering/variant variations
    let must_match = [
        ("Gingerbread Scar", "Gingerbread Scar"),
        ("Emerald Gaze of the Mummy", "Emerald Mummy Gaze"),
        ("Apple Pie Scope AR", "Apple Pie Scoped Ar"),
        ("Heavenly Scope AR", "Heavenly Scoped AR"),
        ("Jack o'Lantern Rifle", "Jack o' Lantern Rifle"),
        ("Jack o' Lantern Runes AK", "Jack O' Lantern Runes Ak"),
        ("Dual Reaper Phantom", "Dual Reaper Phantoms"),
        ("Nebula Akimbo AK", "Nebula Akimbo AKs"),
        ("Dark T-Rex Pistol", "Dark TRex Pistol"),
        ("Scrotched Earth", "Scorched Earth"),
        ("Permafrost Executioner", "Permafrost Excecutioner"),
        ("Overdrive", "Project: OVERDRIVE"),
        ("Project: OVERDRIVE", "Project: OVERDRIVE"),
        ("Starcharm Minigun", "Starcharm Minigun"),
        ("Apex Monarch", "Apex Monarch"),
        ("Golden Singularity Apex Monarch", "Golden Singularity Apex Monarch"),
        ("Cerberus", "Cerberus"),
        ("Emerald Cerberus", "Emerald Cerberus"),
        ("Jade Hammer", "Jade Hammer"),
        ("Emerald Jade Hammer", "Emerald Jade Hammer"),
        ("Void Butterfly Knife", "Void Butterfly Knife"),
    ];

    for (query, expected) in must_match {
        let hit = match_weapon_catalog(query, &catalog);
        assert!(
            hit.is_some(),
            "Expected '{}' to match '{}', but got None",
            query,
            expected
        );
        assert_eq!(
            hit.unwrap().entry.name,
            expected,
            "Query '{}' matched wrong weapon",
            query
        );
    }

    // 2. HARD NEGATIVES: unreleased / non-existent weapons sharing theme or gun words MUST return None
    let must_reject = [
        "Sweet Gingerbread Repeater",
        "Gingerbread's Revenge",
        "Gingerbread Rifle",
        "Midnight Sleighbreaker",
        "Snowglobe Express",
        "Mistletoe Minigun",
        "Permafrost Prisoner",
        "Evergreen Starbeamer",
        "Rose Thorn Rifle",
        "Rose Thorn Rifle (Fast-Type Rifle)",
        "Kernel Carbine",
        "Peppermint Extended Mag AK (And Bubblegum Variant)",
        "Peppermint Village AK",
        "Cozy Knit Drum Gun (And Evergreen Variant)",
        "Emerald",
        "Gingerbread",
    ];

    for unreleased in must_reject {
        let hit = match_weapon_catalog(unreleased, &catalog);
        assert!(
            hit.is_none(),
            "Unreleased weapon '{}' was falsely forced onto '{:?}'!",
            unreleased,
            hit.map(|h| h.entry.name.clone())
        );
    }
}

#[test]
fn full_engine_parity_suite() {
    let sm = dispatch(
        "computeSpreadMetrics",
        "[0,0.45,0.9,1.35,1.8,2.25,2.25,2.25,2.25,2.25]",
    )
    .unwrap();
    assert_eq!(sm["spreadMax"], json!(2.25));
    assert_eq!(sm["capBar"], json!(6));
    assert_eq!(sm["isSummary"], json!(false));

    let sm_sum = dispatch("computeSpreadMetrics", "1.1").unwrap();
    assert_eq!(sm_sum["spreadAvg"], json!(1.1));
    assert_eq!(sm_sum["spreadMax"], json!(1.1));
    assert_eq!(sm_sum["isSummary"], json!(true));

    assert_eq!(dispatch("tierFromScore", "36").unwrap(), json!("C"));
    assert_eq!(
        dispatch("perfectionFromScore", r#"{"score":36,"tier":"C"}"#).unwrap(),
        json!(50)
    );
    assert_eq!(dispatch("tierFromScore", "98").unwrap(), json!("WTF+"));
    assert_eq!(
        dispatch("perfectionFromScore", r#"{"score":0,"tier":"F"}"#).unwrap(),
        json!(1)
    );

    for (sub, val, exp) in [
        ("Rifle", 0.0, "WTF+"),
        ("Rifle", 1.0, "A"),
        ("Rifle", 1.5, "B"),
        ("Rifle", 2.25, "C"),
        ("Shotgun", 8.0, "WTF+"),
    ] {
        let req = json!({
            "weapon": { "id": "t", "name": "T", "loadout": "Primary", "subloadout": sub, "stats": { "dps": 550 }, "spread": val },
            "settings": {}
        });
        let res = dispatch("analyzeWeapon", &req.to_string()).unwrap();
        assert_eq!(res["baseEval"]["statResults"]["spread"]["tier"], json!(exp));
    }

    let falloff_req = json!({
        "weapon": {
            "id": "w-falloff",
            "name": "Permafrost Prisoner",
            "loadout": "Primary",
            "subloadout": "Rifle",
            "stats": { "dps": 538, "body": 50, "hs": 80, "rps": 11 },
            "spread": 1.1,
            "falloff": { "note": ">120 studs damage -60%", "afterStats": { "dps": 323 } }
        },
        "settings": {}
    });
    let f_res = dispatch("analyzeWeapon", &falloff_req.to_string()).unwrap();
    assert_eq!(f_res["hasFalloff"], json!(true));
    assert!(
        f_res["falloffEval"]["score"].as_f64().unwrap()
            < f_res["baseEval"]["score"].as_f64().unwrap()
    );

    let trait_req = json!({
        "weapon": {
            "id": "w-trait",
            "name": "Test Rifle",
            "loadout": "Primary",
            "subloadout": "Rifle",
            "stats": { "dps": 500, "body": 50, "hs": 100, "rps": 10, "ammo": 30 },
            "spread": 1.0,
            "manualTier": "WTF+"
        },
        "settings": {},
        "traits": { "flySwatter": 3, "vampire": 2 }
    });
    let t_res = dispatch("analyzeWeapon", &trait_req.to_string()).unwrap();
    assert_eq!(t_res["baseEval"]["statResults"]["body"]["value"], json!(60.0));
    assert_eq!(t_res["baseEval"]["statResults"]["hs"]["value"], json!(120.0));
    assert_eq!(t_res["baseEval"]["statResults"]["dps"]["value"], json!(600.0));
    assert_eq!(t_res["vampireHeal"]["healBody"], json!(12.0));
    assert_eq!(t_res["vampireHeal"]["healHead"], json!(24.0));
    assert_eq!(t_res["vampireHeal"]["healPerSec"], json!(120.0));
    assert_eq!(t_res["displayTier"], json!("WTF+"));

    let ttk_auto = dispatch(
        "simulateTtk200",
        r#"{"stats":{"body":40,"hs":60,"rps":10,"ammo":30},"fireMode":"Auto"}"#,
    )
    .unwrap();
    let ttk_semi = dispatch(
        "simulateTtk200",
        r#"{"stats":{"body":40,"hs":60,"rps":10,"ammo":30},"fireMode":"Semi"}"#,
    )
    .unwrap();
    let ttk_burst = dispatch(
        "simulateTtk200",
        r#"{"stats":{"body":40,"hs":60,"rps":10,"ammo":30},"fireMode":"Burst"}"#,
    )
    .unwrap();
    assert!(ttk_semi["ttkAvg"].as_f64().unwrap() > ttk_auto["ttkAvg"].as_f64().unwrap());
    assert_ne!(ttk_burst["ttkAvg"], ttk_auto["ttkAvg"]);

    // Verifikasi compareWeaponsVerdict (overall winner, tier gap, stat wins, duplicate name disambiguation)
    let cmp_batch = dispatch(
        "analyzeWeaponsBatch",
        &json!({
            "weapons": [
                {
                    "id": "mp5-a",
                    "name": "Magma Crystal Dual MP5s",
                    "loadout": "Primary",
                    "subloadout": "SMG",
                    "stats": { "dps": 790, "body": 52, "hs": 74, "rps": 16.5, "ammo": 50 },
                    "spread": 1.85
                },
                {
                    "id": "mp5-b",
                    "name": "Magma Crystal Dual MP5s",
                    "loadout": "Primary",
                    "subloadout": "SMG",
                    "stats": { "dps": 710, "body": 48, "hs": 68, "rps": 15.0, "ammo": 45 },
                    "spread": 2.1
                },
                {
                    "id": "reaper",
                    "name": "Dual Reaper Phantoms",
                    "loadout": "Primary",
                    "subloadout": "SMG",
                    "stats": { "dps": 873, "body": 54, "hs": 78, "rps": 18.2, "ammo": 60 },
                    "spread": 1.2
                }
            ],
            "settings": {}
        })
        .to_string(),
    )
    .unwrap();

    let cmp_verdict = dispatch("compareWeaponsVerdict", &cmp_batch.to_string()).unwrap();
    assert_eq!(cmp_verdict["verdict"]["winnerSlot"], json!(2));
    assert_eq!(cmp_verdict["verdict"]["winnerName"], json!("Dual Reaper Phantoms"));
    assert_eq!(cmp_verdict["ranking"][1]["displayName"], json!("Magma Crystal Dual MP5s (#1)"));
    assert_eq!(cmp_verdict["ranking"][2]["displayName"], json!("Magma Crystal Dual MP5s (#2)"));
    assert!(cmp_verdict["rows"].as_array().unwrap().len() >= 7);

    // Verifikasi Shotgun Stud Enable vs Disable + previewStudConfig + studComparison crossover
    let preview = dispatch(
        "previewStudConfig",
        &json!({
            "stats": { "dps": 538, "body": 43, "hs": 70, "rps": 12.5, "ammo": 40 },
            "fireMode": "Auto",
            "startStuds": 50,
            "endStuds": 120,
            "minDamagePct": 60
        })
        .to_string(),
    )
    .unwrap();
    assert_eq!(preview["afterStats"]["body"], json!(25.8));
    assert_eq!(preview["afterStats"]["hs"], json!(42.0));
    assert_eq!(preview["studAnalysis"]["startStuds"], json!(50.0));
    assert_eq!(preview["studAnalysis"]["endStuds"], json!(120.0));

    // Shotgun with Stud Disabled acts like standard weapon (hasFalloff == false, studAnalysis == null)
    let sg_disabled = dispatch(
        "analyzeWeapon",
        &json!({
            "weapon": {
                "id": "sg-off",
                "name": "Turkey Shotgun",
                "loadout": "Primary",
                "subloadout": "Shotgun",
                "stats": { "dps": 560, "body": 240, "hs": 340, "rps": 2.4, "ammo": 8 },
                "spread": 6.5,
                "falloff": { "enabled": false, "startStuds": 50, "endStuds": 120, "minDamagePct": 60 }
            },
            "settings": {}
        })
        .to_string(),
    )
    .unwrap();
    assert_eq!(sg_disabled["hasFalloff"], json!(false));
    assert!(sg_disabled["studAnalysis"].is_null());

    // Compare two Shotguns with different Stud Falloff curves (CQB high-damage fast-drop vs Slug mid-damage high-retention)
    let sg_cmp_batch = dispatch(
        "analyzeWeaponsBatch",
        &json!({
            "weapons": [
                {
                    "id": "sg-cqb",
                    "name": "CQB Breacher",
                    "loadout": "Primary",
                    "subloadout": "Shotgun",
                    "stats": { "dps": 640, "body": 260, "hs": 360, "rps": 2.5, "ammo": 10 },
                    "spread": 7.0,
                    "falloff": { "enabled": true, "startStuds": 25, "endStuds": 80, "minDamagePct": 35 }
                },
                {
                    "id": "sg-slug",
                    "name": "Slug Enforcer",
                    "loadout": "Primary",
                    "subloadout": "Shotgun",
                    "stats": { "dps": 540, "body": 220, "hs": 330, "rps": 2.5, "ammo": 10 },
                    "spread": 6.5,
                    "falloff": { "enabled": true, "startStuds": 65, "endStuds": 140, "minDamagePct": 75 }
                }
            ],
            "settings": {}
        })
        .to_string(),
    )
    .unwrap();
    let sg_verdict = dispatch("compareWeaponsVerdict", &sg_cmp_batch.to_string()).unwrap();
    assert!(sg_verdict["studComparison"].is_object());
    let cross_note = sg_verdict["studComparison"]["crossoverNote"]
        .as_str()
        .unwrap_or("");
    assert!(
        cross_note.contains("Stud Range Crossover"),
        "Expected crossover note, got: {}",
        cross_note
    );
}

#[cfg(feature = "server")]
#[tokio::test]
async fn axum_backend_routes_work() {
    use hypershot_engine::server::{build_router, build_state, resolve_project_root};

    let state = build_state(resolve_project_root());
    let app = build_router(state);

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let server_task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    let client = reqwest::Client::new();
    let base = format!("http://{}", addr);

    let health: Value = client
        .get(format!("{}/api/health", base))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["ok"], json!(true));
    assert_eq!(health["engine"], json!("rust-axum"));

    let tier_res: Value = client
        .post(format!("{}/api/engine/tierFromScore", base))
        .body("98")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(tier_res, json!("WTF+"));

    let bad_img = client
        .get(format!("{}/api/weapon-image?name=a", base))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_img.status().as_u16(), 400);

    let bad_ocr = client
        .post(format!("{}/api/analyze-image", base))
        .send()
        .await
        .unwrap();
    assert!(bad_ocr.status().is_client_error());

    server_task.abort();
}
