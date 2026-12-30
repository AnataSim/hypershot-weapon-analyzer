use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct CatalogWeapon {
    pub name: String,
    pub rarity: Option<String>,
    pub public_image_url: Option<String>,
}

#[derive(Clone, Debug)]
pub struct CatalogMatch<'a> {
    pub entry: &'a CatalogWeapon,
    pub confidence: f64,
}

const PROTECTED_WEAPON_CLASSES: &[&str] = &[
    "ak", "ak47", "ar", "m16", "m60", "mp5", "p90", "uzi", "smg", "scar",
    "sniper", "shotgun", "shotty", "shorty", "rifle", "pistol", "revolver",
    "blaster", "repeater", "carbine", "bullpup", "minigun", "launcher",
    "railgun", "raygun", "crossbow", "bow", "sword", "greatsword",
    "shortsword", "katana", "karambit", "wakizashi", "knife", "balisong",
    "dagger", "cleaver", "scythe", "axe", "hammer", "mace", "flail",
    "spear", "trident", "staff", "wand", "fan", "fist", "claw", "knuckle",
    "kama", "shuriken", "blade", "breacher", "barrett", "luger", "deagle",
    "draco", "drum", "gun", "cannon", "tec9", "aa12", "rpg",
];

fn is_protected_class(tok: &str) -> bool {
    PROTECTED_WEAPON_CLASSES.contains(&tok)
}

fn strip_parentheticals(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut depth = 0usize;
    for ch in raw.chars() {
        match ch {
            '(' => {
                depth += 1;
                out.push(' ');
            }
            ')' => {
                depth = depth.saturating_sub(1);
                out.push(' ');
            }
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out
}

fn canonical_stem(tok: &str) -> String {
    match tok {
        "scoped" => "scope".to_string(),
        "hypercharger" => "hypercharge".to_string(),
        "scrotched" => "scorched".to_string(),
        "excecutioner" => "executioner".to_string(),
        "sepctral" => "spectral".to_string(),
        "pheonix" => "phoenix".to_string(),
        "pumkin" => "pumpkin".to_string(),
        "firey" => "fiery".to_string(),
        "aks" => "ak".to_string(),
        "mp5s" => "mp5".to_string(),
        "p90s" => "p90".to_string(),
        "m16s" => "m16".to_string(),
        _ => {
            if tok.len() >= 4
                && tok.ends_with('s')
                && !tok.ends_with("ss")
                && !tok.ends_with("us")
                && !tok.ends_with("is")
            {
                tok[..tok.len() - 1].to_string()
            } else {
                tok.to_string()
            }
        }
    }
}

pub fn normalize_weapon_tokens(raw: &str) -> Vec<String> {
    let stripped = strip_parentheticals(raw).to_lowercase();

    // Normalize apostrophe types to standard ASCII '\''
    let mut unified = String::with_capacity(stripped.len());
    for ch in stripped.chars() {
        if ch == '\u{2019}' || ch == '\u{2018}' || ch == '`' {
            unified.push('\'');
        } else {
            unified.push(ch);
        }
    }

    // Merge "o'lantern" / "o' lantern" into single token "olantern"
    let unified = unified
        .replace("o' lantern", "olantern")
        .replace("o'lantern", "olantern");

    // Strip trailing possessives "'s" before word boundary
    let mut no_possessive = String::with_capacity(unified.len());
    let chars: Vec<char> = unified.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\''
            && i + 1 < chars.len()
            && chars[i + 1] == 's'
            && (i + 2 == chars.len() || !chars[i + 2].is_ascii_alphanumeric())
        {
            i += 2;
            continue;
        }
        no_possessive.push(chars[i]);
        i += 1;
    }

    // Replace non-alphanumeric separators with spaces
    let mut clean = String::with_capacity(no_possessive.len());
    for ch in no_possessive.chars() {
        if ch.is_ascii_alphanumeric() {
            clean.push(ch);
        } else {
            clean.push(' ');
        }
    }

    let raw_parts: Vec<&str> = clean.split_whitespace().collect();
    // Merge well-known split weapon codes: t+rex -> trex, aa+12 -> aa12, tec+9 -> tec9
    let mut merged: Vec<String> = Vec::with_capacity(raw_parts.len());
    let mut idx = 0;
    while idx < raw_parts.len() {
        if idx + 1 < raw_parts.len() {
            let pair = (raw_parts[idx], raw_parts[idx + 1]);
            let combined = match pair {
                ("t", "rex") => Some("trex"),
                ("aa", "12") => Some("aa12"),
                ("tec", "9") => Some("tec9"),
                ("mp", "5") | ("mp", "5s") => Some("mp5"),
                ("m", "16") => Some("m16"),
                ("m", "60") => Some("m60"),
                ("ak", "47") => Some("ak47"),
                _ => None,
            };
            if let Some(c) = combined {
                merged.push(c.to_string());
                idx += 2;
                continue;
            }
        }
        merged.push(raw_parts[idx].to_string());
        idx += 1;
    }

    merged
        .into_iter()
        .filter(|t| !matches!(t.as_str(), "of" | "the" | "and"))
        .map(|t| canonical_stem(&t))
        .collect()
}

pub fn damerau_levenshtein(a: &str, b: &str) -> usize {
    if a == b {
        return 0;
    }
    let ac: Vec<char> = a.chars().collect();
    let bc: Vec<char> = b.chars().collect();
    let la = ac.len();
    let lb = bc.len();
    if la == 0 {
        return lb;
    }
    if lb == 0 {
        return la;
    }

    let width = lb + 1;
    let mut d = vec![0usize; (la + 1) * width];
    for i in 0..=la {
        d[i * width] = i;
    }
    for j in 0..=lb {
        d[j] = j;
    }

    for i in 1..=la {
        for j in 1..=lb {
            let cost = usize::from(ac[i - 1] != bc[j - 1]);
            let del = d[(i - 1) * width + j] + 1;
            let ins = d[i * width + (j - 1)] + 1;
            let sub = d[(i - 1) * width + (j - 1)] + cost;
            let mut best = del.min(ins).min(sub);

            if i > 1 && j > 1 && ac[i - 1] == bc[j - 2] && ac[i - 2] == bc[j - 1] {
                best = best.min(d[(i - 2) * width + (j - 2)] + 1);
            }
            d[i * width + j] = best;
        }
    }
    d[la * width + lb]
}

/// Returns similarity score in [0.0, 1.0] if tokens represent the SAME word (allowing only genuine typos),
/// or None if they are distinct words.
fn token_similarity(a: &str, b: &str) -> Option<f64> {
    if a == b {
        return Some(1.0);
    }

    // Never fuzzy-cross two protected weapon classes (e.g. shorty != shotty, rifle != pistol)
    if is_protected_class(a) && is_protected_class(b) {
        return None;
    }

    let min_len = a.len().min(b.len());
    let max_len = a.len().max(b.len());

    // Short words (< 5 chars) must match 100% exactly after stemming
    if min_len < 5 {
        return None;
    }

    // Require same leading character so unrelated words of similar spelling don't collide
    if a.as_bytes()[0] != b.as_bytes()[0] {
        return None;
    }

    let dist = damerau_levenshtein(a, b);
    if dist == 1 {
        return Some(1.0 - (1.0 / (max_len as f64)));
    }
    if min_len >= 8 && dist == 2 {
        let sim = 1.0 - (2.0 / (max_len as f64));
        if sim >= 0.77 {
            return Some(sim);
        }
    }

    None
}

fn best_bipartite_score(q_tokens: &[String], c_tokens: &[String]) -> Option<f64> {
    let n = q_tokens.len();
    if n == 0 || n != c_tokens.len() {
        return None;
    }

    // Fast path: check in-order match first
    let mut in_order_sum = 0.0;
    let mut in_order_ok = true;
    for i in 0..n {
        if let Some(s) = token_similarity(&q_tokens[i], &c_tokens[i]) {
            in_order_sum += s;
        } else {
            in_order_ok = false;
            break;
        }
    }
    if in_order_ok {
        return Some(in_order_sum / (n as f64));
    }

    // Permuted order match (e.g. "Emerald Gaze of the Mummy" <-> "Emerald Mummy Gaze")
    fn dfs(
        idx: usize,
        q: &[String],
        c: &[String],
        used: &mut [bool],
        acc: f64,
        best: &mut Option<f64>,
    ) {
        if idx == q.len() {
            let avg = (acc / (q.len() as f64)) - 0.005; // tiny tie-breaker favoring in-order
            if best.is_none_or(|b| avg > b) {
                *best = Some(avg);
            }
            return;
        }
        for j in 0..c.len() {
            if !used[j] {
                if let Some(sim) = token_similarity(&q[idx], &c[j]) {
                    used[j] = true;
                    dfs(idx + 1, q, c, used, acc + sim, best);
                    used[j] = false;
                }
            }
        }
    }

    // Guard combinatorics for unusually long names (> 8 tokens)
    if n > 8 {
        return None;
    }

    let mut used = vec![false; n];
    let mut best = None;
    dfs(0, q_tokens, c_tokens, &mut used, 0.0, &mut best);
    best
}

/// Strictly matches a weapon title against the hsvalues catalog.
/// Returns `None` for unreleased or different weapons instead of forcing a partial-word match.
pub fn match_weapon_catalog<'a>(
    raw_query: &str,
    catalog: &'a [CatalogWeapon],
) -> Option<CatalogMatch<'a>> {
    let trimmed = raw_query.trim();
    if trimmed.chars().count() < 2 {
        return None;
    }

    let lower_raw = strip_parentheticals(trimmed).trim().to_lowercase();
    let q_tokens = normalize_weapon_tokens(trimmed);
    if q_tokens.is_empty() {
        return None;
    }

    let mut best_match: Option<CatalogMatch<'a>> = None;

    for entry in catalog {
        let entry_has_img = entry
            .public_image_url
            .as_deref()
            .is_some_and(|u| !u.trim().is_empty());

        // 1. Exact case-insensitive raw title match
        if entry.name.trim().to_lowercase() == lower_raw {
            let conf = if entry_has_img { 1.0 } else { 0.999 };
            if best_match.as_ref().is_none_or(|m| conf > m.confidence) {
                best_match = Some(CatalogMatch {
                    entry,
                    confidence: conf,
                });
            }
            continue;
        }

        // 2. Strict 1-to-1 bipartite normalized token match
        let c_tokens = normalize_weapon_tokens(&entry.name);
        if let Some(mut score) = best_bipartite_score(&q_tokens, &c_tokens) {
            if score >= 0.86 {
                // Slight tie-breaker preference for catalog rows that actually have an image URL
                // (e.g. duplicate typo rows in hsvalues)
                if entry_has_img {
                    score = (score + 0.0001).min(0.998);
                }
                if best_match.as_ref().is_none_or(|m| score > m.confidence) {
                    best_match = Some(CatalogMatch {
                        entry,
                        confidence: score,
                    });
                }
            }
        }
    }

    if best_match.is_some() {
        return best_match;
    }

    // 3. Unique colon-codename match (e.g. user types "Overdrive" for "Project: OVERDRIVE")
    // Allowed ONLY when query is 1 single distinctive token (>= 7 chars) matching the exact suffix after ':'
    // of a single unique catalog entry.
    if q_tokens.len() == 1 && q_tokens[0].len() >= 7 {
        let target = &q_tokens[0];
        let mut colon_hits: Vec<&'a CatalogWeapon> = Vec::new();
        for entry in catalog {
            if let Some((_, suffix)) = entry.name.split_once(':') {
                let s_toks = normalize_weapon_tokens(suffix);
                if s_toks.len() == 1 && &s_toks[0] == target {
                    colon_hits.push(entry);
                }
            }
        }
        if colon_hits.len() == 1 {
            return Some(CatalogMatch {
                entry: colon_hits[0],
                confidence: 0.95,
            });
        }
    }

    None
}
