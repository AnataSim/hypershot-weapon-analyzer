use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

use crate::constants::{stat_label, STAT_KEYS};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FalloffParsed {
    pub note: String,
    pub after_stats: BTreeMap<String, f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedWeapon {
    pub name: String,
    pub loadout: String,
    pub subloadout: String,
    pub limited: bool,
    pub event: String,
    pub obtainable: String,
    pub stats: BTreeMap<String, Option<f64>>,
    pub spread: Option<f64>,
    pub reviewer_tier: String,
    pub reviewer_perfection: Option<f64>,
    pub p2w_tier: String,
    pub similarity: String,
    pub reason: String,
    pub falloff: Option<FalloffParsed>,
    pub uncertain_fields: Vec<String>,
    #[serde(default)]
    pub misc_subtype: String,
    #[serde(default)]
    pub rarity: String,
}

/// Finds a Misc archetype label in free text, e.g. "Primary Misc (Minigun)".
pub fn misc_subtype_from_text(loadout: &str, text: &str) -> Option<&'static str> {
    let lower = text.to_ascii_lowercase().replace('-', " ").replace('_', " ");
    let mut list: Vec<&crate::archetype::ArchetypeDef> = crate::archetype::ARCHETYPES
        .iter()
        .filter(|a| a.loadout == loadout)
        .collect();
    // Longer labels first so "one tap spread" wins over "one tap".
    list.sort_by_key(|a| std::cmp::Reverse(a.label.len()));
    list.into_iter()
        .find(|a| contains_word_ci(&lower, &a.label.to_ascii_lowercase().replace('-', " ")))
        .map(|a| a.id)
}

/// "Primary Misc (Minigun)" when the weapon has a Misc archetype.
fn variant_label(w: &Value) -> String {
    let limited = w.get("limited").and_then(|v| v.as_bool()).unwrap_or(false);
    let loadout = w.get("loadout").and_then(|v| v.as_str()).unwrap_or("Primary");
    let subloadout = w.get("subloadout").and_then(|v| v.as_str()).unwrap_or("Rifle");
    let arch = w
        .get("archetype")
        .and_then(|a| a.get("label"))
        .and_then(|v| v.as_str())
        .filter(|_| subloadout == "Misc")
        .map(|l| format!(" ({})", l))
        .unwrap_or_default();
    format!("{}{} {}{}", if limited { "Limited " } else { "" }, loadout, subloadout, arch)
}

pub fn strip_discord_formatting(line: &str) -> String {
    // Strip custom Discord emojis <:name:12345> and <a:name:12345>
    let mut out = String::with_capacity(line.len());
    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '<' {
            if let Some(end_rel) = chars[i..].iter().position(|&c| c == '>') {
                let inner: String = chars[(i + 1)..(i + end_rel)].iter().collect();
                let parts: Vec<&str> = inner.split(':').collect();
                if parts.len() == 3
                    && (parts[0].is_empty() || parts[0] == "a")
                    && !parts[1].is_empty()
                    && parts[2].chars().all(|c| c.is_ascii_digit())
                    && !parts[2].is_empty()
                {
                    i += end_rel + 1;
                    continue;
                }
            }
        }
        let cp = chars[i] as u32;
        if (0x1F300..=0x1FAFF).contains(&cp) || (0x2600..=0x27BF).contains(&cp) {
            i += 1;
            continue;
        }
        out.push(chars[i]);
        i += 1;
    }

    let mut s = out.trim().to_string();
    if let Some(rest) = s.strip_prefix("-#") {
        s = rest.trim_start().to_string();
    }
    if let Some(rest) = s.strip_prefix('>') {
        s = rest.trim_start().to_string();
    }
    s = s.replace("**", "").replace("__", "");
    s.trim().to_string()
}

fn contains_word_ci(hay: &str, needle: &str) -> bool {
    let h = hay.to_ascii_lowercase();
    let n = needle.to_ascii_lowercase();
    let bytes = h.as_bytes();
    let nb = n.as_bytes();
    if nb.is_empty() || nb.len() > bytes.len() {
        return false;
    }
    let mut pos = 0;
    while pos + nb.len() <= bytes.len() {
        if &bytes[pos..pos + nb.len()] == nb {
            let left_ok = pos == 0 || !bytes[pos - 1].is_ascii_alphanumeric();
            let right_ok =
                pos + nb.len() == bytes.len() || !bytes[pos + nb.len()].is_ascii_alphanumeric();
            if left_ok && right_ok {
                return true;
            }
        }
        pos += 1;
    }
    false
}

pub fn map_variant_text(variant_text: &str) -> (String, String, bool) {
    let clean = variant_text.trim();
    let limited = contains_word_ci(clean, "limited");
    let lower = clean.to_ascii_lowercase();

    let mut loadout = if contains_word_ci(&lower, "secondary") {
        "Secondary"
    } else {
        "Primary"
    };

    let mut subloadout = if loadout == "Primary" {
        "Rifle"
    } else {
        "Pistol"
    };

    if lower.contains("misc") {
        subloadout = "Misc";
    } else if lower.contains("automatic") {
        loadout = "Secondary";
        subloadout = "Automatic";
    } else if lower.contains("pistol") {
        loadout = "Secondary";
        subloadout = "Pistol";
    } else if lower.contains("smg") {
        loadout = "Primary";
        subloadout = "SMG";
    } else if lower.contains("sniper") {
        loadout = "Primary";
        subloadout = "Sniper";
    } else if lower.contains("shotgun") {
        subloadout = "Shotgun";
    } else if lower.contains("rifle") {
        loadout = "Primary";
        subloadout = "Rifle";
    } else if lower.contains("misc") {
        subloadout = "Misc";
    }

    (loadout.to_string(), subloadout.to_string(), limited)
}

pub fn infer_loadout_from_weapon_name(name: &str) -> (String, String) {
    let clean = name.trim();
    if contains_word_ci(clean, "sniper") {
        return ("Primary".to_string(), "Sniper".to_string());
    }
    if contains_word_ci(clean, "smg")
        || contains_word_ci(clean, "mp5")
        || contains_word_ci(clean, "uzi")
        || contains_word_ci(clean, "vector")
        || contains_word_ci(clean, "p90")
        || clean.to_ascii_lowercase().contains("drum gun")
    {
        return ("Primary".to_string(), "SMG".to_string());
    }
    if contains_word_ci(clean, "shotgun") {
        return ("Primary".to_string(), "Shotgun".to_string());
    }
    if contains_word_ci(clean, "minigun")
        || contains_word_ci(clean, "launcher")
        || contains_word_ci(clean, "railgun")
        || contains_word_ci(clean, "starbeamer")
        || contains_word_ci(clean, "beamer")
    {
        return ("Primary".to_string(), "Misc".to_string());
    }
    if contains_word_ci(clean, "dagger")
        || contains_word_ci(clean, "daggers")
        || contains_word_ci(clean, "shuriken")
        || contains_word_ci(clean, "shard")
        || contains_word_ci(clean, "shards")
        || contains_word_ci(clean, "knife")
        || contains_word_ci(clean, "kunai")
    {
        return ("Secondary".to_string(), "Misc".to_string());
    }
    if contains_word_ci(clean, "pistol")
        || contains_word_ci(clean, "revolver")
        || contains_word_ci(clean, "deagle")
    {
        return ("Secondary".to_string(), "Pistol".to_string());
    }
    ("Primary".to_string(), "Rifle".to_string())
}

fn strip_bullet_prefix(line: &str) -> &str {
    let s = line.trim();
    if let Some(r) = s.strip_prefix('-') {
        r.trim_start()
    } else if let Some(r) = s.strip_prefix('*') {
        r.trim_start()
    } else {
        s
    }
}

fn starts_with_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

fn is_analyze_banner(line: &str) -> bool {
    let lower = line.trim().to_ascii_lowercase();
    let parts: Vec<&str> = lower.split_whitespace().collect();
    parts.len() == 3
        && (parts[0] == "event" || parts[0] == "bundle" || parts[0] == "battlepass")
        && parts[1].chars().all(|c| c.is_ascii_digit())
        && parts[2] == "analyze"
}

fn is_op_weapon_heading(text: &str) -> bool {
    let t = text.trim().to_ascii_lowercase();
    t == "op weapon" || t == "op weapons"
}

fn is_weapon_attr_line(line: &str) -> bool {
    let s = strip_bullet_prefix(line);
    let lower = s.to_ascii_lowercase();
    lower.starts_with("tier ")
        || lower == "tier"
        || lower.starts_with("p2w tier:")
        || lower.starts_with("p2w tier :")
        || lower.starts_with("studs falloff:")
        || lower.starts_with("falloff:")
        || lower.starts_with("stats:")
        || lower.starts_with("stats :")
        || lower.starts_with("similarity:")
        || lower.starts_with("obtainable:")
        || lower.starts_with("rarity:")
        || lower.starts_with("alasan:")
}

fn is_next_weapon_start(line: &str) -> bool {
    let s = strip_bullet_prefix(line);
    let lower = s.to_ascii_lowercase();
    lower.starts_with("tier ")
        || lower.starts_with("p2w tier:")
        || lower.starts_with("studs falloff:")
        || lower.starts_with("falloff:")
        || lower.starts_with("stats:")
}

fn match_tier_token(s: &str) -> Option<String> {
    const CANDIDATES: [&str; 25] = [
        "WTF+", "WTF", "SS+", "SS", "S+", "S-", "S", "A+", "A-", "A", "B+", "B-", "B", "C+", "C-",
        "C", "D+", "D-", "D", "E+", "E-", "E", "F+", "F-", "F",
    ];
    let trimmed = s.trim();
    for cand in CANDIDATES {
        if trimmed.len() >= cand.len() && trimmed[..cand.len()].eq_ignore_ascii_case(cand) {
            let after = &trimmed[cand.len()..];
            if after.is_empty()
                || matches!(
                    after.chars().next(),
                    Some(' ' | '\t' | '-' | '–' | '—' | ',' | ':' | ';' | ')')
                )
            {
                return Some(cand.to_string());
            }
        }
    }
    None
}

fn extract_leading_number(s: &str) -> Option<(f64, usize)> {
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    let start = i;
    let mut saw_dot = false;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            i += 1;
        } else if bytes[i] == b'.' && !saw_dot && i + 1 < bytes.len() && bytes[i + 1].is_ascii_digit() {
            saw_dot = true;
            i += 1;
        } else {
            break;
        }
    }
    if i == start {
        return None;
    }
    s[start..i].parse::<f64>().ok().map(|v| (v, i))
}

fn extract_first_percentage(s: &str) -> Option<f64> {
    let bytes = s.as_bytes();
    for idx in 0..bytes.len() {
        if bytes[idx] == b'%' {
            let mut end = idx;
            while end > 0 && bytes[end - 1].is_ascii_whitespace() {
                end -= 1;
            }
            let mut start = end;
            while start > 0 && (bytes[start - 1].is_ascii_digit() || bytes[start - 1] == b'.') {
                start -= 1;
            }
            if start < end {
                if let Ok(v) = s[start..end].parse::<f64>() {
                    return Some(v);
                }
            }
        }
    }
    None
}

fn find_variant_split(line: &str) -> Option<(&str, &str)> {
    let lower = line.to_ascii_lowercase();
    let idx = lower.find("variant:")?;
    let left = line[..idx].trim_end();
    let left_clean = left.strip_suffix('-')?.trim();
    if left_clean.is_empty() {
        return None;
    }
    let right = line[idx + "variant:".len()..].trim();
    if right.is_empty() {
        return None;
    }
    Some((left_clean, right))
}

pub fn parse_weapon_text_block(raw_text: &str) -> Vec<ParsedWeapon> {
    let cleaned_lines: Vec<String> = raw_text
        .lines()
        .map(strip_discord_formatting)
        .filter(|l| !l.is_empty())
        .collect();

    let mut items: Vec<ParsedWeapon> = Vec::new();
    let mut current_event = String::new();
    let mut current: Option<ParsedWeapon> = None;

    let push_current = |cur: &mut Option<ParsedWeapon>, out: &mut Vec<ParsedWeapon>| {
        if let Some(item) = cur.take() {
            if !item.name.is_empty() {
                out.push(item);
            }
        }
    };

    for idx in 0..cleaned_lines.len() {
        let line = &cleaned_lines[idx];

        if is_analyze_banner(line) {
            continue;
        }

        if line.starts_with('#') {
            let heading = line.trim_start_matches('#').trim();
            if is_op_weapon_heading(heading) {
                continue;
            }
            current_event = heading.to_string();
            continue;
        }

        if is_op_weapon_heading(line) {
            continue;
        }

        if let Some((name, variant)) = find_variant_split(line) {
            push_current(&mut current, &mut items);
            let (loadout, subloadout, limited) = map_variant_text(variant);
            let misc_subtype = if subloadout == "Misc" {
                misc_subtype_from_text(&loadout, variant).unwrap_or("").to_string()
            } else {
                String::new()
            };
            current = Some(ParsedWeapon {
                misc_subtype,
                rarity: String::new(),
                name: name.to_string(),
                loadout,
                subloadout,
                limited,
                event: current_event.clone(),
                obtainable: String::new(),
                stats: BTreeMap::new(),
                spread: None,
                reviewer_tier: String::new(),
                reviewer_perfection: None,
                p2w_tier: String::new(),
                similarity: String::new(),
                reason: String::new(),
                falloff: None,
                uncertain_fields: Vec::new(),
            });
            continue;
        }

        let next_line = cleaned_lines.get(idx + 1).map(|s| s.as_str()).unwrap_or("");
        if !is_weapon_attr_line(line)
            && is_next_weapon_start(next_line)
            && line.len() <= 80
            && !line.ends_with('?')
            && !line.ends_with('!')
        {
            push_current(&mut current, &mut items);
            let name = strip_bullet_prefix(line).trim().to_string();
            let (loadout, subloadout) = infer_loadout_from_weapon_name(&name);
            let limited = contains_word_ci(&name, "limited");
            current = Some(ParsedWeapon {
                misc_subtype: String::new(),
                rarity: String::new(),
                name,
                loadout,
                subloadout,
                limited,
                event: current_event.clone(),
                obtainable: String::new(),
                stats: BTreeMap::new(),
                spread: None,
                reviewer_tier: String::new(),
                reviewer_perfection: None,
                p2w_tier: String::new(),
                similarity: String::new(),
                reason: String::new(),
                falloff: None,
                uncertain_fields: Vec::new(),
            });
            continue;
        }

        let Some(ref mut cur) = current else { continue };
        let stripped = strip_bullet_prefix(line);

        if let Some(rest) = starts_with_ci(stripped, "p2w tier") {
            if let Some(val) = rest.trim_start().strip_prefix(':') {
                cur.p2w_tier = val.trim().to_string();
                continue;
            }
        }

        if let Some(rest) = starts_with_ci(stripped, "tier ") {
            let rest_t = rest.trim();
            let mut matched: Option<String> = None;
            // Check parenthesized tier first, e.g. "#1 MINIGUN VARIANT (SS+) - 50%"
            let mut search_from = 0;
            while let Some(open_rel) = rest_t[search_from..].find('(') {
                let open = search_from + open_rel;
                if let Some(close_rel) = rest_t[open + 1..].find(')') {
                    let inner = rest_t[open + 1..open + 1 + close_rel].trim();
                    if let Some(tok) = match_tier_token(inner) {
                        if tok.eq_ignore_ascii_case(inner) {
                            matched = Some(tok);
                            break;
                        }
                    }
                    search_from = open + 1 + close_rel + 1;
                } else {
                    break;
                }
            }
            if matched.is_none() {
                matched = match_tier_token(rest_t);
            }
            if let Some(t) = matched {
                cur.reviewer_tier = t;
            } else {
                cur.uncertain_fields.push("reviewerTier".to_string());
            }
            if let Some(pct) = extract_first_percentage(rest_t) {
                cur.reviewer_perfection = Some(pct);
            }
            continue;
        }

        if let Some(rest) = starts_with_ci(stripped, "similarity") {
            if let Some(val) = rest.trim_start().strip_prefix(':') {
                cur.similarity = val.trim().to_string();
                continue;
            }
        }

        if let Some(rest) = starts_with_ci(stripped, "obtainable") {
            if let Some(val) = rest.trim_start().strip_prefix(':') {
                cur.obtainable = val.trim().to_string();
                continue;
            }
        }

        if let Some(rest) = starts_with_ci(stripped, "rarity") {
            if let Some(val) = rest.trim_start().strip_prefix(':') {
                match crate::archetype::normalize_rarity(val) {
                    Some(r) => cur.rarity = r.to_string(),
                    None => cur.uncertain_fields.push("rarity".to_string()),
                }
                continue;
            }
        }

        if let Some(rest) = starts_with_ci(stripped, "alasan") {
            if let Some(val) = rest.trim_start().strip_prefix(':') {
                cur.reason = val.trim().to_string();
                continue;
            }
        }

        if let Some(rest) = starts_with_ci(stripped, "studs falloff")
            .or_else(|| starts_with_ci(stripped, "falloff"))
        {
            if let Some(val) = rest.trim_start().strip_prefix(':') {
                let f = cur.falloff.get_or_insert_with(|| FalloffParsed {
                    note: String::new(),
                    after_stats: BTreeMap::new(),
                });
                f.note = val.trim().to_string();
                continue;
            }
        }

        if let Some(rest) = starts_with_ci(stripped, "stats") {
            if let Some(body_text) = rest.trim_start().strip_prefix(':') {
                for part in body_text.split(',') {
                    let p = part.trim();
                    let Some(colon) = p.find(':') else { continue };
                    let raw_key = p[..colon].trim().to_ascii_lowercase();
                    let raw_val = p[colon + 1..].trim();
                    let stat_key = match raw_key.as_str() {
                        "dps" | "body" | "hs" | "rps" | "ammo" | "spread" | "half" => {
                            raw_key.as_str()
                        }
                        _ => continue,
                    };

                    if let Some(arrow_pos) = raw_val.find("->") {
                        let left_part = raw_val[..arrow_pos].trim().trim_end_matches('%').trim();
                        let right_part = raw_val[arrow_pos + 2..].trim();
                        if let (Some((v1, _)), Some((v2, _))) =
                            (extract_leading_number(left_part), extract_leading_number(right_part))
                        {
                            if stat_key == "spread" {
                                cur.spread = Some(v1);
                            } else {
                                cur.stats.insert(stat_key.to_string(), Some(v1));
                            }
                            let f = cur.falloff.get_or_insert_with(|| FalloffParsed {
                                note: "Ada falloff".to_string(),
                                after_stats: BTreeMap::new(),
                            });
                            f.after_stats.insert(stat_key.to_string(), v2);
                            continue;
                        }
                    }

                    if stat_key == "ammo" {
                        let clean_ammo = raw_val
                            .split(|c: char| c == '(' || c.is_whitespace())
                            .next()
                            .unwrap_or("")
                            .trim();
                        if clean_ammo.eq_ignore_ascii_case("inf")
                            || clean_ammo.eq_ignore_ascii_case("infinite")
                            || clean_ammo == "∞"
                        {
                            cur.stats.insert("ammo".to_string(), Some(-1.0));
                            continue;
                        }
                    }

                    if let Some((num, _)) = extract_leading_number(raw_val) {
                        if stat_key == "spread" {
                            cur.spread = Some(num);
                        } else {
                            cur.stats.insert(stat_key.to_string(), Some(num));
                        }
                    } else {
                        cur.uncertain_fields.push(stat_key.to_string());
                    }
                }
            }
        }
    }

    push_current(&mut current, &mut items);
    items
}

fn format_num_js(v: f64) -> String {
    if (v - v.round()).abs() < 1e-9 {
        format!("{}", v.round() as i64)
    } else {
        let s = format!("{:.6}", v);
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

pub fn format_weapon_copy_text(w: &Value) -> String {
    let name = w.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let limited = w.get("limited").and_then(|v| v.as_bool()).unwrap_or(false);
    let loadout = w.get("loadout").and_then(|v| v.as_str()).unwrap_or("Primary");
    let subloadout = w.get("subloadout").and_then(|v| v.as_str()).unwrap_or("Rifle");
    let display_tier = w.get("displayTier").and_then(|v| v.as_str()).unwrap_or("-");
    let display_perf = w
        .get("displayPerfection")
        .and_then(|v| v.as_i64())
        .unwrap_or(1);

    let _ = (limited, loadout, subloadout);
    let variant = variant_label(w);
    let mut stat_parts = Vec::new();
    let results = w.get("baseEval").and_then(|b| b.get("statResults"));
    let far_results = w.get("falloffEval").and_then(|b| b.get("statResults"));
    for k in STAT_KEYS {
        if let Some(res) = results.and_then(|r| r.get(k)) {
            if let Some(val) = res.get("value").and_then(|v| v.as_f64()) {
                let far_opt = far_results
                    .and_then(|fr| fr.get(k))
                    .and_then(|fr| {
                        let fv = fr.get("value").and_then(|v| v.as_f64())?;
                        let ft = fr.get("tier").and_then(|t| t.as_str()).unwrap_or("");
                        if (fv - val).abs() > 1e-6 {
                            Some((fv, ft.to_string()))
                        } else {
                            None
                        }
                    });

                if let Some((far_val, far_tier)) = far_opt {
                    let base_t = res.get("tier").and_then(|t| t.as_str()).unwrap_or("");
                    let tier_pair = if !base_t.is_empty() && !far_tier.is_empty() {
                        format!(" ({} -> {})", base_t, far_tier)
                    } else if !base_t.is_empty() {
                        format!(" ({})", base_t)
                    } else {
                        String::new()
                    };
                    stat_parts.push(format!(
                        "{}: {} -> {}{}",
                        stat_label(k),
                        format_num_js(val),
                        format_num_js(far_val),
                        tier_pair
                    ));
                } else {
                    let tier_suffix = res
                        .get("tier")
                        .and_then(|t| t.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|t| format!(" ({})", t))
                        .unwrap_or_default();
                    let formatted_val = if k == "ammo" && (val - (-1.0)).abs() < 1e-6 {
                        "INF".to_string()
                    } else {
                        format_num_js(val)
                    };
                    stat_parts.push(format!("{}: {}{}", stat_label(k), formatted_val, tier_suffix));
                }
            }
        }
    }

    let stud_line = w
        .get("studAnalysis")
        .filter(|s| s.is_object())
        .map(|sa| {
            let st = sa.get("startStuds").and_then(|v| v.as_f64()).unwrap_or(50.0);
            let en = sa.get("endStuds").and_then(|v| v.as_f64()).unwrap_or(120.0);
            let mp = sa.get("minDamagePct").and_then(|v| v.as_f64()).unwrap_or(60.0);
            let rt = sa.get("rangeTier").and_then(|v| v.as_str()).unwrap_or("B");
            format!(
                "\nStuds Falloff: Full <={} studs -> {}% at {} studs ({})",
                format_num_js(st),
                format_num_js(mp),
                format_num_js(en),
                rt
            )
        })
        .unwrap_or_default();

    let rarity_line = w
        .get("rarity")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|r| format!("\nRarity: {}", r))
        .unwrap_or_default();

    format!(
        "{} - Variant: {}{}\nTier {} - {}%{}\nStats: {}",
        name,
        variant,
        rarity_line,
        display_tier,
        display_perf,
        stud_line,
        stat_parts.join(", ")
    )
}

pub fn format_all_weapons_copy_text(
    weapons: &[Value],
    event_title: &str,
    mode: &str,
    worth_note: &str,
) -> String {
    let mode_prefix = match mode {
        "Bundle" => "Bundle 101 Analyze",
        "Battlepass" => "Battlepass 101 Analyze",
        _ => "Event 101 Analyze",
    };
    let header = format!("{}\n# {}", mode_prefix, event_title);
    let mut blocks = Vec::with_capacity(weapons.len() + 2);
    blocks.push(header);

    for w in weapons {
        let name = w.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let limited = w.get("limited").and_then(|v| v.as_bool()).unwrap_or(false);
        let loadout = w.get("loadout").and_then(|v| v.as_str()).unwrap_or("Primary");
        let subloadout = w.get("subloadout").and_then(|v| v.as_str()).unwrap_or("Rifle");
        let display_tier = w.get("displayTier").and_then(|v| v.as_str()).unwrap_or("-");
        let display_perf = w
            .get("displayPerfection")
            .and_then(|v| v.as_i64())
            .unwrap_or(1);

        let _ = (limited, loadout, subloadout);
        let variant = variant_label(w);
        let mut stat_parts = Vec::new();
        let results = w.get("baseEval").and_then(|b| b.get("statResults"));
        for k in ["dps", "body", "hs", "rps", "ammo", "spread"] {
            if let Some(res) = results.and_then(|r| r.get(k)) {
                if let Some(val) = res.get("value").and_then(|v| v.as_f64()) {
                    let is_inf_ammo = k == "ammo" && (val - (-1.0)).abs() < 1e-6;
                    if k == "ammo" && !is_inf_ammo {
                        continue;
                    }
                    let tier_suffix = res
                        .get("tier")
                        .and_then(|t| t.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|t| format!(" ({})", t))
                        .unwrap_or_default();
                    let formatted_val = if is_inf_ammo {
                        "INF".to_string()
                    } else {
                        format_num_js(val)
                    };
                    stat_parts.push(format!("{}: {}{}", stat_label(k), formatted_val, tier_suffix));
                }
            }
        }

        let mut lines = vec![
            format!("> {} - Variant: {}", name, variant),
            format!("- Tier **{}** - {}%", display_tier, display_perf),
            format!("- Stats: {}", stat_parts.join(", ")),
        ];
        if let Some(r) = w.get("rarity").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            lines.insert(1, format!("- Rarity: {}", r));
        }
        if let Some(sim) = w.get("similarity").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            lines.push(format!("-# Similarity: {}", sim));
        }
        if let Some(obt) = w.get("obtainable").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            lines.push(format!("-# Obtainable: {}", obt));
        }
        if let Some(rsn) = w.get("reason").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            lines.push(format!("Alasan: {}", rsn));
        }
        blocks.push(lines.join("\n"));
    }

    if !worth_note.trim().is_empty() {
        blocks.push(format!("Worth Buat diambil? {}", worth_note.trim()));
    }

    blocks.join("\n\n")
}
