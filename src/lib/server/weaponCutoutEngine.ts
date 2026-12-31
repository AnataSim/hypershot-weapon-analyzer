import sharp from "sharp";
import cutoutModelRaw from "@/lib/server/weaponCutoutModel.json";

interface CutoutModelData {
  version: number;
  featureCount: number;
  classes: string[];
  mean: number[];
  scale: number[];
  coefs: number[][][];
  intercepts: number[][];
  srKernel5x5: number[][];
}

const CUTOUT_MODEL = cutoutModelRaw as CutoutModelData;

const WORK_GRID = 192;
const OUTPUT_SIZE = 384;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function medianOf(vals: number[]): number {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

function vecNorm3(a: [number, number, number], b: [number, number, number]): number {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

/**
 * Estimates whether the input is an in-game rarity tile (rounded glowing frame + 1D vertical gradient + HUD)
 * or a solid black-box render (like hsvalues.com), returning row background BG(y) and outer frame mask.
 */
function estimateTileFrameAndRowBg(
  rgb: Uint8Array,
  w: number,
  h: number
): { bgRows: Float32Array; frameMask: Uint8Array; hasTileFrame: boolean } {
  const xL1 = Math.max(1, Math.trunc(w * 0.095));
  const xL2 = Math.max(xL1 + 1, Math.trunc(w * 0.165));
  const xR1 = Math.min(w - 2, Math.trunc(w * 0.835));
  const xR2 = Math.min(w - 1, Math.max(xR1 + 1, Math.trunc(w * 0.905)));

  const rowStripMedian = (y: number, x1: number, x2: number): [number, number, number] => {
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    for (let x = x1; x < x2; x++) {
      const idx = (y * w + x) * 3;
      rs.push(rgb[idx]);
      gs.push(rgb[idx + 1]);
      bs.push(rgb[idx + 2]);
    }
    return [medianOf(rs), medianOf(gs), medianOf(bs)];
  };

  const midY1 = Math.trunc(h * 0.28);
  const midY2 = Math.max(midY1 + 2, Math.trunc(h * 0.68));
  const leftMids: [number, number, number][] = [];
  const rightMids: [number, number, number][] = [];
  for (let y = midY1; y < midY2; y++) {
    leftMids.push(rowStripMedian(y, xL1, xL2));
    rightMids.push(rowStripMedian(y, xR1, xR2));
  }

  const innerMed: [number, number, number] = [
    0.5 * (medianOf(leftMids.map((c) => c[0])) + medianOf(rightMids.map((c) => c[0]))),
    0.5 * (medianOf(leftMids.map((c) => c[1])) + medianOf(rightMids.map((c) => c[1]))),
    0.5 * (medianOf(leftMids.map((c) => c[2])) + medianOf(rightMids.map((c) => c[2])))
  ];

  const edgeW = Math.max(2, Math.trunc(Math.min(w, h) * 0.045));
  const sampleRectMedian = (x1: number, y1: number, x2: number, y2: number): [number, number, number] => {
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    for (let y = y1; y < y2; y++) {
      for (let x = x1; x < x2; x++) {
        const idx = (y * w + x) * 3;
        rs.push(rgb[idx]);
        gs.push(rgb[idx + 1]);
        bs.push(rgb[idx + 2]);
      }
    }
    return [medianOf(rs), medianOf(gs), medianOf(bs)];
  };

  const topEdge = sampleRectMedian(Math.trunc(w * 0.25), 0, Math.trunc(w * 0.75), edgeW);
  const leftEdge = sampleRectMedian(0, Math.trunc(h * 0.25), edgeW, Math.trunc(h * 0.75));
  const rightEdge = sampleRectMedian(w - edgeW, Math.trunc(h * 0.25), w, Math.trunc(h * 0.75));
  const edgeDiff = Math.max(
    vecNorm3(topEdge, innerMed),
    vecNorm3(leftEdge, innerMed),
    vecNorm3(rightEdge, innerMed)
  );

  const isBlackBox = Math.max(innerMed[0], innerMed[1], innerMed[2]) < 14.0 && edgeDiff < 28.0;
  const bgRows = new Float32Array(h * 3);
  const frameMask = new Uint8Array(w * h);

  if (isBlackBox) {
    const allMid = [...leftMids, ...rightMids];
    const baseR = Math.min(6.0, medianOf(allMid.map((c) => c[0])));
    const baseG = Math.min(6.0, medianOf(allMid.map((c) => c[1])));
    const baseB = Math.min(6.0, medianOf(allMid.map((c) => c[2])));
    for (let y = 0; y < h; y++) {
      bgRows[y * 3] = baseR;
      bgRows[y * 3 + 1] = baseG;
      bgRows[y * 3 + 2] = baseB;
    }

    // Detect & mask any outer 5% crop border strip (e.g. thin brown edge bar on hsvalues crops)
    const maxBorderX = Math.max(1, Math.trunc(w * 0.05));
    const checkCols: number[] = [];
    for (let x = 0; x < maxBorderX; x++) checkCols.push(x);
    for (let x = Math.min(w - 1, Math.trunc(w * 0.95)); x < w; x++) checkCols.push(x);
    for (const x of checkCols) {
      let nonBlack = 0;
      for (let y = 0; y < h; y++) {
        const idx = (y * w + x) * 3;
        const d = vecNorm3([rgb[idx], rgb[idx + 1], rgb[idx + 2]], [baseR, baseG, baseB]);
        if (d > 12.0) nonBlack++;
      }
      if (nonBlack / h > 0.52) {
        for (let y = 0; y < h; y++) frameMask[y * w + x] = 1;
      }
    }

    const maxBorderY = Math.max(1, Math.trunc(h * 0.05));
    const checkRows: number[] = [];
    for (let y = 0; y < maxBorderY; y++) checkRows.push(y);
    for (let y = Math.min(h - 1, Math.trunc(h * 0.95)); y < h; y++) checkRows.push(y);
    for (const y of checkRows) {
      let nonBlack = 0;
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 3;
        const d = vecNorm3([rgb[idx], rgb[idx + 1], rgb[idx + 2]], [baseR, baseG, baseB]);
        if (d > 12.0) nonBlack++;
      }
      if (nonBlack / w > 0.52) {
        for (let x = 0; x < w; x++) frameMask[y * w + x] = 1;
      }
    }

    return { bgRows, frameMask, hasTileFrame: false };
  }

  // In-game rarity tile: estimate 1D vertical background gradient BG(y)
  // Top half samples right strip (weapon barrel is top-left); bottom half samples left strip (weapon stock is bottom-right)
  const yStart = Math.max(1, Math.trunc(h * 0.12));
  const yEnd = Math.min(h - 1, Math.trunc(h * 0.86));
  const rawRowCols: Array<[number, number, number]> = new Array(h);

  for (let y = yStart; y < yEnd; y++) {
    const cl = rowStripMedian(y, xL1, xL2);
    const cr = rowStripMedian(y, xR1, xR2);
    const diffLR = vecNorm3(cl, cr);
    const normL = Math.sqrt(cl[0] * cl[0] + cl[1] * cl[1] + cl[2] * cl[2]);
    const normR = Math.sqrt(cr[0] * cr[0] + cr[1] * cr[1] + cr[2] * cr[2]);

    if (diffLR < 14.0) {
      rawRowCols[y] = [0.5 * (cl[0] + cr[0]), 0.5 * (cl[1] + cr[1]), 0.5 * (cl[2] + cr[2])];
    } else if (y < h * 0.48) {
      rawRowCols[y] = normR <= normL + 25.0 ? cr : cl;
    } else {
      rawRowCols[y] = normL <= normR + 25.0 ? cl : cr;
    }
  }

  // Extrapolate top (0..yStart) and bottom (yEnd..h) linearly from clean interior gradient slope
  const slopeSpan = Math.max(4, Math.trunc((yEnd - yStart) * 0.25));
  for (let c = 0; c < 3; c++) {
    const topSlope = (rawRowCols[yStart + slopeSpan][c] - rawRowCols[yStart][c]) / slopeSpan;
    const botSlope = (rawRowCols[yEnd - 1][c] - rawRowCols[yEnd - 1 - slopeSpan][c]) / slopeSpan;
    for (let y = 0; y < yStart; y++) {
      if (!rawRowCols[y]) rawRowCols[y] = [0, 0, 0];
      rawRowCols[y][c] = clamp(rawRowCols[yStart][c] - topSlope * (yStart - y), 0, 255);
    }
    for (let y = yEnd; y < h; y++) {
      if (!rawRowCols[y]) rawRowCols[y] = [0, 0, 0];
      rawRowCols[y][c] = clamp(rawRowCols[yEnd - 1][c] + botSlope * (y - (yEnd - 1)), 0, 255);
    }
  }

  // 1D median + box smoothing across y
  const radSmooth = Math.max(3, Math.trunc(h / 14));
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radSmooth);
    const y1 = Math.min(h - 1, y + radSmooth);
    for (let c = 0; c < 3; c++) {
      const win: number[] = [];
      for (let yy = y0; yy <= y1; yy++) win.push(rawRowCols[yy][c]);
      bgRows[y * 3 + c] = medianOf(win);
    }
  }

  // Mask rounded rarity outer border (~10.6% inset, ~17.5% corner radius)
  const padX = w * 0.106;
  const padY = h * 0.106;
  const rad = Math.min(w, h) * 0.175;
  const cx = (w - 1) * 0.5;
  const cy = (h - 1) * 0.5;
  const hx = Math.max(1.0, (w - 2.0 * padX) * 0.5 - rad);
  const hy = Math.max(1.0, (h - 2.0 * padY) * 0.5 - rad);

  for (let y = 0; y < h; y++) {
    const qy = Math.max(Math.abs(y - cy) - hy, 0.0);
    for (let x = 0; x < w; x++) {
      const qx = Math.max(Math.abs(x - cx) - hx, 0.0);
      const sdf = Math.sqrt(qx * qx + qy * qy) - rad;
      if (sdf >= 0.0) {
        frameMask[y * w + x] = 1;
      }
    }
  }

  return { bgRows, frameMask, hasTileFrame: true };
}

function boxMean2D(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let s = 0;
      for (let xx = x0; xx <= x1; xx++) s += src[rowOff + xx];
      tmp[rowOff + x] = s / (x1 - x0 + 1);
    }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(h - 1, y + radius);
      let s = 0;
      for (let yy = y0; yy <= y1; yy++) s += tmp[yy * w + x];
      out[y * w + x] = s / (y1 - y0 + 1);
    }
  }
  return out;
}

function boxMinMax2D(
  src: Float32Array,
  w: number,
  h: number,
  radius: number
): { min: Float32Array; max: Float32Array } {
  const minH = new Float32Array(w * h);
  const maxH = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const off = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let mn = Infinity;
      let mx = -Infinity;
      for (let xx = x0; xx <= x1; xx++) {
        const v = src[off + xx];
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      minH[off + x] = mn;
      maxH[off + x] = mx;
    }
  }
  const minOut = new Float32Array(w * h);
  const maxOut = new Float32Array(w * h);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(h - 1, y + radius);
      let mn = Infinity;
      let mx = -Infinity;
      for (let yy = y0; yy <= y1; yy++) {
        const vMin = minH[yy * w + x];
        const vMax = maxH[yy * w + x];
        if (vMin < mn) mn = vMin;
        if (vMax > mx) mx = vMax;
      }
      minOut[y * w + x] = mn;
      maxOut[y * w + x] = mx;
    }
  }
  return { min: minOut, max: maxOut };
}

/**
 * Evaluates the trained 3-class Segmentation Neural Network (0=BG, 1=HUD/Numbers, 2=Weapon)
 * across the image grid, returning softmax probabilities per pixel.
 */
function evaluateCutoutNeuralNet(
  rgb: Uint8Array,
  w: number,
  h: number,
  bgRows: Float32Array,
  hasTileFrame: boolean
): { pBg: Float32Array; pHud: Float32Array; pWeapon: Float32Array; distL2: Float32Array; lum: Float32Array; edgeMag: Float32Array } {
  const n = w * h;
  const distL2 = new Float32Array(n);
  const maxAbs = new Float32Array(n);
  const lum = new Float32Array(n);
  const lumDiff = new Float32Array(n);
  const sat = new Float32Array(n);
  const diffR = new Float32Array(n);
  const diffG = new Float32Array(n);
  const diffB = new Float32Array(n);

  for (let y = 0; y < h; y++) {
    const br = bgRows[y * 3];
    const bg = bgRows[y * 3 + 1];
    const bb = bgRows[y * 3 + 2];
    const bgL = (0.299 * br + 0.587 * bg + 0.114 * bb) / 255.0;

    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const r = rgb[i * 3];
      const g = rgb[i * 3 + 1];
      const b = rgb[i * 3 + 2];

      const dr = (r - br) / 255.0;
      const dg = (g - bg) / 255.0;
      const db = (b - bb) / 255.0;
      diffR[i] = dr;
      diffG[i] = dg;
      diffB[i] = db;

      distL2[i] = Math.sqrt(dr * dr + dg * dg + db * db);
      maxAbs[i] = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db));

      const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
      lum[i] = l;
      lumDiff[i] = l - bgL;

      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      sat[i] = mx > 1.0 ? (mx - mn) / mx : 0.0;
    }
  }

  const distMean3 = boxMean2D(distL2, w, h, 1);
  const distMean7 = boxMean2D(distL2, w, h, 3);
  const satMean3 = boxMean2D(sat, w, h, 1);

  const lumSq = new Float32Array(n);
  for (let i = 0; i < n; i++) lumSq[i] = lum[i] * lum[i];
  const lumMean5 = boxMean2D(lum, w, h, 2);
  const lumSqMean5 = boxMean2D(lumSq, w, h, 2);
  const { min: lumMin5, max: lumMax5 } = boxMinMax2D(lum, w, h, 2);

  // Sobel 3x3 outline edge magnitude on normalized BG-subtracted channels (matches OpenCV Sobel * 0.25)
  const edgeMag = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      let sumSq = 0;
      for (const ch of [diffR, diffG, diffB]) {
        const tl = ch[(y - 1) * w + (x - 1)];
        const tc = ch[(y - 1) * w + x];
        const tr = ch[(y - 1) * w + (x + 1)];
        const ml = ch[y * w + (x - 1)];
        const mr = ch[y * w + (x + 1)];
        const bl = ch[(y + 1) * w + (x - 1)];
        const bc = ch[(y + 1) * w + x];
        const br = ch[(y + 1) * w + (x + 1)];
        const gx = ((tr + 2 * mr + br) - (tl + 2 * ml + bl)) * 0.25;
        const gy = ((bl + 2 * bc + br) - (tl + 2 * tc + tr)) * 0.25;
        sumSq += gx * gx + gy * gy;
      }
      edgeMag[i] = Math.sqrt(sumSq);
    }
  }
  const { max: edgeMax5 } = boxMinMax2D(edgeMag, w, h, 2);
  const { max: distMax5 } = boxMinMax2D(distL2, w, h, 2);
  const lumSorted = Array.from(lum).sort((a, b) => a - b);
  const darkTileFlag = (lumSorted[lumSorted.length >> 1] ?? 0.4) < 0.30 ? 1.0 : 0.0;

  const { mean, scale, coefs, intercepts } = CUTOUT_MODEL;
  const [w0, w1, w2] = coefs;
  const [b0, b1, b2] = intercepts;
  const h0Len = b0.length;
  const h1Len = b1.length;

  const pBg = new Float32Array(n);
  const pHud = new Float32Array(n);
  const pWeapon = new Float32Array(n);

  const featCount = CUTOUT_MODEL.featureCount || 28;
  const feat = new Float64Array(featCount);
  const h0 = new Float64Array(h0Len);
  const h1 = new Float64Array(h1Len);
  const tileFlag = hasTileFrame ? 1.0 : 0.0;

  for (let y = 0; y < h; y++) {
    const ny = y / Math.max(h - 1, 1);
    for (let x = 0; x < w; x++) {
      const nx = x / Math.max(w - 1, 1);
      const i = y * w + x;

      const diagDist = Math.abs(nx - ny);
      const antiDiag = (nx + ny) * 0.5;
      const borderDist = Math.min(Math.min(nx, 1.0 - nx), Math.min(ny, 1.0 - ny));
      const inTopHud = ny >= 0.06 && ny <= 0.32 && nx >= 0.22 && nx <= 0.86 ? 1.0 : 0.0;
      const inBotHud = ny >= 0.70 && ny <= 0.93 && nx >= 0.12 && nx <= 0.88 ? 1.0 : 0.0;
      const lumStd5 = Math.sqrt(Math.max(0.0, lumSqMean5[i] - lumMean5[i] * lumMean5[i]));
      const strokeHalo = lumMin5[i] < 0.11 && lumMax5[i] > 0.62 ? 1.0 : 0.0;
      const whiteGlyph = clamp((lum[i] - 0.55) * 2.2, 0.0, 1.0) * (1.0 - sat[i]);

      feat[0] = nx;
      feat[1] = ny;
      feat[2] = diagDist;
      feat[3] = antiDiag;
      feat[4] = borderDist;
      feat[5] = tileFlag;
      feat[6] = inTopHud;
      feat[7] = inBotHud;
      feat[8] = rgb[i * 3] / 255.0;
      feat[9] = rgb[i * 3 + 1] / 255.0;
      feat[10] = rgb[i * 3 + 2] / 255.0;
      feat[11] = sat[i];
      feat[12] = satMean3[i];
      feat[13] = diffR[i];
      feat[14] = diffG[i];
      feat[15] = diffB[i];
      feat[16] = lumDiff[i];
      feat[17] = distL2[i];
      feat[18] = maxAbs[i];
      feat[19] = distMean3[i];
      feat[20] = distMean7[i];
      feat[21] = lumStd5;
      feat[22] = strokeHalo;
      feat[23] = whiteGlyph;
      if (featCount >= 28) {
        feat[24] = edgeMag[i];
        feat[25] = edgeMax5[i];
        feat[26] = distMax5[i];
        feat[27] = darkTileFlag;
      }

      for (let k = 0; k < featCount; k++) {
        feat[k] = (feat[k] - mean[k]) / (scale[k] || 1.0);
      }

      for (let j = 0; j < h0Len; j++) {
        let s = b0[j];
        for (let k = 0; k < featCount; k++) s += feat[k] * w0[k][j];
        h0[j] = s > 0 ? s : 0;
      }

      for (let j = 0; j < h1Len; j++) {
        let s = b1[j];
        for (let k = 0; k < h0Len; k++) s += h0[k] * w1[k][j];
        h1[j] = s > 0 ? s : 0;
      }

      let z0 = b2[0];
      let z1 = b2[1];
      let z2 = b2[2];
      for (let k = 0; k < h1Len; k++) {
        const v = h1[k];
        z0 += v * w2[k][0];
        z1 += v * w2[k][1];
        z2 += v * w2[k][2];
      }
      const m = Math.max(z0, z1, z2);
      const e0 = Math.exp(z0 - m);
      const e1 = Math.exp(z1 - m);
      const e2 = Math.exp(z2 - m);
      const sum = e0 + e1 + e2;
      pBg[i] = e0 / sum;
      pHud[i] = e1 / sum;
      pWeapon[i] = e2 / sum;
    }
  }

  return { pBg, pHud, pWeapon, distL2, lum, edgeMag };
}

function dilateBinary(mask: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      let hit = 0;
      for (let yy = y0; yy <= y1 && !hit; yy++) {
        for (let xx = x0; xx <= x1; xx++) {
          if (mask[yy * w + xx]) {
            hit = 1;
            break;
          }
        }
      }
      out[y * w + x] = hit;
    }
  }
  return out;
}

function filterConnectedWeaponComponents(
  fgMask: Uint8Array,
  w: number,
  h: number,
  hasTileFrame: boolean
): Uint8Array {
  const visited = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  interface CompInfo {
    pixels: number[];
    meanNx: number;
    meanNy: number;
    minNx: number;
    maxNx: number;
    minNy: number;
    maxNy: number;
    diagScore: number;
  }
  const comps: CompInfo[] = [];

  for (let i = 0; i < w * h; i++) {
    if (!fgMask[i] || visited[i]) continue;
    visited[i] = 1;
    let sp = 0;
    stack[sp++] = i;
    const pixels: number[] = [];
    let sx = 0;
    let sy = 0;
    let minX = w;
    let maxX = 0;
    let minY = h;
    let maxY = 0;

    while (sp > 0) {
      const cur = stack[--sp];
      pixels.push(cur);
      const cy = Math.trunc(cur / w);
      const cx = cur % w;
      sx += cx;
      sy += cy;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const ni = ny * w + nx;
          if (fgMask[ni] && !visited[ni]) {
            visited[ni] = 1;
            stack[sp++] = ni;
          }
        }
      }
    }

    if (pixels.length < Math.max(8, Math.trunc(w * h * 0.0008))) continue;
    const meanNx = sx / pixels.length / Math.max(w - 1, 1);
    const meanNy = sy / pixels.length / Math.max(h - 1, 1);
    const minNx = minX / Math.max(w - 1, 1);
    const maxNx = maxX / Math.max(w - 1, 1);
    const minNy = minY / Math.max(h - 1, 1);
    const maxNy = maxY / Math.max(h - 1, 1);

    // Reject isolated HUD islands in top trait strip or bottom serial/price strip on in-game tiles
    if (hasTileFrame) {
      const isTopTraitIsland = maxNy < 0.34 && meanNx - meanNy > 0.09 && pixels.length < w * h * 0.09;
      const isBottomTextIsland = minNy > 0.69 && pixels.length < w * h * 0.14;
      if (isTopTraitIsland || isBottomTextIsland) continue;
    }

    const diagScore = pixels.length * (1.2 - Math.abs(meanNx - meanNy));
    comps.push({ pixels, meanNx, meanNy, minNx, maxNx, minNy, maxNy, diagScore });
  }

  const out = new Uint8Array(w * h);
  if (comps.length === 0) return out;

  comps.sort((a, b) => b.diagScore - a.diagScore);
  const primaryArea = comps[0].pixels.length;

  for (const c of comps) {
    // Keep main weapon body + legitimate dual-wield / floating blade sub-parts (>= 2.5% of main body and near diagonal)
    if (c === comps[0] || (c.pixels.length >= primaryArea * 0.025 && Math.abs(c.meanNx - c.meanNy) < 0.38)) {
      for (const p of c.pixels) out[p] = 1;
    }
  }
  return out;
}

/**
 * Applies the learned 5x5 Super-Resolution Detail Kernel + edge-aware unsharp enhancement
 * on the upscaled 384x384 RGBA weapon cutout without introducing edge halos.
 */
function applySuperResolutionSharpen(rgba: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(rgba);
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lum[i] = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255.0;
  }

  const blurLum = boxMean2D(lum, w, h, 1);
  const k5 = CUTOUT_MODEL.srKernel5x5;

  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      const a = rgba[i * 4 + 3];
      if (a < 16) continue;

      const centerL = lum[i];
      let srDelta = 0.0;
      for (let ky = -2; ky <= 2; ky++) {
        const rowK = k5[ky + 2];
        const yOff = (y + ky) * w;
        for (let kx = -2; kx <= 2; kx++) {
          srDelta += (lum[yOff + (x + kx)] - centerL) * rowK[kx + 2];
        }
      }

      const unsharpFine = (centerL - blurLum[i]) * 0.95;
      // Attenuate sharpening near semi-transparent silhouette boundary so outer contour stays silky-smooth
      const edgeWeight = clamp((a - 36) / 190.0, 0.0, 1.0);
      const boost = clamp((srDelta * 1.15 + unsharpFine) * edgeWeight, -0.22, 0.26) * 255.0;

      // Preserve original RGB chromatic ratios (luminance-guided detail injection = sharper colors!)
      const scaleRatio = centerL > 0.03 ? clamp((centerL + boost / 255.0) / centerL, 0.65, 1.45) : 1.0;
      out[i * 4] = Math.round(clamp(rgba[i * 4] * 0.55 * scaleRatio + (rgba[i * 4] + boost) * 0.45, 0, 255));
      out[i * 4 + 1] = Math.round(clamp(rgba[i * 4 + 1] * 0.55 * scaleRatio + (rgba[i * 4 + 1] + boost) * 0.45, 0, 255));
      out[i * 4 + 2] = Math.round(clamp(rgba[i * 4 + 2] * 0.55 * scaleRatio + (rgba[i * 4 + 2] + boost) * 0.45, 0, 255));
    }
  }
  return out;
}

/**
 * Converts ANY weapon image (raw in-game inventory screenshot with numbers/traits/rarity border
 * OR hsvalues.com black-box image) into a clean, background-free, upscaled & sharpened 384x384 transparent WebP/PNG.
 */
export async function convertWeaponImageToCleanCutout(
  inputBuffer: Buffer,
  format: "webp" | "png" = "webp"
): Promise<Buffer> {
  const meta = await sharp(inputBuffer).metadata();
  if (!meta.width || !meta.height || meta.width < 24 || meta.height < 24) {
    throw new Error("Weapon image is too small to process.");
  }
  if (meta.width > 4096 || meta.height > 4096) {
    throw new Error("Weapon image exceeds 4096x4096 resolution limit.");
  }

  // If image already has true background transparency (>15% transparent pixels & corners transparent),
  // skip BG removal and directly run auto-trim + 384x384 super-resolution upscaling & sharpening!
  const { data: srcRgba, info: srcInfo } = await sharp(inputBuffer)
    .ensureAlpha()
    .toColorspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });

  const sw = srcInfo.width;
  const sh = srcInfo.height;
  let transCount = 0;
  for (let i = 0; i < sw * sh; i++) {
    if (srcRgba[i * 4 + 3] < 32) transCount++;
  }
  const cornersTransparent =
    srcRgba[3] < 32 &&
    srcRgba[(sw - 1) * 4 + 3] < 32 &&
    srcRgba[(sh - 1) * sw * 4 + 3] < 32;

  let cleanAlphaFull: Uint8Array;
  let cleanRgbFull: Uint8Array;

  if (cornersTransparent && transCount > sw * sh * 0.18) {
    cleanRgbFull = new Uint8Array(sw * sh * 3);
    cleanAlphaFull = new Uint8Array(sw * sh);
    for (let i = 0; i < sw * sh; i++) {
      cleanRgbFull[i * 3] = srcRgba[i * 4];
      cleanRgbFull[i * 3 + 1] = srcRgba[i * 4 + 1];
      cleanRgbFull[i * 3 + 2] = srcRgba[i * 4 + 2];
      cleanAlphaFull[i] = srcRgba[i * 4 + 3];
    }

    // Even if already transparent, strip & inpaint any centered '?' locked overlay if weapon is darkened
    const fgLums: number[] = [];
    for (let i = 0; i < sw * sh; i++) {
      if (cleanAlphaFull[i] > 140) {
        fgLums.push((0.299 * cleanRgbFull[i * 3] + 0.587 * cleanRgbFull[i * 3 + 1] + 0.114 * cleanRgbFull[i * 3 + 2]) / 255.0);
      }
    }
    fgLums.sort((a, b) => a - b);
    const fgMed = fgLums.length > 0 ? fgLums[Math.trunc(fgLums.length * 0.5)] : 0.4;
    if (fgMed < 0.34) {
      const qMask = detectAndExpandLockedQuestionMark(cleanRgbFull, cleanAlphaFull, sw, sh);
      if (qMask) {
        inpaintFullMask(cleanRgbFull, cleanAlphaFull, qMask, sw, sh);
      }
    }
  } else {
    // Run neural segmentation + HUD/border removal on WORK_GRID (160x160) for tile consistency,
    // or native resolution up to 320x320 for high-res black-box renders
    const gridW = sw > 240 ? Math.min(320, sw) : WORK_GRID;
    const gridH = sh > 240 ? Math.min(320, sh) : WORK_GRID;

    const { data: gridRawBuf, info: gridInfo } = await sharp(inputBuffer)
      .resize(gridW, gridH, { fit: "fill", kernel: "lanczos3" })
      .removeAlpha()
      .toColorspace("srgb")
      .raw()
      .toBuffer({ resolveWithObject: true });

    const gridCh = gridInfo.channels;
    const gridRgb = new Uint8Array(gridW * gridH * 3);
    for (let i = 0; i < gridW * gridH; i++) {
      gridRgb[i * 3] = gridRawBuf[i * gridCh];
      gridRgb[i * 3 + 1] = gridRawBuf[i * gridCh + 1];
      gridRgb[i * 3 + 2] = gridRawBuf[i * gridCh + 2];
    }
    const { bgRows, frameMask, hasTileFrame } = estimateTileFrameAndRowBg(gridRgb, gridW, gridH);
    const { pBg, pHud, pWeapon, distL2, lum, edgeMag } = evaluateCutoutNeuralNet(
      gridRgb,
      gridW,
      gridH,
      bgRows,
      hasTileFrame
    );

    const hudMask = new Uint8Array(gridW * gridH);
    const centerQuestionMask = new Uint8Array(gridW * gridH);
    if (hasTileFrame) {
      const { min: lumMin3, max: lumMax5 } = boxMinMax2D(lum, gridW, gridH, 2);

      // Measure overall tile brightness to detect darkened/locked weapon tiles
      let tileLumSum = 0;
      let tileLumCount = 0;
      for (let i = 0; i < gridW * gridH; i++) {
        if (!frameMask[i]) {
          tileLumSum += lum[i];
          tileLumCount++;
        }
      }
      const tileMeanLum = tileLumCount > 0 ? tileLumSum / tileLumCount : 0.4;
      const isDarkLockedTile = tileMeanLum < 0.30;

      // 1. Detect whether bottom HUD text (#16171 / $38,989 / $5.00M) exists on this tile
      // by counting black-stroked high-contrast pixels in the lower HUD band
      let botTextSignals = 0;
      let topTraitSignals = 0;
      for (let y = 0; y < gridH; y++) {
        const ny = y / Math.max(gridH - 1, 1);
        for (let x = 0; x < gridW; x++) {
          const nx = x / Math.max(gridW - 1, 1);
          const i = y * gridW + x;
          if (frameMask[i]) continue;
          if (ny >= 0.67 && ny <= 0.92 && nx >= 0.10 && nx <= 0.90) {
            if (lumMin3[i] < 0.115 && lumMax5[i] > 0.50) botTextSignals++;
          }
          if (ny >= 0.06 && ny <= 0.30 && nx >= 0.28 && nx <= 0.84 && nx - ny > 0.10) {
            if (distL2[i] > 0.16) topTraitSignals++;
          }
        }
      }
      const hasBottomHudText = botTextSignals >= Math.max(8, Math.trunc(gridW * gridH * 0.0018));
      const hasTopTraits = topTraitSignals >= Math.max(10, Math.trunc(gridW * gridH * 0.0025));

      // Build black text-outline proximity mask in bottom band (radius 3px) so only true black-stroked text/numbers are erased
      const botBlackOutline = new Uint8Array(gridW * gridH);
      if (hasBottomHudText) {
        for (let y = Math.trunc(gridH * 0.65); y < Math.trunc(gridH * 0.95); y++) {
          for (let x = Math.trunc(gridW * 0.08); x < Math.trunc(gridW * 0.92); x++) {
            const i = y * gridW + x;
            if (!frameMask[i] && lum[i] < 0.125) botBlackOutline[i] = 1;
          }
        }
      }
      const nearBotOutline = hasBottomHudText ? dilateBinary(botBlackOutline, gridW, gridH, 3) : botBlackOutline;

      // Detect centered '?' overlay on darkened/locked weapon tiles (3D-shaded white/gray hook + dot in center)
      if (tileMeanLum < 0.38) {
        const qCand = new Uint8Array(gridW * gridH);
        const qHalo = new Uint8Array(gridW * gridH);
        for (let y = Math.trunc(gridH * 0.20); y <= Math.trunc(gridH * 0.74); y++) {
          for (let x = Math.trunc(gridW * 0.28); x <= Math.trunc(gridW * 0.74); x++) {
            const i = y * gridW + x;
            if (frameMask[i]) continue;
            const r = gridRgb[i * 3];
            const g = gridRgb[i * 3 + 1];
            const b = gridRgb[i * 3 + 2];
            const mx = Math.max(r, g, b);
            const mn = Math.min(r, g, b);
            const pxSat = mx > 1 ? (mx - mn) / mx : 0;
            if (lum[i] > 0.48 && pxSat < 0.22) {
              qCand[i] = 1;
            }
            if (lum[i] > 0.26 && pxSat < 0.26) {
              qHalo[i] = 1;
            }
          }
        }
        const qVis = new Uint8Array(gridW * gridH);
        const qStack = new Int32Array(gridW * gridH);
        for (let i = 0; i < gridW * gridH; i++) {
          if (!qCand[i] || qVis[i]) continue;
          qVis[i] = 1;
          let sp = 0;
          qStack[sp++] = i;
          const comp: number[] = [];
          let sx = 0;
          let sy = 0;
          while (sp > 0) {
            const cur = qStack[--sp];
            comp.push(cur);
            sx += cur % gridW;
            sy += Math.trunc(cur / gridW);
            const cy = Math.trunc(cur / gridW);
            const cx = cur % gridW;
            for (let dy = -1; dy <= 1; dy++) {
              const ny = cy + dy;
              if (ny < 0 || ny >= gridH) continue;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = cx + dx;
                if (nx < 0 || nx >= gridW) continue;
                const ni = ny * gridW + nx;
                if (qCand[ni] && !qVis[ni]) {
                  qVis[ni] = 1;
                  qStack[sp++] = ni;
                }
              }
            }
          }
          const mNx = sx / comp.length / Math.max(gridW - 1, 1);
          const mNy = sy / comp.length / Math.max(gridH - 1, 1);
          if (
            comp.length >= 4 &&
            comp.length <= gridW * gridH * 0.16 &&
            mNx >= 0.32 &&
            mNx <= 0.68 &&
            mNy >= 0.24 &&
            mNy <= 0.70
          ) {
            for (const p of comp) centerQuestionMask[p] = 1;
          }
        }
        // Grow by ~2.5% so the entire 3D-shaded rim of '?' is inside the mask
        const qRad = Math.max(3, Math.round(Math.min(gridW, gridH) * 0.025));
        const nearQ = dilateBinary(centerQuestionMask, gridW, gridH, qRad);
        for (let i = 0; i < gridW * gridH; i++) {
          if (nearQ[i] && (qHalo[i] || lum[i] > 0.22)) {
            centerQuestionMask[i] = 1;
          }
        }
      }
      for (let y = 0; y < gridH; y++) {
        const ny = y / Math.max(gridH - 1, 1);
        for (let x = 0; x < gridW; x++) {
          const nx = x / Math.max(gridW - 1, 1);
          const i = y * gridW + x;
          if (frameMask[i]) continue;

          const r = gridRgb[i * 3];
          const g = gridRgb[i * 3 + 1];
          const b = gridRgb[i * 3 + 2];
          const mx = Math.max(r, g, b);
          const mn = Math.min(r, g, b);
          const pxSat = mx > 1 ? (mx - mn) / mx : 0;

          // Top trait icons + level digits (including grey fly-swatter handle at nx >= 0.24, ny <= 0.29)
          if (hasTopTraits) {
            const inTopTraitRegion =
              (ny >= 0.04 && ny <= 0.33 && nx >= 0.23 && nx <= 0.88 && nx - ny > 0.065) ||
              (ny >= 0.06 && ny <= 0.28 && nx >= 0.24 && nx <= 0.42 && nx - ny > 0.01 && pxSat < 0.32);
            if (inTopTraitRegion && (pHud[i] > 0.20 || lum[i] < 0.14 || pxSat < 0.32)) {
              hudMask[i] = 1;
              continue;
            }
          }

          // Bottom serial '#16171 2' or price '$38,989' / '$38,966' / '$5.00M' (only when black-stroked bottom text exists)
          if (hasBottomHudText && ny >= 0.66 && ny <= 0.94 && nx >= 0.08 && nx <= 0.92) {
            const isBlackStroke = lum[i] < 0.125;
            const isWhiteOrGreenGlyph =
              nearBotOutline[i] === 1 &&
              ((pxSat < 0.28 && lum[i] > 0.34) || (g > r * 1.10 && g > b * 1.25 && lum[i] > 0.30));
            const isOrangeOrGoldDigit =
              nearBotOutline[i] === 1 && ny >= 0.72 && r > g * 1.18 && r > b * 1.4 && lum[i] > 0.30;
            const isOffDiagLeftText = ny >= 0.72 && nx <= 0.73 && ny - nx > 0.03 && nearBotOutline[i] === 1;

            if (isBlackStroke || isWhiteOrGreenGlyph || isOrangeOrGoldDigit || isOffDiagLeftText) {
              hudMask[i] = 1;
            }
          }
        }
      }
    }

    // Also run '?' detection on black-box locked crops (e.g. re-uploaded dark cutout with '?')
    if (!hasTileFrame) {
      let fgLumSum = 0;
      let fgLumCnt = 0;
      for (let i = 0; i < gridW * gridH; i++) {
        if (distL2[i] > 0.08) {
          fgLumSum += lum[i];
          fgLumCnt++;
        }
      }
      if (fgLumCnt > 20 && fgLumSum / fgLumCnt < 0.42) {
        const qFg = new Uint8Array(gridW * gridH);
        for (let i = 0; i < gridW * gridH; i++) qFg[i] = distL2[i] > 0.06 ? 255 : 0;
        const qMask = detectAndExpandLockedQuestionMark(gridRgb, qFg, gridW, gridH);
        if (qMask) {
          for (let i = 0; i < gridW * gridH; i++) {
            if (qMask[i]) centerQuestionMask[i] = 1;
          }
        }
      }
    }

    // Slightly dilate HUD mask by 1px on work grid to erase anti-aliased black text outline fringes
    const expandedHud = hasTileFrame ? dilateBinary(hudMask, gridW, gridH, 1) : hudMask;

    // Outline-guided exterior background flood-fill:
    // Use neural pBg/pWeapon + Sobel outline barrier so translucent glass domes & dark shadows are preserved
    let avgTileLum = 0;
    for (let i = 0; i < gridW * gridH; i++) avgTileLum += lum[i];
    avgTileLum /= Math.max(1, gridW * gridH);
    const isDimmedTile = hasTileFrame && avgTileLum < 0.30;

    const bgCandidate = new Uint8Array(gridW * gridH);
    const bgDistThresh = isDimmedTile ? 0.056 : hasTileFrame ? 0.088 : 0.068;
    for (let i = 0; i < gridW * gridH; i++) {
      if (frameMask[i] || expandedHud[i]) {
        bgCandidate[i] = 1;
      } else {
        const isOutlineBarrier = edgeMag[i] > 0.13 && pWeapon[i] > 0.32;
        if (!isOutlineBarrier && pBg[i] > pWeapon[i] && distL2[i] < bgDistThresh && pWeapon[i] < 0.56) {
          bgCandidate[i] = 1;
        }
      }
    }

    const extBg = new Uint8Array(gridW * gridH);
    const queue = new Int32Array(gridW * gridH);
    let qHead = 0;
    let qTail = 0;
    for (let y = 0; y < gridH; y++) {
      for (let x = 0; x < gridW; x++) {
        const i = y * gridW + x;
        const onEdge = x === 0 || x === gridW - 1 || y === 0 || y === gridH - 1 || frameMask[i] === 1;
        if (onEdge && bgCandidate[i] && !extBg[i]) {
          extBg[i] = 1;
          queue[qTail++] = i;
        }
      }
    }
    while (qHead < qTail) {
      const cur = queue[qHead++];
      const cy = Math.trunc(cur / gridW);
      const cx = cur % gridW;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= gridH) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= gridW) continue;
          const ni = ny * gridW + nx;
          if (bgCandidate[ni] && !extBg[ni]) {
            extBg[ni] = 1;
            queue[qTail++] = ni;
          }
        }
      }
    }

    // Open genuine enclosed background holes (trigger guards / thumbhole stocks matching exact BG(y))
    const rawFg = new Uint8Array(gridW * gridH);
    const holeThresh = hasTileFrame ? 0.052 : 0.025;
    for (let i = 0; i < gridW * gridH; i++) {
      if (extBg[i] || frameMask[i] || expandedHud[i] || centerQuestionMask[i]) {
        rawFg[i] = 0;
      } else if (distL2[i] < holeThresh && pWeapon[i] < 0.32) {
        rawFg[i] = 0;
      } else {
        rawFg[i] = 1;
      }
    }

    const cleanGridFg = filterConnectedWeaponComponents(rawFg, gridW, gridH, hasTileFrame);

    // 1px Morphological Closing on silhouette (fills 1px jagged notches/pinholes inside weapon outline)
    const closedFg = new Uint8Array(cleanGridFg);
    for (let y = 1; y < gridH - 1; y++) {
      for (let x = 1; x < gridW - 1; x++) {
        const i = y * gridW + x;
        if (cleanGridFg[i] || frameMask[i] || expandedHud[i] || centerQuestionMask[i]) continue;
        let nCount = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (cleanGridFg[(y + dy) * gridW + (x + dx)]) nCount++;
          }
        }
        if (nCount >= 5) closedFg[i] = 1;
      }
    }
    cleanGridFg.set(closedFg);

    // For any '?' pixel: ONLY keep & inpaint it if it bridges the weapon body (weapon pixels on opposite sides);
    // parts of '?' sticking out into empty space stay erased (cleanGridFg = 0)
    const baseCleanFg = new Uint8Array(cleanGridFg);
    const inpaintGridMask = new Uint8Array(gridW * gridH);
    const span = Math.max(6, Math.round(Math.min(gridW, gridH) * 0.06));
    for (let y = 0; y < gridH; y++) {
      for (let x = 0; x < gridW; x++) {
        const i = y * gridW + x;
        if (!centerQuestionMask[i]) continue;
        let hasL = false;
        let hasR = false;
        let hasT = false;
        let hasB = false;
        for (let d = 1; d <= span; d++) {
          if (x - d >= 0 && baseCleanFg[y * gridW + (x - d)]) hasL = true;
          if (x + d < gridW && baseCleanFg[y * gridW + (x + d)]) hasR = true;
          if (y - d >= 0 && baseCleanFg[(y - d) * gridW + x]) hasT = true;
          if (y + d < gridH && baseCleanFg[(y + d) * gridW + x]) hasB = true;
        }
        if ((hasL && hasR) || (hasT && hasB)) {
          cleanGridFg[i] = 1;
          inpaintGridMask[i] = 1;
        }
      }
    }

    const gridAlpha = new Uint8Array(gridW * gridH);
    for (let y = 0; y < gridH; y++) {
      for (let x = 0; x < gridW; x++) {
        const i = y * gridW + x;
        if (!cleanGridFg[i]) {
          gridAlpha[i] = 0;
          continue;
        }
        // Check if on 1px boundary touching background
        let touchesBg = false;
        for (let dy = -1; dy <= 1 && !touchesBg; dy++) {
          const ny = cyClamp(y + dy, gridH);
          for (let dx = -1; dx <= 1; dx++) {
            const nx = cyClamp(x + dx, gridW);
            if (!cleanGridFg[ny * gridW + nx]) {
              touchesBg = true;
              break;
            }
          }
        }
        if (touchesBg) {
          const ramp = clamp((distL2[i] - 0.025) / 0.14, 0.25, 1.0);
          gridAlpha[i] = Math.round(ramp * 255);
        } else {
          gridAlpha[i] = 255;
        }
      }
    }

    // Gentle 3x3 silhouette anti-aliasing on gridAlpha so outer weapon contour is silky smooth (never jagged)
    const smoothGridAlpha = new Uint8Array(gridAlpha);
    for (let y = 1; y < gridH - 1; y++) {
      for (let x = 1; x < gridW - 1; x++) {
        const i = y * gridW + x;
        let hasEdge = false;
        let sum = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const ni = (y + dy) * gridW + (x + dx);
            if (gridAlpha[ni] !== gridAlpha[i]) hasEdge = true;
            const wgt = dx === 0 && dy === 0 ? 4 : dx === 0 || dy === 0 ? 2 : 1;
            sum += gridAlpha[ni] * wgt;
          }
        }
        if (hasEdge) {
          smoothGridAlpha[i] = Math.round(sum / 16);
        }
      }
    }

    // Upsample alpha mask smoothly to full source resolution (sw x sh) with bicubic + smooth contour curve
    const { data: upsampledAlphaBuf, info: alphaInfo } = await sharp(Buffer.from(smoothGridAlpha), {
      raw: { width: gridW, height: gridH, channels: 1 }
    })
      .resize(sw, sh, { fit: "fill", kernel: "cubic" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const alphaStride = alphaInfo.channels;

    cleanAlphaFull = new Uint8Array(sw * sh);
    cleanRgbFull = new Uint8Array(sw * sh * 3);

    for (let y = 0; y < sh; y++) {
      const gy = Math.min(gridH - 1, Math.round((y / Math.max(sh - 1, 1)) * (gridH - 1)));
      const br = bgRows[gy * 3];
      const bg = bgRows[gy * 3 + 1];
      const bb = bgRows[gy * 3 + 2];

      for (let x = 0; x < sw; x++) {
        const i = y * sw + x;
        const rawA = upsampledAlphaBuf[i * alphaStride] / 255.0;
        // Smooth anti-aliased contour transition (eliminates jagged stair-steps)
        const crispA = clamp((rawA - 0.34) / 0.38, 0.0, 1.0);
        const aByte = Math.round(crispA * 255);
        cleanAlphaFull[i] = aByte;

        if (aByte === 0) {
          cleanRgbFull[i * 3] = 0;
          cleanRgbFull[i * 3 + 1] = 0;
          cleanRgbFull[i * 3 + 2] = 0;
          continue;
        }

        const r = srcRgba[i * 4];
        const g = srcRgba[i * 4 + 1];
        const b = srcRgba[i * 4 + 2];

        // Color decontamination on semi-transparent boundary pixels: removes brown/gold/red/black fringe!
        if (crispA < 0.94) {
          const denom = Math.max(crispA, 0.28);
          cleanRgbFull[i * 3] = Math.round(clamp((r - (1.0 - crispA) * br) / denom, 0, 255));
          cleanRgbFull[i * 3 + 1] = Math.round(clamp((g - (1.0 - crispA) * bg) / denom, 0, 255));
          cleanRgbFull[i * 3 + 2] = Math.round(clamp((b - (1.0 - crispA) * bb) / denom, 0, 255));
        } else {
          cleanRgbFull[i * 3] = r;
          cleanRgbFull[i * 3 + 1] = g;
          cleanRgbFull[i * 3 + 2] = b;
        }
      }
    }
    // Upsample inpaint mask to full resolution and fill any occluded weapon pixels (e.g., '?' or overlapping '$')
    // from nearest clean weapon pixels so no holes or white glyphs remain
    let hasInpaint = false;
    for (let i = 0; i < gridW * gridH; i++) {
      if (inpaintGridMask[i]) {
        hasInpaint = true;
        break;
      }
    }
    if (hasInpaint) {
      const fullInpaint = new Uint8Array(sw * sh);
      for (let y = 0; y < sh; y++) {
        const gy = Math.min(gridH - 1, Math.round((y / Math.max(sh - 1, 1)) * (gridH - 1)));
        for (let x = 0; x < sw; x++) {
          const gx = Math.min(gridW - 1, Math.round((x / Math.max(sw - 1, 1)) * (gridW - 1)));
          if (inpaintGridMask[gy * gridW + gx]) fullInpaint[y * sw + x] = 1;
        }
      }
      inpaintFullMask(cleanRgbFull, cleanAlphaFull, fullInpaint, sw, sh);
    }
  }

  // Tightly crop around non-transparent weapon bounding box
  let minX = sw;
  let maxX = -1;
  let minY = sh;
  let maxY = -1;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (cleanAlphaFull[y * sw + x] > 18) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    throw new Error("Could not isolate a weapon silhouette from the uploaded image.");
  }

  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  const croppedRgba = new Uint8Array(cropW * cropH * 4);
  for (let y = 0; y < cropH; y++) {
    for (let x = 0; x < cropW; x++) {
      const si = (minY + y) * sw + (minX + x);
      const di = (y * cropW + x) * 4;
      croppedRgba[di] = cleanRgbFull[si * 3];
      croppedRgba[di + 1] = cleanRgbFull[si * 3 + 1];
      croppedRgba[di + 2] = cleanRgbFull[si * 3 + 2];
      croppedRgba[di + 3] = cleanAlphaFull[si];
    }
  }

  // Upscale & center weapon inside a 384x384 HD transparent square with 6% breathing margin
  const innerMax = Math.round(OUTPUT_SIZE * 0.88);
  const scale = innerMax / Math.max(cropW, cropH, 1);
  const fitW = Math.max(1, Math.round(cropW * scale));
  const fitH = Math.max(1, Math.round(cropH * scale));

  const upscaledCrop = await sharp(Buffer.from(croppedRgba), {
    raw: { width: cropW, height: cropH, channels: 4 }
  })
    .resize(fitW, fitH, { kernel: "lanczos3" })
    .raw()
    .toBuffer();

  const canvasRgba = new Uint8Array(OUTPUT_SIZE * OUTPUT_SIZE * 4);
  const offX = Math.floor((OUTPUT_SIZE - fitW) / 2);
  const offY = Math.floor((OUTPUT_SIZE - fitH) / 2);
  for (let y = 0; y < fitH; y++) {
    const srcStart = y * fitW * 4;
    const dstStart = ((offY + y) * OUTPUT_SIZE + offX) * 4;
    canvasRgba.set(upscaledCrop.subarray(srcStart, srcStart + fitW * 4), dstStart);
  }

  // Auto-brighten darkened/locked weapons (e.g. dimmed locked inventory tiles) while preserving highlights & hue
  brightenDarkWeaponIfNeeded(canvasRgba, OUTPUT_SIZE, OUTPUT_SIZE);

  // Apply Learned 5x5 Super-Resolution Detail Kernel + Edge-Aware Unsharp Enhancement
  const sharpenedRgba = applySuperResolutionSharpen(canvasRgba, OUTPUT_SIZE, OUTPUT_SIZE);

  const pipeline = sharp(Buffer.from(sharpenedRgba), {
    raw: { width: OUTPUT_SIZE, height: OUTPUT_SIZE, channels: 4 }
  });

  if (format === "png") {
    return pipeline.png({ compressionLevel: 9 }).toBuffer();
  }
  return pipeline.webp({ quality: 92, alphaQuality: 96, effort: 5 }).toBuffer();
}

function cyClamp(v: number, lim: number): number {
  return v < 0 ? 0 : v >= lim ? lim - 1 : v;
}

/**
 * Multi-pass iterative neighbor diffusion from clean weapon pixels into occluded spots (e.g. '?' glyph).
 */
function inpaintFullMask(
  rgb: Uint8Array,
  alpha: Uint8Array,
  mask: Uint8Array,
  w: number,
  h: number
): void {
  const srcCopy = new Uint8Array(rgb);
  for (let pass = 0; pass < 36; pass++) {
    let changed = 0;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!mask[i]) continue;
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let cnt = 0;
        for (let dy = -2; dy <= 2; dy++) {
          const yy = cyClamp(y + dy, h);
          for (let dx = -2; dx <= 2; dx++) {
            const xx = cyClamp(x + dx, w);
            const ni = yy * w + xx;
            if (!mask[ni] && alpha[ni] > 180 && srcCopy[ni * 3] + srcCopy[ni * 3 + 1] + srcCopy[ni * 3 + 2] > 55) {
              sr += srcCopy[ni * 3];
              sg += srcCopy[ni * 3 + 1];
              sb += srcCopy[ni * 3 + 2];
              cnt++;
            }
          }
        }
        if (cnt > 0) {
          rgb[i * 3] = Math.round(sr / cnt);
          rgb[i * 3 + 1] = Math.round(sg / cnt);
          rgb[i * 3 + 2] = Math.round(sb / cnt);
          srcCopy[i * 3] = rgb[i * 3];
          srcCopy[i * 3 + 1] = rgb[i * 3 + 1];
          srcCopy[i * 3 + 2] = rgb[i * 3 + 2];
          mask[i] = 0;
          changed++;
        }
      }
    }
    if (changed === 0) break;
  }
  for (let i = 0; i < w * h; i++) {
    if (mask[i]) {
      alpha[i] = 0;
    }
  }
}

/**
 * Detects centered '?' locked-weapon glyph on already-transparent cutouts and returns an inpaint mask.
 */
function detectAndExpandLockedQuestionMark(
  rgb: Uint8Array,
  alpha: Uint8Array,
  w: number,
  h: number
): Uint8Array | null {
  const qCand = new Uint8Array(w * h);
  const qHalo = new Uint8Array(w * h);
  for (let y = Math.trunc(h * 0.22); y <= Math.trunc(h * 0.78); y++) {
    for (let x = Math.trunc(w * 0.28); x <= Math.trunc(w * 0.74); x++) {
      const i = y * w + x;
      if (alpha[i] < 120) continue;
      const r = rgb[i * 3];
      const g = rgb[i * 3 + 1];
      const b = rgb[i * 3 + 2];
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const sat = mx > 1 ? (mx - mn) / mx : 0;
      const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0;
      if (l > 0.48 && sat < 0.22) qCand[i] = 1;
      if (l > 0.28 && sat < 0.26) qHalo[i] = 1;
    }
  }

  const vis = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  const out = new Uint8Array(w * h);
  let foundAny = false;

  for (let i = 0; i < w * h; i++) {
    if (!qCand[i] || vis[i]) continue;
    vis[i] = 1;
    let sp = 0;
    stack[sp++] = i;
    const comp: number[] = [];
    let sx = 0;
    let sy = 0;
    while (sp > 0) {
      const cur = stack[--sp];
      comp.push(cur);
      sx += cur % w;
      sy += Math.trunc(cur / w);
      const cy = Math.trunc(cur / w);
      const cx = cur % w;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= w) continue;
          const ni = ny * w + nx;
          if (qCand[ni] && !vis[ni]) {
            vis[ni] = 1;
            stack[sp++] = ni;
          }
        }
      }
    }
    const mNx = sx / comp.length / Math.max(w - 1, 1);
    const mNy = sy / comp.length / Math.max(h - 1, 1);
    if (
      comp.length >= Math.max(6, Math.trunc(w * h * 0.0004)) &&
      comp.length <= w * h * 0.14 &&
      mNx >= 0.30 &&
      mNx <= 0.72 &&
      mNy >= 0.22 &&
      mNy <= 0.74
    ) {
      for (const p of comp) out[p] = 1;
      foundAny = true;
    }
  }
  if (!foundAny) return null;

  const rad = Math.max(4, Math.round(Math.min(w, h) * 0.045));
  const nearQ = dilateBinary(out, w, h, rad);
  for (let i = 0; i < w * h; i++) {
    if (nearQ[i] && qHalo[i]) out[i] = 1;
  }
  return out;
}

/**
 * Detects whether the extracted weapon sprite is dimmed/darkened (e.g. from a locked in-game slot)
 * and applies a smooth, hue-preserving exposure + shadow lift so details are clear without clipping highlights.
 */
function brightenDarkWeaponIfNeeded(rgba: Uint8Array, w: number, h: number): void {
  const lums: number[] = [];
  for (let i = 0; i < w * h; i++) {
    if (rgba[i * 4 + 3] > 140) {
      const l = (0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]) / 255.0;
      lums.push(l);
    }
  }
  if (lums.length < 32) return;
  lums.sort((a, b) => a - b);
  const medianLum = lums[Math.trunc(lums.length * 0.5)];
  const p85Lum = lums[Math.trunc(lums.length * 0.85)];

  // Leave normally lit weapons untouched; lift darkened/locked weapons strongly & cleanly
  if (medianLum >= 0.36 || p85Lum >= 0.66) return;

  const darkness = clamp((0.38 - medianLum) / 0.24, 0.0, 1.0);
  const gain = 1.0 + 1.15 * darkness;
  const gamma = 1.0 - 0.36 * darkness;
  const shadowLift = 0.055 * darkness;
  const vibrance = 1.0 + 0.20 * darkness;

  for (let i = 0; i < w * h; i++) {
    if (rgba[i * 4 + 3] < 12) continue;
    const r = rgba[i * 4] / 255.0;
    const g = rgba[i * 4 + 1] / 255.0;
    const b = rgba[i * 4 + 2] / 255.0;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    if (l <= 0.001) continue;

    // Soft-knee highlight roll-off after exposure gain so bright tips never clip
    const boosted = Math.pow(l, gamma) * gain + shadowLift * (1.0 - l) * (1.0 - l);
    const newL = clamp(boosted / (1.0 + 0.24 * boosted), 0.0, 1.0);
    const scale = newL / l;
    const nr = r * scale;
    const ng = g * scale;
    const nb = b * scale;

    rgba[i * 4] = Math.round(clamp((newL + (nr - newL) * vibrance) * 255.0, 0, 255));
    rgba[i * 4 + 1] = Math.round(clamp((newL + (ng - newL) * vibrance) * 255.0, 0, 255));
    rgba[i * 4 + 2] = Math.round(clamp((newL + (nb - newL) * vibrance) * 255.0, 0, 255));
  }
}
