"""
Ekstrak stat senjata Hypershot dari screenshot kartu senjata:
- Membaca langsung angka putih di atas tiap bar spread (termasuk angka '8' di atas garis atas kotak)
  menggunakan Multi-Pass RapidOCR (use_angle_cls=False) + Model ML Glyph Hypershot + Ramp-Plateau solver.
- Tidak pernah menebak angka aneh seperti 8.33 dari tinggi bar; tinggi bar hanya dipakai untuk memvalidasi
  agar '0.08' tidak salah terbaca '8'.
- Stat utama (DPS, Body, HS, RPS, Ammo) dibaca dengan RapidOCR + fallback ML Glyph pada bounding box angka.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
import cv2
import joblib
import numpy as np
from rapidocr_onnxruntime import RapidOCR

MODEL_PATH = Path(__file__).resolve().parent / "hypershot_digit_model.joblib"
_DIGIT_MODEL = None


def get_digit_model():
    global _DIGIT_MODEL
    if _DIGIT_MODEL is None and MODEL_PATH.exists():
        _DIGIT_MODEL = joblib.load(MODEL_PATH)
    return _DIGIT_MODEL


def glyph_to_feature(gray_crop: np.ndarray) -> np.ndarray:
    h, w = gray_crop.shape[:2]
    target = 20
    scale = target / max(h, w, 1)
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    resized = cv2.resize(gray_crop, (nw, nh), interpolation=cv2.INTER_AREA)

    canvas = np.zeros((24, 24), dtype=np.float32)
    y0 = (24 - nh) // 2
    x0 = (24 - nw) // 2
    canvas[y0:y0 + nh, x0:x0 + nw] = resized.astype(np.float32) / 255.0

    row_proj = canvas.mean(axis=1)
    col_proj = canvas.mean(axis=0)
    aspect = np.array([min(3.5, h / max(w, 1)), min(3.5, w / max(h, 1))], dtype=np.float32)
    return np.concatenate([canvas.flatten(), row_proj, col_proj, aspect])


def read_tight_box_with_ml(patch_bgr: np.ndarray, white_only: bool = False, stop_at_pipe: bool = False) -> float | None:
    model = get_digit_model()
    if model is None or patch_bgr is None or patch_bgr.size == 0:
        return None

    up = cv2.resize(patch_bgr, None, fx=3.5, fy=3.5, interpolation=cv2.INTER_LANCZOS4)
    if white_only:
        hsv = cv2.cvtColor(up, cv2.COLOR_BGR2HSV)
        mask = cv2.inRange(hsv, np.array([0, 0, 150]), np.array([180, 75, 255]))
    else:
        gray = cv2.cvtColor(up, cv2.COLOR_BGR2GRAY)
        _, mask = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(mask, connectivity=8)
    chars: list[tuple[int, int, int, np.ndarray]] = []
    patch_h, patch_w = up.shape[:2]
    for lbl in range(1, num_labels):
        x, y, w, h, area = stats[lbl]
        if area < 9 or w > patch_w * 0.88 or h < 4:
            continue
        comp_mask = ((labels[y:y + h, x:x + w] == lbl).astype(np.uint8)) * 255
        chars.append((int(centroids[lbl][0]), int(w), int(h), comp_mask))

    chars.sort(key=lambda c: c[0])
    if not chars:
        return None

    if stop_at_pipe:
        filtered = []
        max_h = max(c[2] for c in chars)
        for cx, cw, ch, g in chars:
            if ch > max_h * 0.85 and (ch / max(cw, 1)) > 3.8 and len(filtered) >= 1:
                break
            filtered.append((cx, cw, ch, g))
        chars = filtered

    if not chars:
        return None

    feats = np.array([glyph_to_feature(c[3]) for c in chars], dtype=np.float32)
    preds = model.predict(feats)
    raw_str = "".join(str(p) for p in preds).strip(".")
    if not re.fullmatch(r"\d+(?:\.\d+)?", raw_str):
        return None
    return float(raw_str)


def clean_ocr_token(txt: str) -> str:
    s = txt.strip().replace(",", ".")
    if s in ("O", "o", "D", "Q"):
        return "0"
    if s in ("l", "I", "|"):
        return "1"
    return s


def extract_numbers_with_slots(res: list, img_w: float, x_offset: float = 0.0) -> list[tuple[int, float, float]]:
    found: list[tuple[int, float, float]] = []
    if not res:
        return found

    for box, text, conf in res:
        xs = [p[0] for p in box]
        bx1, bx2 = min(xs), max(xs)
        clean = clean_ocr_token(text)

        # Pecah juga jika token berupa rentetan angka satu digit yang menyatu seperti "88" atau "0.240.24"
        if re.fullmatch(r"8{2,10}", clean):
            matches = list(re.finditer(r"8", clean))
        elif re.fullmatch(r"0{2,10}", clean):
            matches = list(re.finditer(r"0", clean))
        else:
            matches = list(re.finditer(r"\d+\.\d+|\d+", clean))

        if not matches:
            continue

        total_len = max(len(clean), 1)
        box_w = max(bx2 - bx1, 1.0)
        for m in matches:
            try:
                val = float(m.group(0))
            except ValueError:
                continue
            if not (0.0 <= val <= 8.0):
                continue
            mid_char = (m.start() + m.end()) / 2.0
            cx = bx1 + (mid_char / total_len) * box_w - x_offset
            slot = min(9, max(0, int((cx / max(img_w, 1.0)) * 10)))
            found.append((slot, val, float(conf)))

    return found


def measure_spread_box_and_bars(crop: np.ndarray) -> tuple[int, int, int, int, list[float], list[int]]:
    h, w = crop.shape[:2]
    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    yellow_mask = cv2.inRange(hsv, np.array([10, 80, 80]), np.array([40, 255, 255]))
    kernel = np.ones((2, 2), np.uint8)
    yellow_mask = cv2.morphologyEx(yellow_mask, cv2.MORPH_OPEN, kernel)

    ys_y, xs_y = np.where(yellow_mask > 0)
    if len(xs_y) < 15:
        return 0, w, 0, h, [0.0] * 10, [h // 2] * 10

    x_left = max(0, int(xs_y.min()) - 6)
    x_right = min(w, int(xs_y.max()) + 6)
    y_bottom = int(ys_y.max())

    gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
    row_means = gray[:, x_left:x_right].mean(axis=1)
    # Cari puncak bar kuning langsung dari seluruh tinggi crop (kuning tidak pernah mengenai teks putih/border abu)
    y_top_bars = int(ys_y.min())
    y_top_box = y_top_bars
    for y in range(max(0, y_top_bars - 2), -1, -1):
        if row_means[y] > 42 and np.mean(gray[y, x_left:x_right] > 45) > 0.65:
            y_top_box = y
            break

    box_h = max(y_bottom - y_top_box, 45)
    col_w = (x_right - x_left) / 10.0

    bar_norms: list[float] = []
    bar_tops: list[int] = []
    for i in range(10):
        c1 = max(0, int(x_left + i * col_w + col_w * 0.15))
        c2 = min(w, max(c1 + 1, int(x_left + (i + 1) * col_w - col_w * 0.15)))
        col_mask = yellow_mask[:, c1:c2]
        ys_col, _ = np.where(col_mask > 0)
        if len(ys_col) > 0:
            bar_px = int(ys_col.max()) - int(ys_col.min()) + 1
            bar_norms.append(min(1.0, bar_px / float(box_h)))
            bar_tops.append(int(ys_col.min()))
        else:
            bar_norms.append(0.0)
            bar_tops.append(y_bottom)

    return x_left, x_right, y_top_box, y_bottom, bar_norms, bar_tops


def is_value_consistent_with_bar_height(val: float, bar_norm: float) -> bool:
    if bar_norm <= 0.16 and val > 1.8:
        return False
    if bar_norm <= 0.25 and val > 3.0:
        return False
    if bar_norm >= 0.72 and val < 2.5:
        return False
    return True


def fit_ramp_plateau(observed: dict[int, float], bar_norms: list[float]) -> list[float] | None:
    if not observed:
        return None

    vals = list(observed.values())
    if len(set(vals)) == 1 and (max(bar_norms) - min(bar_norms)) < 0.08:
        return [min(8.0, max(0.0, vals[0]))] * 10

    if len(observed) == 10:
        arr = [min(8.0, max(0.0, observed[i])) for i in range(10)]
        is_mono = all(arr[i] <= arr[i + 1] + 1e-6 for i in range(9))
        has_flat_before_climb = any(
            abs(arr[i] - arr[i + 1]) < 1e-6 and arr[i + 1] < arr[-1] - 1e-6
            for i in range(9)
        )
        if is_mono and not has_flat_before_climb:
            return arr

    obs_items = sorted(observed.items())
    diffs = []
    for i in range(len(obs_items) - 1):
        idx1, v1 = obs_items[i]
        idx2, v2 = obs_items[i + 1]
        if v2 > v1 + 1e-6:
            diffs.append((v2 - v1) / (idx2 - idx1))

    step = round(float(np.median(diffs)), 2) if diffs else 0.0

    b0_candidates = [max(0.0, round(v - step * idx, 2)) for idx, v in obs_items]
    b0 = float(np.median(b0_candidates)) if b0_candidates else 0.0
    if b0 < 0.05:
        b0 = 0.0

    right_vals = [v for idx, v in obs_items if idx >= 5]
    if right_vals:
        cap = max(right_vals)
        for v in right_vals:
            if right_vals.count(v) >= 2:
                cap = v
                break
    else:
        cap = max(vals)

    tol = max(0.05, step * 0.45) if step > 0 else 0.15
    result: list[float] = []
    for i in range(10):
        pred = round(min(cap, b0 + step * i), 2)
        if i in observed and abs(observed[i] - pred) <= tol:
            result.append(observed[i])
        else:
            result.append(pred)

    for i in range(1, 10):
        if result[i] < result[i - 1]:
            result[i] = result[i - 1]
    return [min(8.0, max(0.0, float(v))) for v in result]


def extract_spread_from_crop(ocr: RapidOCR, img: np.ndarray, spread_label: dict) -> list[float] | None:
    h, w = img.shape[:2]
    y2 = max(0, int(spread_label["min_y"]) - 2)
    y1 = max(0, y2 - max(int(h * 0.42), 125))
    crop = img[y1:y2, :]
    if crop.size == 0:
        return None

    x_left, x_right, y_top_box, y_bottom, bar_norms, bar_tops = measure_spread_box_and_bars(crop)
    # PENTING: mulai 32px di ATAS y_top_box agar angka '8' di atas kotak (seperti Scorched Earth) tidak terpotong!
    roi_y1 = max(0, min(y_top_box, min(bar_tops)) - 32)
    roi = crop[roi_y1:min(crop.shape[0], y_bottom + 2), x_left:x_right]
    if roi.size == 0:
        return None

    roi_w = roi.shape[1]
    slot_candidates: dict[int, list[tuple[float, float]]] = {i: [] for i in range(10)}

    def collect_pass(img_pass: np.ndarray, scale: float, pad_x: int = 0) -> None:
        res, _ = ocr(img_pass)
        extracted = extract_numbers_with_slots(res, roi_w * scale, x_offset=float(pad_x))
        for slot, val, conf in extracted:
            if is_value_consistent_with_bar_height(val, bar_norms[slot]):
                slot_candidates[slot].append((val, conf))

    pad = 16
    # Pass 1: ROI asli 1x
    roi_p1 = cv2.copyMakeBorder(roi, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=(15, 15, 15))
    collect_pass(roi_p1, 1.0, pad_x=pad)

    # Pass 2: ROI upscale 2.5x LANCZOS4
    scale2 = 2.5
    roi_up = cv2.resize(roi, None, fx=scale2, fy=scale2, interpolation=cv2.INTER_LANCZOS4)
    roi_p2 = cv2.copyMakeBorder(roi_up, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=(15, 15, 15))
    collect_pass(roi_p2, scale2, pad_x=pad)

    # Pass 3: White-text mask inverted (sangat bersih untuk angka putih di atas garis border seperti angka 8)
    roi_hsv = cv2.cvtColor(roi_up, cv2.COLOR_BGR2HSV)
    white_mask = cv2.inRange(roi_hsv, np.array([0, 0, 150]), np.array([180, 75, 255]))
    inv_white = 255 - white_mask
    roi_p3 = cv2.copyMakeBorder(cv2.cvtColor(inv_white, cv2.COLOR_GRAY2BGR), pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=(255, 255, 255))
    collect_pass(roi_p3, scale2, pad_x=pad)

    # Pass 4: Untuk slot yang masih kosong, baca tepat di jendela angka di atas puncak bar ke-i
    col_w = (x_right - x_left) / 10.0
    for i in range(10):
        if slot_candidates[i]:
            continue
        bt = bar_tops[i]
        py2 = max(1, bt - 1)
        py1 = max(0, bt - 26)
        px1 = max(0, int(x_left + i * col_w - col_w * 0.08))
        px2 = min(crop.shape[1], int(x_left + (i + 1) * col_w + col_w * 0.08))
        num_patch = crop[py1:py2, px1:px2]
        ml_v = read_tight_box_with_ml(num_patch, white_only=True)
        if ml_v is not None and 0.0 <= ml_v <= 8.0 and is_value_consistent_with_bar_height(ml_v, bar_norms[i]):
            slot_candidates[i].append((ml_v, 0.95))

    observed: dict[int, float] = {}
    for i in range(10):
        cands = slot_candidates[i]
        if not cands:
            continue
        score_map: dict[float, float] = {}
        for val, conf in cands:
            score_map[val] = score_map.get(val, 0.0) + conf
        observed[i] = max(score_map.items(), key=lambda kv: kv[1])[0]

    return fit_ramp_plateau(observed, bar_norms)


def ocr_items_from_image(ocr: RapidOCR, img: np.ndarray, scale: float = 1.0) -> list[dict]:
    target = img if scale == 1.0 else cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_LANCZOS4)
    results, _ = ocr(target)
    items = []
    for box, text, conf in (results or []):
        xs = [p[0] / scale for p in box]
        ys = [p[1] / scale for p in box]
        items.append({
            "text": text.strip(),
            "conf": float(conf),
            "cx": sum(xs) / 4.0,
            "cy": sum(ys) / 4.0,
            "min_x": min(xs),
            "max_x": max(xs),
            "min_y": min(ys),
            "max_y": max(ys),
        })
    items.sort(key=lambda x: (x["cy"], x["cx"]))
    return items


def parse_ocr_results(ocr: RapidOCR, img: np.ndarray) -> dict:
    items = ocr_items_from_image(ocr, img, scale=1.0)
    if not items:
        return {"error": "Tidak ada teks terbaca dari gambar."}

    h, w = img.shape[:2]
    top_crop = img[0:int(h * 0.55), :]
    items_up = ocr_items_from_image(ocr, top_crop, scale=2.2) if top_crop.size > 0 else []

    data = {
        "name": "",
        "dps": None,
        "body": None,
        "hs": None,
        "rps": None,
        "ammo": None,
        "fireMode": None,
        "spread": None,
        "falloffDps": None,
        "falloffBody": None,
        "falloffHs": None,
        "startStuds": None,
        "endStuds": None,
        "minDamagePct": None,
    }

    # Check if screenshot is a Damage Falloff tooltip ("Full damage up to 50 studs, then drops to 60% by 120 studs.")
    joined_text = " ".join(it["text"] for it in items if it["text"])
    m_stud_tip = re.search(
        r"up\s*to\s*(\d+(?:\.\d+)?)\s*studs.*?drops?\s*to\s*(\d+(?:\.\d+)?)\s*%\s*(?:by|at)\s*(\d+(?:\.\d+)?)\s*studs",
        joined_text,
        re.I,
    )
    if m_stud_tip:
        data["startStuds"] = float(m_stud_tip.group(1))
        data["minDamagePct"] = float(m_stud_tip.group(2))
        data["endStuds"] = float(m_stud_tip.group(3))

    for it in items:
        t = it["text"]
        if not t:
            continue
        if re.search(r"\bkills\b|damage\s*(?:per\s*second|falloff)|full\s*damage|drops?\s*to|spread\s*for\s*each|spreadforeach", t, re.I):
            break
        # Insert spaces in joined PascalCase titles like "PermafrostPrisoner" -> "Permafrost Prisoner"
        spaced_name = re.sub(r"([a-z])([A-Z])", r"\1 \2", t).strip()
        data["name"] = spaced_name
        break

    def find_value_right_of(
        label_pattern: str, source_items: list[dict], is_ammo: bool = False
    ) -> tuple[float | None, float | None]:
        for it in source_items:
            if re.search(label_pattern, it["text"], re.I):
                candidates = [
                    other for other in source_items
                    if other is not it and abs(other["cy"] - it["cy"]) < 20 and other["cx"] > it["cx"]
                ]
                if candidates:
                    candidates.sort(key=lambda o: o["cx"])
                    cand = candidates[0]
                    txt = cand["text"].strip().replace(",", ".")
                    # 1. Arrow falloff format: "538 -> 323" or "43→25.8"
                    m_arrow = re.match(
                        r"^(\d+(?:\.\d+)?)\s*(?:->|→|=>|~|-)\s*(\d+(?:\.\d+)?)$",
                        txt,
                    )
                    if m_arrow and not is_ammo:
                        return float(m_arrow.group(1)), float(m_arrow.group(2))

                    # 2. Pure number or ammo "40 | 240" or "INF"
                    if is_ammo:
                        if re.match(r"^(?:INF(?:INITE)?|1NF|lNF|\|NF|INP|INE|∞)\b", txt, re.I):
                            return -1.0, None
                        m_am = re.match(r"^(\d+(?:\.\d+)?)\s*(?:[|/\\]|$)", txt)
                        if m_am:
                            return float(m_am.group(1)), None
                    elif re.fullmatch(r"\d+(?:\.\d+)?", txt):
                        return float(txt), None

                    # 3. ML Glyph fallback on tight bounding box
                    bx1 = max(0, int(cand["min_x"]) - 3)
                    bx2 = min(w, int(cand["max_x"]) + 3)
                    by1 = max(0, int(cand["min_y"]) - 3)
                    by2 = min(h, int(cand["max_y"]) + 3)
                    ml_val = read_tight_box_with_ml(img[by1:by2, bx1:bx2], white_only=False, stop_at_pipe=is_ammo)
                    if ml_val is not None:
                        return ml_val, None
        return None, None

    def extract_stat(label_pattern: str, is_ammo: bool = False) -> tuple[float | None, float | None]:
        val, after = find_value_right_of(label_pattern, items, is_ammo=is_ammo)
        if val is None:
            val, after = find_value_right_of(label_pattern, items_up, is_ammo=is_ammo)
        return val, after

    data["dps"], data["falloffDps"] = extract_stat(r"damage\s*per\s*second")
    data["body"], data["falloffBody"] = extract_stat(r"^damage(?:\s*\(?i\)?)?$|^body$")
    data["hs"], data["falloffHs"] = extract_stat(r"head\s*damage")
    data["rps"], _ = extract_stat(r"fire\s*rate|\brps\b")
    data["ammo"], _ = extract_stat(r"^ammo$", is_ammo=True)
    if data["ammo"] == -1.0:
        data["ammo"] = "INF"
        data["infiniteAmmo"] = True

    if data["minDamagePct"] is None:
        ratios = []
        for b_val, f_val in [
            (data["body"], data["falloffBody"]),
            (data["hs"], data["falloffHs"]),
            (data["dps"], data["falloffDps"]),
        ]:
            if b_val and b_val > 0 and f_val is not None:
                ratios.append((f_val / b_val) * 100.0)
        if ratios:
            data["minDamagePct"] = round(ratios[0], 1)

    if data["ammo"] is None:
        for it in items + items_up:
            m_ammo = re.search(r"^(\d+)\s*[|/\\]\s*\d+$", it["text"])
            if m_ammo:
                data["ammo"] = float(m_ammo.group(1))
                break

    other_val = None
    for it in items + items_up:
        if re.search(r"^other\b|fire\s*mode", it["text"], re.I):
            cands = [
                o for o in (items + items_up)
                if o is not it and abs(o["cy"] - it["cy"]) < 22 and o["cx"] > it["cx"]
            ]
            for c in cands:
                m_fm = re.search(r"\b(Auto|Semi|Burst)\b", c["text"], re.I)
                if m_fm:
                    other_val = m_fm.group(1).capitalize()
                    break
            if other_val:
                break
    if other_val in ("Auto", "Semi", "Burst"):
        data["fireMode"] = other_val

    spread_label = next(
        (it for it in items if re.search(r"spread\s*for\s*each\s*shot|spreadforeachshot", it["text"], re.I)),
        None,
    )
    if spread_label:
        data["spread"] = extract_spread_from_crop(ocr, img, spread_label)

    return data


def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"error": "Path gambar tidak diberikan."}))
        sys.exit(1)

    img_path = Path(sys.argv[1])
    if not img_path.exists():
        print(json.dumps({"error": f"File tidak ditemukan: {img_path}"}))
        sys.exit(1)

    img = cv2.imread(str(img_path))
    if img is None:
        print(json.dumps({"error": "Gagal membaca file gambar."}))
        sys.exit(1)

    ocr = RapidOCR(use_angle_cls=False)
    parsed = parse_ocr_results(ocr, img)
    print(json.dumps(parsed, ensure_ascii=False))


if __name__ == "__main__":
    main()
