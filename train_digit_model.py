"""
Training model pengenalan karakter angka & titik desimal khusus font Roblox Hypershot
(mencakup angka stat hijau mint dan angka putih di atas tiap bar spread).
Model disimpan ke hypershot_digit_model.joblib.
"""

from pathlib import Path
import re
import cv2
import joblib
import numpy as np
from rapidocr_onnxruntime import RapidOCR
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import RandomForestClassifier, VotingClassifier
from sklearn.metrics import accuracy_score
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.neural_network import MLPClassifier
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import SVC

DATASET_DIR = Path(
    "C:/Users/Lenovo/.gemini/antigravity/brain/85facdc7-2477-4257-86c6-5363f116fd87/.user_uploaded"
)

GROUND_TRUTH_STATS = {
    "media_1797574416041_02d46c35.png": {"dps": "549", "body": "50", "hs": "85", "rps": "11.0", "ammo": "36"},
    "media_1797574427516_cf8673f2.jpg": {"dps": "600", "body": "60", "hs": "120", "rps": "10.0", "ammo": "50"},
    "media_1797574450397_438e1fc3.jpg": {"dps": "571", "body": "60", "hs": "90", "rps": "9.5", "ammo": "40"},
    "media_1797574458863_cca511ed.jpg": {"dps": "750", "body": "75", "hs": "105", "rps": "10.0", "ammo": "40"},
    "media_1797574479590_be77130b.jpg": {"dps": "568", "body": "50", "hs": "75", "rps": "11.4", "ammo": "30"},
    "media_1797575809882_f08f1029.jpg": {"dps": "600", "body": "60", "hs": "60", "rps": "10.0", "ammo": "60"},
    "media_1797575846190_5df32342.jpg": {"dps": "857", "body": "60", "hs": "70", "rps": "14.3", "ammo": "40"},
    "media_1797575867373_9c6b8a2f.jpg": {"dps": "357", "body": "250", "hs": "300", "rps": "1.4", "ammo": "10"},
    "media_1797575888845_e0c073dc.png": {"dps": "667", "body": "50", "hs": "65", "rps": "13.3", "ammo": "80"},
    "media_1797581806181_397a1ede.png": {"dps": "495", "body": "47", "hs": "80", "rps": "10.5", "ammo": "30"},
    "media_1797582402242_5c5487d0.png": {"dps": "800", "body": "40", "hs": "50", "rps": "20.0", "ammo": "40"},
    "media_1797588200039_9c3fcebf.jpg": {"dps": "857", "body": "60", "hs": "70", "rps": "14.3", "ammo": "40"},
    "media_1797591861222_bcba7257.png": {"dps": "467", "body": "70", "hs": "90", "rps": "6.7", "ammo": "20"},
}

GROUND_TRUTH_SPREADS = {
    "media_1797574416041_02d46c35.png": ["0", "0.16", "0.32", "0.48", "0.64", "0.8", "0.8", "0.8", "0.8", "0.8"],
    "media_1797574427516_cf8673f2.jpg": ["0", "0.5", "1", "1.5", "2", "2", "2", "2", "2", "2"],
    "media_1797574450397_438e1fc3.jpg": ["0", "0.15", "0.3", "0.45", "0.6", "0.6", "0.6", "0.6", "0.6", "0.6"],
    "media_1797574458863_cca511ed.jpg": ["1", "1.3", "1.6", "1.9", "2.2", "2.2", "2.2", "2.2", "2.2", "2.2"],
    "media_1797574479590_be77130b.jpg": ["0", "0.2", "0.4", "0.6", "0.8", "1", "1", "1", "1", "1"],
    "media_1797575809882_f08f1029.jpg": ["8", "8", "8", "8", "8", "8", "8", "8", "8", "8"],
    "media_1797575846190_5df32342.jpg": ["0", "0.4", "0.8", "1.2", "1.6", "2", "2.4", "2.4", "2.4", "2.4"],
    "media_1797575867373_9c6b8a2f.jpg": ["0", "0", "0", "0", "0", "0", "0", "0", "0", "0"],
    "media_1797581806181_397a1ede.png": ["0", "0.25", "0.5", "0.75", "1", "1.25", "1.25", "1.25", "1.25", "1.25"],
    "media_1797582402242_5c5487d0.png": ["0", "0.5", "1", "1.5", "2", "2.5", "3", "3.5", "4", "4"],
    "media_1797588628580_2c29fef3.png": ["0", "0.4", "0.8", "1.2", "1.6", "2", "2.4", "2.8", "3.2", "3.2"],
    "media_1797591852500_fc73f354.png": ["0", "0.08", "0.16", "0.24", "0.24", "0.24", "0.24", "0.24", "0.24", "0.24"],
    "media_1797591861222_bcba7257.png": ["0", "0.08", "0.16", "0.24", "0.24", "0.24", "0.24", "0.24", "0.24", "0.24"],
}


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


def segment_characters_from_patch(patch_bgr: np.ndarray, white_only: bool = False) -> list[tuple[int, np.ndarray]]:
    up = cv2.resize(patch_bgr, None, fx=3.5, fy=3.5, interpolation=cv2.INTER_LANCZOS4)
    if white_only:
        hsv = cv2.cvtColor(up, cv2.COLOR_BGR2HSV)
        # Hanya piksel putih terang (angka spread), mengabaikan border abu-abu (V < 145) dan bar kuning (S > 75)
        mask = cv2.inRange(hsv, np.array([0, 0, 150]), np.array([180, 75, 255]))
    else:
        gray = cv2.cvtColor(up, cv2.COLOR_BGR2GRAY)
        _, mask = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    num_labels, labels, stats, centroids = cv2.connectedComponentsWithStats(mask, connectivity=8)
    chars: list[tuple[int, np.ndarray]] = []
    patch_h, patch_w = up.shape[:2]
    for lbl in range(1, num_labels):
        x, y, w, h, area = stats[lbl]
        # Abaikan garis border horizontal panjang atau noise mikro
        if area < 9 or w > patch_w * 0.88:
            continue
        if h < 4:
            continue
        comp_mask = ((labels[y:y + h, x:x + w] == lbl).astype(np.uint8)) * 255
        chars.append((int(centroids[lbl][0]), comp_mask))

    chars.sort(key=lambda c: c[0])
    return chars


def locate_10_bar_number_patches(img: np.ndarray, spread_min_y: int) -> list[np.ndarray]:
    """Mencari posisi puncak bar kuning di 10 kolom, lalu mengambil patch angka putih tepat di atas tiap bar."""
    h, w = img.shape[:2]
    y2 = max(0, int(spread_min_y) - 2)
    y1 = max(0, y2 - max(int(h * 0.42), 125))
    crop = img[y1:y2, :]
    if crop.size == 0:
        return []

    hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
    yellow_mask = cv2.inRange(hsv, np.array([10, 80, 80]), np.array([40, 255, 255]))
    ys_y, xs_y = np.where(yellow_mask > 0)
    if len(xs_y) < 15:
        return []

    x_left = int(xs_y.min())
    x_right = int(xs_y.max())
    col_w = (x_right - x_left) / 10.0

    patches = []
    for i in range(10):
        cx1 = int(x_left + i * col_w)
        cx2 = int(x_left + (i + 1) * col_w)
        inner1 = max(0, int(cx1 + col_w * 0.15))
        inner2 = min(crop.shape[1], max(inner1 + 1, int(cx2 - col_w * 0.15)))
        ys_col, _ = np.where(yellow_mask[:, inner1:inner2] > 0)
        bar_top = int(ys_col.min()) if len(ys_col) > 0 else int(ys_y.max())

        py2 = max(1, bar_top - 1)
        py1 = max(0, bar_top - 26)
        px1 = max(0, int(cx1 - col_w * 0.08))
        px2 = min(crop.shape[1], int(cx2 + col_w * 0.08))
        patches.append(crop[py1:py2, px1:px2])
    return patches


def augment_glyph(glyph: np.ndarray) -> list[np.ndarray]:
    variants = [glyph]
    k2 = np.ones((2, 2), np.uint8)
    variants.append(cv2.dilate(glyph, k2, iterations=1))
    variants.append(cv2.erode(glyph, k2, iterations=1))
    variants.append(cv2.GaussianBlur(glyph, (3, 3), 0))
    return variants


def build_training_dataset(ocr: RapidOCR) -> tuple[np.ndarray, np.ndarray]:
    X_list: list[np.ndarray] = []
    y_list: list[str] = []

    label_patterns = {
        "dps": r"damage\s*per\s*second",
        "body": r"^damage$",
        "hs": r"head\s*damage",
        "rps": r"fire\s*rate|\brps\b",
        "ammo": r"^ammo$",
    }

    all_files = sorted(set(list(GROUND_TRUTH_STATS.keys()) + list(GROUND_TRUTH_SPREADS.keys())))
    for fname in all_files:
        path = DATASET_DIR / fname
        if not path.exists():
            continue
        img = cv2.imread(str(path))
        if img is None:
            continue

        res, _ = ocr(img)
        items = []
        for box, text, _ in (res or []):
            xs = [p[0] for p in box]
            ys = [p[1] for p in box]
            items.append({
                "text": text.strip(),
                "x1": int(min(xs)),
                "x2": int(max(xs)),
                "y1": int(min(ys)),
                "y2": int(max(ys)),
            })

        h_img, w_img = img.shape[:2]

        # 1. Glyph stat hijau mint
        if fname in GROUND_TRUTH_STATS:
            for stat_key, gt_str in GROUND_TRUTH_STATS[fname].items():
                pat = label_patterns[stat_key]
                lbl_item = next((it for it in items if re.search(pat, it["text"], re.I)), None)
                if not lbl_item:
                    continue
                y1 = max(0, lbl_item["y1"] - 5)
                y2 = min(h_img, lbl_item["y2"] + 5)
                x1 = max(int(w_img * 0.62), lbl_item["x2"] + 10)
                x2 = min(w_img, int(w_img * 0.96))
                row_patch = img[y1:y2, x1:x2]
                if row_patch.size == 0:
                    continue
                chars = segment_characters_from_patch(row_patch, white_only=False)
                if stat_key == "ammo":
                    chars = chars[:len(gt_str)]
                if len(chars) == len(gt_str):
                    for (_, glyph), ch_label in zip(chars, gt_str):
                        for aug in augment_glyph(glyph):
                            X_list.append(glyph_to_feature(aug))
                            y_list.append(ch_label)

        # 2. Glyph angka spread putih di atas tiap bar
        if fname in GROUND_TRUTH_SPREADS:
            sp_lbl = next(
                (it for it in items if re.search(r"spread\s*for\s*each|spreadforeach", it["text"], re.I)),
                None,
            )
            if sp_lbl:
                patches = locate_10_bar_number_patches(img, sp_lbl["y1"])
                gt_bars = GROUND_TRUTH_SPREADS[fname]
                if len(patches) == 10:
                    for patch, gt_bar_str in zip(patches, gt_bars):
                        if patch.size == 0:
                            continue
                        chars = segment_characters_from_patch(patch, white_only=True)
                        if len(chars) == len(gt_bar_str):
                            for (_, glyph), ch_label in zip(chars, gt_bar_str):
                                for aug in augment_glyph(glyph):
                                    X_list.append(glyph_to_feature(aug))
                                    y_list.append(ch_label)

    return np.array(X_list, dtype=np.float32), np.array(y_list)


def main() -> None:
    ocr = RapidOCR(use_angle_cls=False)
    X, y = build_training_dataset(ocr)
    print(f"Total sampel glyph asli Hypershot: {len(X)} | Kelas: {sorted(set(y))}")

    svm_pipe = Pipeline([
        ("scaler", StandardScaler()),
        ("svm", CalibratedClassifierCV(SVC(kernel="rbf", C=8.0, gamma="scale", random_state=42))),
    ])
    mlp_pipe = Pipeline([
        ("scaler", StandardScaler()),
        ("mlp", MLPClassifier(hidden_layer_sizes=(160, 80), max_iter=500, random_state=42)),
    ])
    rf_clf = RandomForestClassifier(n_estimators=200, random_state=42)

    ensemble = VotingClassifier(
        estimators=[("svm", svm_pipe), ("mlp", mlp_pipe), ("rf", rf_clf)],
        voting="soft",
    )

    cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
    scores = cross_val_score(ensemble, X, y, cv=cv, scoring="accuracy")
    print(f"5-Fold CV Accuracy: {scores.mean() * 100:.2f}% (+/- {scores.std() * 100:.2f}%)")

    ensemble.fit(X, y)
    print(f"Train Accuracy: {accuracy_score(y, ensemble.predict(X)) * 100:.2f}%")
    out_path = Path("hypershot_digit_model.joblib")
    joblib.dump(ensemble, out_path)
    print(f"Saved: {out_path.resolve()}")


if __name__ == "__main__":
    main()
