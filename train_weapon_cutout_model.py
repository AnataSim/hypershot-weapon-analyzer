"""
Trains the Hypershot Weapon Cutout, In-Game HUD/Number/Border Remover, and Super-Resolution Upscaler models.
Exports compact weights to src/lib/server/weaponCutoutModel.json for native Node.js/Vercel serverless execution.
"""

from __future__ import annotations

import json
import math
import random
import urllib.request
from pathlib import Path

import cv2
import numpy as np
from sklearn.linear_model import Ridge
from sklearn.metrics import accuracy_score, classification_report
from sklearn.model_selection import train_test_split
from sklearn.neural_network import MLPClassifier
from sklearn.preprocessing import StandardScaler

HSVALUES_URL = (
    "https://uepsjpdgejyqrnhysjkj.supabase.co/rest/v1/weapons"
    "?select=name,rarity,public_image_url&not.public_image_url.is.null&limit=60"
)
HSVALUES_KEY = (
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9."
    "eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVlcHNqcGRnZWp5cXJuaHlzamtqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU0NDg0NTUsImV4cCI6MjA5MTAyNDQ1NX0."
    "hS9Ls3E0D5IJQYDMdtdNDQZmsFsC73_3Q5VJgKfHx04"
)

SCRATCH_DIR = Path(
    "C:/Users/Lenovo/.gemini/antigravity/brain/85facdc7-2477-4257-86c6-5363f116fd87/scratch"
)
UPLOADED_DIR = Path(
    "C:/Users/Lenovo/.gemini/antigravity/brain/85facdc7-2477-4257-86c6-5363f116fd87/.user_uploaded"
)
OUT_MODEL_PATH = Path("src/lib/server/weaponCutoutModel.json")


def extract_clean_sprite_from_hsvalues(bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray] | None:
    """
    Given a high-res hsvalues render on a solid black (#000000) background,
    uses corner-seeded flood-fill + continuous alpha unmixing so exterior black is 100% removed
    while dark gunmetal interior parts remain 100% opaque.
    Returns (rgb_decontaminated, alpha_float_0_1).
    """
    h, w = bgr.shape[:2]
    if h < 128 or w < 128:
        return None
    rgb = cv2.cvtColor(bgr[:, :, :3], cv2.COLOR_BGR2RGB).astype(np.float32)

    # Crop outer 2% in case of thin border artifacts
    m = max(2, int(min(h, w) * 0.02))
    rgb_c = rgb[m : h - m, m : w - m]
    ch, cw = rgb_c.shape[:2]

    max_c = rgb_c.max(axis=2)
    # Candidate background pixels: very dark (< 14)
    dark = (max_c < 14.0).astype(np.uint8)

    # Connected components of non-dark pixels, then flood-fill dark from all 4 borders
    inv_labels_n, labels = cv2.connectedComponents(dark, connectivity=8)
    border_labels = set()
    border_labels.update(labels[0, :].tolist())
    border_labels.update(labels[ch - 1, :].tolist())
    border_labels.update(labels[:, 0].tolist())
    border_labels.update(labels[:, cw - 1].tolist())
    border_labels.discard(0)

    ext_bg = np.isin(labels, list(border_labels))

    # Also open small enclosed holes (like trigger guards / stock loops) that are pure black (< 5)
    pure_black_holes = (max_c < 4.5) & (~ext_bg)
    hole_n, hole_lbl, hole_stats, _ = cv2.connectedComponentsWithStats(
        pure_black_holes.astype(np.uint8), connectivity=8
    )
    for idx in range(1, hole_n):
        if hole_stats[idx, cv2.CC_STAT_AREA] >= max(16, int(ch * cw * 0.0004)):
            ext_bg |= hole_lbl == idx

    # Soft alpha ramp along exterior boundary (unmix anti-aliased / glowing dark fringe)
    dist_to_bg = cv2.distanceTransform((~ext_bg).astype(np.uint8), cv2.DIST_L2, 3)
    alpha = np.where(ext_bg, 0.0, 1.0).astype(np.float32)
    edge_zone = (~ext_bg) & (dist_to_bg <= 2.5)
    edge_ramp = np.clip((max_c - 6.0) / 36.0, 0.05, 1.0)
    alpha = np.where(edge_zone, np.minimum(1.0, np.maximum(edge_ramp, dist_to_bg / 2.5)), alpha)

    # Keep main weapon components (remove tiny 1-3px dust specks)
    fg_bin = (alpha > 0.12).astype(np.uint8)
    n_cc, cc_lbl, cc_stats, _ = cv2.connectedComponentsWithStats(fg_bin, connectivity=8)
    total_fg = max(1, int(fg_bin.sum()))
    if total_fg < ch * cw * 0.015 or total_fg > ch * cw * 0.75:
        return None
    keep = np.zeros_like(fg_bin, dtype=bool)
    for idx in range(1, n_cc):
        if cc_stats[idx, cv2.CC_STAT_AREA] >= max(25, int(total_fg * 0.005)):
            keep |= cc_lbl == idx
    alpha = np.where(keep, alpha, 0.0)

    # Color decontamination against black background: C_true = C / max(alpha, 0.15) on soft edges
    safe_a = np.maximum(alpha[:, :, None], 0.22)
    rgb_clean = np.where(
        (alpha[:, :, None] > 0.0) & (alpha[:, :, None] < 0.92),
        np.clip(rgb_c / safe_a, 0.0, 255.0),
        rgb_c,
    )
    return rgb_clean.astype(np.uint8), alpha


def fetch_training_sprites(max_sprites: int = 34) -> list[tuple[np.ndarray, np.ndarray]]:
    cache_dir = SCRATCH_DIR / "hs_sprites"
    cache_dir.mkdir(parents=True, exist_ok=True)

    cached_files = sorted(cache_dir.glob("sprite_*.png"))
    sprites: list[tuple[np.ndarray, np.ndarray]] = []
    if len(cached_files) >= 20:
        for p in cached_files[:max_sprites]:
            im = cv2.imread(str(p), cv2.IMREAD_UNCHANGED)
            if im is not None and im.shape[2] == 4:
                rgb = cv2.cvtColor(im[:, :, :3], cv2.COLOR_BGR2RGB)
                alpha = im[:, :, 3].astype(np.float32) / 255.0
                sprites.append((rgb, alpha))
        if sprites:
            return sprites

    req = urllib.request.Request(
        HSVALUES_URL,
        headers={"apikey": HSVALUES_KEY, "Authorization": "Bearer " + HSVALUES_KEY},
    )
    rows = json.loads(urllib.request.urlopen(req, timeout=15).read().decode("utf8"))
    random.Random(42).shuffle(rows)

    for r in rows:
        if len(sprites) >= max_sprites:
            break
        u = r.get("public_image_url")
        if not u:
            continue
        try:
            raw = urllib.request.urlopen(u, timeout=10).read()
            im = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_UNCHANGED)
            if im is None:
                continue
            extracted = extract_clean_sprite_from_hsvalues(im)
            if extracted is None:
                continue
            rgb, alpha = extracted
            rgba_bgr = np.dstack([cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), (alpha * 255).astype(np.uint8)])
            cv2.imwrite(str(cache_dir / f"sprite_{len(sprites):02d}.png"), rgba_bgr)
            sprites.append((rgb, alpha))
        except Exception:
            continue
    return sprites


def render_rarity_tile_bg(size: int, theme: str, rng: random.Random) -> tuple[np.ndarray, np.ndarray]:
    """
    Synthesizes an authentic Hypershot inventory tile (RGB) and border_mask (1 on outer frame/outside, 0 inside).
    Themes: legendary, secret, mythic, epic, rare, uncommon, common, black_hsvalues.
    """
    img = np.zeros((size, size, 3), dtype=np.float32)
    ys = np.linspace(0.0, 1.0, size, dtype=np.float32)[:, None]

    if theme == "black_hsvalues":
        noise = rng.uniform(0.0, 2.0)
        img[:, :] = [noise, noise, noise]
        b_mask = np.zeros((size, size), dtype=np.uint8)
        # Occasional 2-5px edge crop strip like Image 3 (f369a1a7.png)
        if rng.random() < 0.5:
            strip = rng.randint(2, 5)
            side = rng.choice(["right", "left", "top"])
            col = [rng.uniform(40, 110), rng.uniform(20, 60), rng.uniform(5, 30)]
            if side == "right":
                img[:, size - strip :] = col
                b_mask[:, size - strip :] = 1
            elif side == "left":
                img[:, :strip] = col
                b_mask[:, :strip] = 1
            else:
                img[:strip, :] = col
                b_mask[:strip, :] = 1
        return img.astype(np.uint8), b_mask

    palettes = {
        "legendary": ([15, 8, 0], [122, 62, 0], [255, 195, 70]),
        "secret": ([22, 2, 4], [110, 10, 14], [240, 42, 48]),
        "epic": ([18, 4, 34], [92, 16, 128], [215, 95, 255]),
        "rare": ([4, 16, 38], [14, 72, 145], [75, 175, 255]),
        "uncommon": ([4, 24, 10], [16, 96, 34], [80, 225, 110]),
        "common": ([18, 20, 24], [62, 66, 74], [155, 162, 175]),
    }

    if theme == "mythic":
        # Multi-band horizontal gradient (teal -> navy -> purple -> magenta)
        bands = np.array(
            [[8, 48, 66], [16, 34, 76], [52, 18, 86], [88, 8, 78]], dtype=np.float32
        )
        pos = ys[:, 0] * (len(bands) - 1)
        idx0 = np.clip(np.floor(pos).astype(int), 0, len(bands) - 2)
        frac = (pos - idx0)[:, None]
        row_cols = bands[idx0] * (1.0 - frac) + bands[idx0 + 1] * frac
        img[:, :] = row_cols[:, None, :]
        border_col = np.array([95, 245, 215], dtype=np.float32)
    else:
        c_top, c_bot, b_col = palettes[theme]
        c_top_a = np.array(c_top, dtype=np.float32) + rng.uniform(-5, 5)
        c_bot_a = np.array(c_bot, dtype=np.float32) + rng.uniform(-8, 8)
        row_cols = c_top_a[None, :] * (1.0 - ys) + c_bot_a[None, :] * ys
        img[:, :] = row_cols[:, None, :]
        border_col = np.array(b_col, dtype=np.float32)

    # Rounded outer border & dark exterior corners
    pad = int(round(size * rng.uniform(0.055, 0.085)))
    rad = int(round(size * rng.uniform(0.14, 0.19)))
    thick = max(3, int(round(size * rng.uniform(0.032, 0.048))))

    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    cx, cy = (size - 1) / 2.0, (size - 1) / 2.0
    half = (size - 2 * pad) / 2.0 - rad
    qx = np.maximum(np.abs(xx - cx) - half, 0.0)
    qy = np.maximum(np.abs(yy - cy) - half, 0.0)
    sdf = np.sqrt(qx * qx + qy * qy) - rad  # < 0 inside interior, 0 on inner border, > 0 outside

    outside = sdf > thick
    on_border = (sdf >= -1.5) & (sdf <= thick)
    ext_col = np.array([22, 12, 28], dtype=np.float32)

    # Smooth border blend
    img[outside] = ext_col
    border_t = np.clip(1.0 - np.abs(sdf - thick * 0.35) / (thick * 0.85), 0.0, 1.0)[:, :, None]
    img = np.where(on_border[:, :, None], img * (1.0 - border_t) + border_col * border_t, img)

    b_mask = (sdf >= -1.2).astype(np.uint8)
    return np.clip(img, 0, 255).astype(np.uint8), b_mask


def stamp_hud_overlays(
    canvas: np.ndarray, rng: random.Random
) -> tuple[np.ndarray, np.ndarray]:
    """
    Stamps authentic Hypershot HUD elements:
    - Top trait badges + black-stroked white level digits ('1', '2', '3')
    - Bottom serial/price text ('#16171 2', '$5.00M', '$400.8K', '$64,800') with thick black outline
    - Occasional center '?' mystery icon
    Returns (composited_rgb, hud_binary_mask).
    """
    size = canvas.shape[0]
    out = canvas.copy()
    hud_layer = np.zeros((size, size, 4), dtype=np.uint8)

    # 1. Top trait icons + level digits (70% chance)
    if rng.random() < 0.72:
        n_traits = rng.randint(1, 3)
        start_x = int(size * rng.uniform(0.24, 0.36))
        step_x = int(size * 0.21)
        ty = int(size * rng.uniform(0.15, 0.21))
        for idx in range(n_traits):
            tx = start_x + idx * step_x
            if tx > int(size * 0.84):
                break
            icon_r = max(5, int(size * rng.uniform(0.055, 0.075)))
            ic_col = rng.choice(
                [(155, 175, 195, 255), (210, 215, 230, 255), (175, 130, 160, 255), (130, 185, 225, 255)]
            )
            cv2.circle(hud_layer, (tx, ty), icon_r, (18, 18, 22, 240), -1, lineType=cv2.LINE_AA)
            cv2.circle(hud_layer, (tx, ty), max(2, icon_r - 2), ic_col, -1, lineType=cv2.LINE_AA)
            lvl = str(rng.randint(1, 3))
            f_scale = max(0.35, size / 250.0)
            pos = (tx + max(1, icon_r // 3), ty + icon_r)
            cv2.putText(hud_layer, lvl, pos, cv2.FONT_HERSHEY_DUPLEX, f_scale, (8, 8, 10, 255), 3, cv2.LINE_AA)
            cv2.putText(hud_layer, lvl, pos, cv2.FONT_HERSHEY_DUPLEX, f_scale, (250, 250, 252, 255), 1, cv2.LINE_AA)

    # 2. Bottom serial '#16171 2' or price '$5.00M' / '???' (84% chance)
    if rng.random() < 0.84:
        is_price = rng.random() < 0.50
        if is_price:
            txt = rng.choice(["$5.00M", "$400.8K", "$590.1K", "$64,800", "$1.25M", "$85.0K", "$38,989", "???"])
            fg_col = (95, 248, 45, 255)
        else:
            txt = f"#{rng.randint(100, 29999)}"
            fg_col = (242, 244, 248, 255)
        f_scale = max(0.42, size / 215.0)
        (tw, th), _ = cv2.getTextSize(txt, cv2.FONT_HERSHEY_DUPLEX, f_scale, 2)
        bx = max(int(size * 0.14), (size - tw) // 2 - rng.randint(0, 8))
        by = int(size * rng.uniform(0.83, 0.88))
        cv2.putText(hud_layer, txt, (bx, by), cv2.FONT_HERSHEY_DUPLEX, f_scale, (5, 5, 7, 255), 5, cv2.LINE_AA)
        cv2.putText(hud_layer, txt, (bx, by), cv2.FONT_HERSHEY_DUPLEX, f_scale, fg_col, 2, cv2.LINE_AA)

        if not is_price and rng.random() < 0.65:
            cnt_txt = str(rng.randint(2, 9))
            cx_p = min(int(size * 0.84), bx + tw + 4)
            cv2.putText(hud_layer, cnt_txt, (cx_p, by), cv2.FONT_HERSHEY_DUPLEX, f_scale, (5, 5, 7, 255), 5, cv2.LINE_AA)
            cv2.putText(hud_layer, cnt_txt, (cx_p, by), cv2.FONT_HERSHEY_DUPLEX, f_scale, (250, 120, 65, 255), 2, cv2.LINE_AA)

    # 3. Occasional '?' overlay (18% chance)
    if rng.random() < 0.18:
        f_scale = max(0.85, size / 110.0)
        (qw, qh), _ = cv2.getTextSize("?", cv2.FONT_HERSHEY_DUPLEX, f_scale, 3)
        qx = (size - qw) // 2
        qy = (size + qh) // 2 - int(size * 0.04)
        cv2.putText(hud_layer, "?", (qx, qy), cv2.FONT_HERSHEY_DUPLEX, f_scale, (255, 255, 255, 255), 3, cv2.LINE_AA)

    a = hud_layer[:, :, 3:4].astype(np.float32) / 255.0
    comp = out.astype(np.float32) * (1.0 - a) + hud_layer[:, :, :3].astype(np.float32) * a
    return np.clip(comp, 0, 255).astype(np.uint8), (hud_layer[:, :, 3] > 32).astype(np.uint8)


# =====================================================================
# Shared Feature Extractor (Must match TypeScript weaponCutoutEngine.ts 1-to-1!)
# =====================================================================

def estimate_tile_frame_and_row_bg(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray, bool]:
    """
    Detects whether the image has a rounded rarity tile frame or is an hsvalues black-box sprite,
    and estimates the 1D vertical background profile BG(y) [H, 3] plus outer frame mask [H, W].
    """
    h, w = rgb.shape[:2]
    rgb_f = rgb.astype(np.float32)

    # Check interior sampling strips at x = 10%..16% and x = 84%..90% across middle rows y = 28%..68%
    x_l1, x_l2 = max(1, int(w * 0.09)), max(2, int(w * 0.16))
    x_r1, x_r2 = min(w - 2, int(w * 0.84)), min(w - 1, int(w * 0.91))

    mid_y1, mid_y2 = int(h * 0.28), int(h * 0.68)
    left_mid = np.median(rgb_f[mid_y1:mid_y2, x_l1:x_l2], axis=1)
    right_mid = np.median(rgb_f[mid_y1:mid_y2, x_r1:x_r2], axis=1)
    inner_med = 0.5 * (np.median(left_mid, axis=0) + np.median(right_mid, axis=0))

    # Compare outer 4% edge ring brightness/saturation vs inner background to detect rounded rarity border
    edge_w = max(2, int(min(h, w) * 0.045))
    top_edge = np.median(rgb_f[:edge_w, int(w * 0.25) : int(w * 0.75)], axis=(0, 1))
    left_edge = np.median(rgb_f[int(h * 0.25) : int(h * 0.75), :edge_w], axis=(0, 1))
    right_edge = np.median(rgb_f[int(h * 0.25) : int(h * 0.75), w - edge_w :], axis=(0, 1))
    edge_diff = max(
        float(np.linalg.norm(top_edge - inner_med)),
        float(np.linalg.norm(left_edge - inner_med)),
        float(np.linalg.norm(right_edge - inner_med)),
    )
    is_black_box = float(inner_med.max()) < 14.0 and edge_diff < 28.0

    # Estimate BG(y) for every row y
    bg_rows = np.zeros((h, 3), dtype=np.float32)
    if is_black_box:
        # Solid near-black hsvalues background (ignore any thin crop artifact on outer 4% border)
        base_col = np.median(
            np.vstack([left_mid, right_mid]), axis=0
        )
        base_col = np.minimum(base_col, 6.0)
        bg_rows[:] = base_col[None, :]
    else:
        # For each row y in [11%..89%], pick the darker/lower-saturation side between left & right interior strips
        # (since the weapon hits top-left and bottom-right, at least one side strip is pure background on every row!)
        valid_ys = []
        valid_cols = []
        y_start, y_end = max(1, int(h * 0.11)), min(h - 1, int(h * 0.89))
        for y in range(y_start, y_end):
            cl = np.median(rgb_f[y, x_l1:x_l2], axis=0)
            cr = np.median(rgb_f[y, x_r1:x_r2], axis=0)
            # In Hypershot, top-half weapon is on the left (so right strip is clean BG);
            # bottom-half weapon is on the right (so left strip is clean BG).
            if abs(float( np.linalg.norm(cl - cr) )) < 14.0:
                c = 0.5 * (cl + cr)
            elif y < h * 0.48:
                c = cr if np.linalg.norm(cr) <= np.linalg.norm(cl) + 25.0 else cl
            else:
                c = cl if np.linalg.norm(cl) <= np.linalg.norm(cr) + 25.0 else cr
            valid_ys.append(y)
            valid_cols.append(c)

        valid_ys_arr = np.array(valid_ys, dtype=np.float32)
        valid_cols_arr = np.array(valid_cols, dtype=np.float32)

        # Smooth row profile with median + Gaussian 1D filter so local weapon overlap spikes disappear
        all_ys = np.arange(h, dtype=np.float32)
        for ch_idx in range(3):
            interp = np.interp(all_ys, valid_ys_arr, valid_cols_arr[:, ch_idx])
            k_len = max(5, (h // 8) | 1)
            smoothed = cv2.GaussianBlur(interp.reshape(-1, 1), (1, k_len), 0).ravel()
            bg_rows[:, ch_idx] = smoothed

    # Construct outer frame exclusion mask
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = xx / max(w - 1, 1)
    ny = yy / max(h - 1, 1)

    if is_black_box:
        # Only mask outer 3% if non-black edge artifact exists (like f369a1a7.png right brown bar!)
        diff_from_bg = np.linalg.norm(rgb_f - bg_rows[:, None, :], axis=2)
        near_outer = (nx < 0.035) | (nx > 0.965) | (ny < 0.035) | (ny > 0.965)
        # Column/row strip detector: if >65% of an outer column/row differs from black, it's a crop border strip!
        frame_mask = np.zeros((h, w), dtype=bool)
        for x in list(range(0, max(1, int(w * 0.05)))) + list(range(min(w, int(w * 0.95)), w)):
            if np.mean(diff_from_bg[:, x] > 12.0) > 0.55:
                frame_mask[:, x] = True
        for y in list(range(0, max(1, int(h * 0.05)))) + list(range(min(h, int(h * 0.95)), h)):
            if np.mean(diff_from_bg[y, :] > 12.0) > 0.55:
                frame_mask[y, :] = True
        _ = near_outer
    else:
        # Rounded inner boundary of Hypershot tile frame (~8.2% inset, ~16% corner radius)
        pad_x = w * 0.082
        pad_y = h * 0.082
        rad = min(w, h) * 0.155
        cx, cy = (w - 1) / 2.0, (h - 1) / 2.0
        hx = max(1.0, (w - 2.0 * pad_x) / 2.0 - rad)
        hy = max(1.0, (h - 2.0 * pad_y) / 2.0 - rad)
        qx = np.maximum(np.abs(xx - cx) - hx, 0.0)
        qy = np.maximum(np.abs(yy - cy) - hy, 0.0)
        sdf = np.sqrt(qx * qx + qy * qy) - rad
        frame_mask = sdf >= 0.0

    return bg_rows, frame_mask, not is_black_box


def compute_pixel_features(rgb: np.ndarray, bg_rows: np.ndarray, has_tile_frame: bool) -> np.ndarray:
    """
    Computes a 24-dimensional feature vector per pixel [H, W, 24]:
    Exact math ported 1-to-1 into TypeScript weaponCutoutEngine.ts!
    """
    h, w = rgb.shape[:2]
    rgb_f = rgb.astype(np.float32)
    bg_img = np.broadcast_to(bg_rows[:, None, :], (h, w, 3)).astype(np.float32)

    diff = (rgb_f - bg_img) / 255.0
    dist_l2 = np.sqrt(np.sum(diff * diff, axis=2))  # 0..1.732
    max_abs = np.max(np.abs(diff), axis=2)

    lum = (0.299 * rgb_f[:, :, 0] + 0.587 * rgb_f[:, :, 1] + 0.114 * rgb_f[:, :, 2]) / 255.0
    bg_lum = (0.299 * bg_img[:, :, 0] + 0.587 * bg_img[:, :, 1] + 0.114 * bg_img[:, :, 2]) / 255.0
    lum_diff = lum - bg_lum

    max_rgb = np.max(rgb_f, axis=2)
    min_rgb = np.min(rgb_f, axis=2)
    sat = np.where(max_rgb > 1.0, (max_rgb - min_rgb) / np.maximum(max_rgb, 1.0), 0.0)

    # Box-filter neighborhood statistics (3x3 and 7x7 — trivial O(1) integral image in TS!)
    dist_mean3 = cv2.blur(dist_l2, (3, 3))
    dist_mean7 = cv2.blur(dist_l2, (7, 7))
    lum_mean3 = cv2.blur(lum, (3, 3))
    lum_mean7 = cv2.blur(lum, (7, 7))
    lum_sq_mean5 = cv2.blur(lum * lum, (5, 5))
    lum_mean5 = cv2.blur(lum, (5, 5))
    lum_std5 = np.sqrt(np.maximum(0.0, lum_sq_mean5 - lum_mean5 * lum_mean5))

    k3 = np.ones((3, 3), np.uint8)
    k5 = np.ones((5, 5), np.uint8)
    lum_min3 = cv2.erode(lum, k3)
    lum_max5 = cv2.dilate(lum, k5)
    lum_min5 = cv2.erode(lum, k5)
    sat_mean3 = cv2.blur(sat, (3, 3))

    # Text-stroke signature: very dark black outline pixel (< 0.10) right next to bright white/green/orange glyph (> 0.65)
    stroke_halo = ((lum_min5 < 0.11) & (lum_max5 > 0.62)).astype(np.float32)
    # Neutral white/grey glyph indicator (high lum, low saturation)
    white_glyph = np.clip((lum - 0.55) * 2.2, 0.0, 1.0) * (1.0 - sat)

    # Weapon outline / boundary gradient features (detects glass domes & dark silhouettes against smooth BG)
    gx_r = cv2.Sobel(diff[:, :, 0], cv2.CV_32F, 1, 0, ksize=3) * 0.25
    gy_r = cv2.Sobel(diff[:, :, 0], cv2.CV_32F, 0, 1, ksize=3) * 0.25
    gx_g = cv2.Sobel(diff[:, :, 1], cv2.CV_32F, 1, 0, ksize=3) * 0.25
    gy_g = cv2.Sobel(diff[:, :, 1], cv2.CV_32F, 0, 1, ksize=3) * 0.25
    gx_b = cv2.Sobel(diff[:, :, 2], cv2.CV_32F, 1, 0, ksize=3) * 0.25
    gy_b = cv2.Sobel(diff[:, :, 2], cv2.CV_32F, 0, 1, ksize=3) * 0.25
    edge_mag = np.sqrt(gx_r * gx_r + gy_r * gy_r + gx_g * gx_g + gy_g * gy_g + gx_b * gx_b + gy_b * gy_b)
    edge_max5 = cv2.dilate(edge_mag, k5)
    dist_max5 = cv2.dilate(dist_l2, k5)
    tile_lum_med = float(np.median(lum))
    dark_tile_flag = np.full((h, w), 1.0 if tile_lum_med < 0.30 else 0.0, dtype=np.float32)

    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = xx / max(w - 1, 1)
    ny = yy / max(h - 1, 1)
    # Distance to main diagonal (nx == ny) where Hypershot weapons sit!
    diag_dist = np.abs(nx - ny)
    anti_diag = (nx + ny) * 0.5
    border_dist = np.minimum(np.minimum(nx, 1.0 - nx), np.minimum(ny, 1.0 - ny))

    # Top-trait zone (ny in 0.07..0.32, nx in 0.22..0.85) & bottom-text zone (ny in 0.70..0.92)
    in_top_hud_zone = ((ny >= 0.06) & (ny <= 0.32) & (nx >= 0.22) & (nx <= 0.86)).astype(np.float32)
    in_bot_hud_zone = ((ny >= 0.70) & (ny <= 0.93) & (nx >= 0.12) & (nx <= 0.88)).astype(np.float32)
    tile_flag = np.full((h, w), 1.0 if has_tile_frame else 0.0, dtype=np.float32)

    feats = np.stack(
        [
            nx,
            ny,
            diag_dist,
            anti_diag,
            border_dist,
            tile_flag,
            in_top_hud_zone,
            in_bot_hud_zone,
            rgb_f[:, :, 0] / 255.0,
            rgb_f[:, :, 1] / 255.0,
            rgb_f[:, :, 2] / 255.0,
            sat,
            sat_mean3,
            diff[:, :, 0],
            diff[:, :, 1],
            diff[:, :, 2],
            lum_diff,
            dist_l2,
            max_abs,
            dist_mean3,
            dist_mean7,
            lum_std5,
            stroke_halo,
            white_glyph,
            edge_mag,
            edge_max5,
            dist_max5,
            dark_tile_flag,
        ],
        axis=2,
    )
    return feats.astype(np.float32)


def train_models() -> None:
    print("1. Fetching & cleaning ground-truth 3D weapon sprites from hsvalues...")
    sprites = fetch_training_sprites(34)
    print(f"   Loaded {len(sprites)} clean ground-truth weapon sprites.")
    if len(sprites) < 8:
        raise RuntimeError("Insufficient sprites fetched for training.")

    rng = random.Random(2026)
    themes = ["legendary", "secret", "mythic", "epic", "rare", "uncommon", "common", "black_hsvalues"]

    X_seg_list: list[np.ndarray] = []
    y_seg_list: list[np.ndarray] = []

    X_sr_list: list[np.ndarray] = []
    y_sr_list: list[np.ndarray] = []

    print("2. Synthesizing 300 multi-rarity in-game HUD tiles (including locked/dark & boundary-focused) & extracting training features...")
    for idx in range(300):
        rgb_hi, alpha_hi = sprites[idx % len(sprites)]
        theme = themes[idx % len(themes)]
        tile_sz = rng.randint(120, 176)

        bg_tile, border_gt = render_rarity_tile_bg(tile_sz, theme, rng)

        # Resize weapon sprite into tile interior
        inner_pad = int(tile_sz * (0.04 if theme == "black_hsvalues" else rng.uniform(0.08, 0.12)))
        w_sz = tile_sz - 2 * inner_pad
        sp_rgb = cv2.resize(rgb_hi, (w_sz, w_sz), interpolation=cv2.INTER_AREA)
        sp_a = cv2.resize(alpha_hi, (w_sz, w_sz), interpolation=cv2.INTER_AREA)

        weapon_layer_rgb = np.zeros_like(bg_tile)
        weapon_layer_a = np.zeros((tile_sz, tile_sz), dtype=np.float32)
        weapon_layer_rgb[inner_pad : inner_pad + w_sz, inner_pad : inner_pad + w_sz] = sp_rgb
        weapon_layer_a[inner_pad : inner_pad + w_sz, inner_pad : inner_pad + w_sz] = sp_a

        comp = (
            bg_tile.astype(np.float32) * (1.0 - weapon_layer_a[:, :, None])
            + weapon_layer_rgb.astype(np.float32) * weapon_layer_a[:, :, None]
        ).astype(np.uint8)

        # Simulate darkened/locked inventory tile on 32% of in-game tiles before stamping bright HUD '?' / '???'
        if theme != "black_hsvalues" and rng.random() < 0.32:
            dim_factor = rng.uniform(0.36, 0.56)
            comp = np.clip(comp.astype(np.float32) * dim_factor, 0, 255).astype(np.uint8)

        if theme != "black_hsvalues":
            comp, hud_gt = stamp_hud_overlays(comp, rng)
        else:
            hud_gt = np.zeros((tile_sz, tile_sz), dtype=np.uint8)

        # Mild JPEG compression simulation on 40% of tiles
        if rng.random() < 0.4:
            _, enc = cv2.imencode(".jpg", cv2.cvtColor(comp, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), rng.randint(82, 95)])
            comp = cv2.cvtColor(cv2.imdecode(enc, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)

        bg_rows, frame_mask, has_tile = estimate_tile_frame_and_row_bg(comp)
        feats = compute_pixel_features(comp, bg_rows, has_tile)

        # Labels: 0 = BG/Frame, 1 = HUD overlay, 2 = Weapon sprite
        labels = np.zeros((tile_sz, tile_sz), dtype=np.int32)
        labels[weapon_layer_a >= 0.25] = 2
        labels[hud_gt > 0] = 1
        labels[border_gt > 0] = 0

        # Sample balanced pixels from interior (~frame_mask)
        valid_mask = ~frame_mask
        for cls_id, cap in [(0, 170), (1, 170), (2, 220)]:
            ys_c, xs_c = np.where(valid_mask & (labels == cls_id))
            if len(ys_c) == 0:
                continue
            pick_n = min(cap, len(ys_c))
            chosen = rng.sample(range(len(ys_c)), pick_n)
            X_seg_list.append(feats[ys_c[chosen], xs_c[chosen]])
            y_seg_list.append(np.full(pick_n, cls_id, dtype=np.int32))

        # Collect Super-Resolution residual patch samples on weapon pixels (every 4th sprite)
        if idx < 64:
            target_sz = 384
            hr_rgb = cv2.resize(rgb_hi, (target_sz, target_sz), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
            hr_a = cv2.resize(alpha_hi, (target_sz, target_sz), interpolation=cv2.INTER_AREA)
            lr_rgb = cv2.resize(rgb_hi, (128, 128), interpolation=cv2.INTER_AREA)
            up_rgb = cv2.resize(lr_rgb, (target_sz, target_sz), interpolation=cv2.INTER_CUBIC).astype(np.float32) / 255.0

            # Predict high-frequency luminance residual from 5x5 luminance patch
            hr_y = 0.299 * hr_rgb[:, :, 0] + 0.587 * hr_rgb[:, :, 1] + 0.114 * hr_rgb[:, :, 2]
            up_y = 0.299 * up_rgb[:, :, 0] + 0.587 * up_rgb[:, :, 1] + 0.114 * up_rgb[:, :, 2]
            res_y = hr_y - up_y

            fg_ys, fg_xs = np.where((hr_a > 0.5) & (np.abs(res_y) > 0.004))
            fg_valid = [
                k for k in range(len(fg_ys))
                if 3 <= fg_ys[k] < target_sz - 3 and 3 <= fg_xs[k] < target_sz - 3
            ]
            if fg_valid:
                picks = rng.sample(fg_valid, min(450, len(fg_valid)))
                for k in picks:
                    py, px = int(fg_ys[k]), int(fg_xs[k])
                    patch = up_y[py - 2 : py + 3, px - 2 : px + 3].ravel() - up_y[py, px]
                    X_sr_list.append(patch)
                    y_sr_list.append(res_y[py, px])

    X_seg = np.vstack(X_seg_list)
    y_seg = np.concatenate(y_seg_list)
    print(f"3. Training 3-Class Segmentation Neural Network on {len(X_seg):,} samples...")

    X_tr, X_val, y_tr, y_val = train_test_split(X_seg, y_seg, test_size=0.15, random_state=42, stratify=y_seg)
    scaler = StandardScaler()
    X_tr_s = scaler.fit_transform(X_tr)
    X_val_s = scaler.transform(X_val)

    mlp = MLPClassifier(
        hidden_layer_sizes=(96, 48),
        activation="relu",
        max_iter=220,
        batch_size=512,
        learning_rate_init=0.0015,
        early_stopping=True,
        n_iter_no_change=15,
        random_state=42,
    )
    mlp.fit(X_tr_s, y_tr)
    val_preds = mlp.predict(X_val_s)
    print(f"   Validation Accuracy: {accuracy_score(y_val, val_preds) * 100:.2f}%")
    print(classification_report(y_val, val_preds, target_names=["BG/Frame", "HUD/Numbers", "Weapon"]))

    # Train 5x5 learned Super-Resolution detail kernel
    X_sr = np.array(X_sr_list, dtype=np.float32)
    y_sr = np.array(y_sr_list, dtype=np.float32)
    sr_reg = Ridge(alpha=1.0, fit_intercept=False)
    sr_reg.fit(X_sr, y_sr)
    sr_kernel_5x5 = sr_reg.coef_.reshape(5, 5)
    print("4. Learned 5x5 Super-Resolution Detail Kernel:")
    print(np.round(sr_kernel_5x5, 4))

    model_json = {
        "version": 1,
        "featureCount": int(X_seg.shape[1]),
        "classes": ["bg", "hud", "weapon"],
        "mean": [round(float(v), 6) for v in scaler.mean_],
        "scale": [round(float(v), 6) for v in scaler.scale_],
        "coefs": [
            [[round(float(w), 6) for w in row] for row in mat]
            for mat in mlp.coefs_
        ],
        "intercepts": [
            [round(float(b), 6) for b in vec]
            for vec in mlp.intercepts_
        ],
        "srKernel5x5": [[round(float(v), 6) for v in row] for row in sr_kernel_5x5],
    }

    OUT_MODEL_PATH.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(model_json, separators=(",", ":"))
    OUT_MODEL_PATH.write_text(serialized, encoding="utf8")
    print(f"5. Exported compact model to {OUT_MODEL_PATH} ({len(serialized):,} bytes)")


if __name__ == "__main__":
    train_models()
