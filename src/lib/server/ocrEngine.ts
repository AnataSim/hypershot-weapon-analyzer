import os from "node:os";
import sharp from "sharp";
import { createWorker, PSM, type Worker } from "tesseract.js";
import mlpModelRaw from "@/lib/server/digitMlpModel.json";

interface MlpModelData {
  classes: string[];
  mean: number[];
  scale: number[];
  coefs: number[][][];
  intercepts: number[][];
}

const MLP_MODEL = mlpModelRaw as MlpModelData;

export interface WeaponOcrOutput {
  name: string;
  dps: number | null;
  body: number | null;
  hs: number | null;
  rps: number | null;
  ammo: number | "INF" | null;
  infiniteAmmo?: boolean;
  fireMode: "Auto" | "Semi" | "Burst" | null;
  spread: number[] | null;
  falloffDps: number | null;
  falloffBody: number | null;
  falloffHs: number | null;
  startStuds: number | null;
  endStuds: number | null;
  minDamagePct: number | null;
  error?: string;
}

interface RawRgbImage {
  data: Uint8Array;
  width: number;
  height: number;
}

interface OcrBoxItem {
  text: string;
  conf: number;
  cx: number;
  cy: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

let sharedWorkerPromise: Promise<Worker> | null = null;
let workerMutex: Promise<void> = Promise.resolve();

async function getTesseractWorker(): Promise<Worker> {
  if (!sharedWorkerPromise) {
    sharedWorkerPromise = (async () => {
      const w = await createWorker("eng", 1, {
        cachePath: os.tmpdir(),
        errorHandler: () => {}
      });
      await w.setParameters({
        tessedit_pageseg_mode: PSM.SPARSE_TEXT
      });
      return w;
    })().catch((err) => {
      sharedWorkerPromise = null;
      throw err;
    });
  }
  return sharedWorkerPromise;
}

async function runWithWorker<T>(fn: (worker: Worker) => Promise<T>): Promise<T> {
  let release!: () => void;
  const prev = workerMutex;
  workerMutex = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    const worker = await getTesseractWorker();
    return await fn(worker);
  } finally {
    release();
  }
}

function rgbToOpenCvHsv(r: number, g: number, b: number): [number, number, number] {
  const v = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const diff = v - min;
  const s = v === 0 ? 0 : Math.round((diff * 255) / v);
  if (diff === 0) return [0, s, v];

  let hDeg: number;
  if (v === r) {
    hDeg = (60 * (g - b)) / diff;
    if (hDeg < 0) hDeg += 360;
  } else if (v === g) {
    hDeg = 120 + (60 * (b - r)) / diff;
  } else {
    hDeg = 240 + (60 * (r - g)) / diff;
  }
  let h = Math.round(hDeg / 2);
  if (h >= 180) h -= 180;
  return [h, s, v];
}

function cropRgb(img: RawRgbImage, x1: number, y1: number, x2: number, y2: number): RawRgbImage | null {
  const cx1 = Math.max(0, Math.min(img.width, Math.trunc(x1)));
  const cy1 = Math.max(0, Math.min(img.height, Math.trunc(y1)));
  const cx2 = Math.max(cx1, Math.min(img.width, Math.trunc(x2)));
  const cy2 = Math.max(cy1, Math.min(img.height, Math.trunc(y2)));
  const w = cx2 - cx1;
  const h = cy2 - cy1;
  if (w <= 0 || h <= 0) return null;

  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const srcStart = ((cy1 + y) * img.width + cx1) * 3;
    const dstStart = y * w * 3;
    out.set(img.data.subarray(srcStart, srcStart + w * 3), dstStart);
  }
  return { data: out, width: w, height: h };
}

function morphOpen2x2(mask: Uint8Array, w: number, h: number): Uint8Array {
  if (w < 2 || h < 2) return mask;
  // OpenCV anchor for 2x2 kernel is (1,1):
  // Erosion at (y,x) checks (y-1..y, x-1..x)
  const eroded = new Uint8Array(w * h);
  for (let y = 1; y < h; y++) {
    for (let x = 1; x < w; x++) {
      const idx = y * w + x;
      if (mask[idx] && mask[idx - 1] && mask[idx - w] && mask[idx - w - 1]) {
        eroded[idx] = 255;
      }
    }
  }
  // Dilation with reflected anchor checks (y..y+1, x..x+1)
  const opened = new Uint8Array(w * h);
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const idx = y * w + x;
      if (eroded[idx] || eroded[idx + 1] || eroded[idx + w] || eroded[idx + w + 1]) {
        opened[idx] = 255;
      }
    }
  }
  return opened;
}

function otsuThreshold(gray: Uint8Array): Uint8Array {
  const hist = new Int32Array(256);
  const total = gray.length;
  for (let i = 0; i < total; i++) hist[gray[i]]++;

  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 127;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;

    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = t;
    }
  }

  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    out[i] = gray[i] > threshold ? 255 : 0;
  }
  return out;
}

interface GlyphComponent {
  cx: number;
  w: number;
  h: number;
  mask: Uint8Array;
}

function connectedComponents8(mask: Uint8Array, w: number, h: number): GlyphComponent[] {
  const visited = new Uint8Array(w * h);
  const comps: GlyphComponent[] = [];
  const stackX = new Int32Array(w * h);
  const stackY = new Int32Array(w * h);

  for (let sy = 0; sy < h; sy++) {
    for (let sx = 0; sx < w; sx++) {
      const startIdx = sy * w + sx;
      if (!mask[startIdx] || visited[startIdx]) continue;

      visited[startIdx] = 1;
      let sp = 0;
      stackX[sp] = sx;
      stackY[sp] = sy;
      sp++;

      let minX = sx;
      let maxX = sx;
      let minY = sy;
      let maxY = sy;
      let sumX = 0;
      const pixels: number[] = [];

      while (sp > 0) {
        sp--;
        const cx = stackX[sp];
        const cy = stackY[sp];
        pixels.push(cy * w + cx);
        sumX += cx;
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
            const nIdx = ny * w + nx;
            if (mask[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              stackX[sp] = nx;
              stackY[sp] = ny;
              sp++;
            }
          }
        }
      }

      const area = pixels.length;
      const cw = maxX - minX + 1;
      const ch = maxY - minY + 1;
      if (area < 6 || cw > w * 0.88 || ch < 3) continue;

      const compMask = new Uint8Array(cw * ch);
      for (const pIdx of pixels) {
        const py = Math.trunc(pIdx / w) - minY;
        const px = (pIdx % w) - minX;
        compMask[py * cw + px] = 255;
      }

      comps.push({
        cx: Math.trunc(sumX / area),
        w: cw,
        h: ch,
        mask: compMask
      });
    }
  }

  comps.sort((a, b) => a.cx - b.cx);
  return comps;
}

function resizeAreaGray(src: Uint8Array, srcW: number, srcH: number, dstW: number, dstH: number): Float32Array {
  const out = new Float32Array(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * scaleY;
    const sy1 = Math.min(srcH, (dy + 1) * scaleY);
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(srcH - 1, Math.ceil(sy1) - 1);

    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = dx * scaleX;
      const sx1 = Math.min(srcW, (dx + 1) * scaleX);
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(srcW - 1, Math.ceil(sx1) - 1);

      let sum = 0;
      let area = 0;
      for (let iy = iy0; iy <= iy1; iy++) {
        const wy = Math.min(iy + 1, sy1) - Math.max(iy, sy0);
        if (wy <= 0) continue;
        for (let ix = ix0; ix <= ix1; ix++) {
          const wx = Math.min(ix + 1, sx1) - Math.max(ix, sx0);
          if (wx <= 0) continue;
          const wArea = wx * wy;
          sum += src[iy * srcW + ix] * wArea;
          area += wArea;
        }
      }
      out[dy * dstW + dx] = area > 0 ? sum / area : 0;
    }
  }
  return out;
}

function glyphToFeature(comp: GlyphComponent): Float32Array {
  const target = 20;
  const scale = target / Math.max(comp.h, comp.w, 1);
  const nw = Math.max(1, Math.round(comp.w * scale));
  const nh = Math.max(1, Math.round(comp.h * scale));
  const resized = resizeAreaGray(comp.mask, comp.w, comp.h, nw, nh);

  const canvas = new Float32Array(24 * 24);
  const y0 = Math.floor((24 - nh) / 2);
  const x0 = Math.floor((24 - nw) / 2);
  for (let y = 0; y < nh; y++) {
    for (let x = 0; x < nw; x++) {
      canvas[(y0 + y) * 24 + (x0 + x)] = resized[y * nw + x] / 255.0;
    }
  }

  const feat = new Float32Array(626);
  feat.set(canvas, 0);

  for (let r = 0; r < 24; r++) {
    let s = 0;
    for (let c = 0; c < 24; c++) s += canvas[r * 24 + c];
    feat[576 + r] = s / 24.0;
  }
  for (let c = 0; c < 24; c++) {
    let s = 0;
    for (let r = 0; r < 24; r++) s += canvas[r * 24 + c];
    feat[600 + c] = s / 24.0;
  }
  feat[624] = Math.min(3.5, comp.h / Math.max(comp.w, 1));
  feat[625] = Math.min(3.5, comp.w / Math.max(comp.h, 1));
  return feat;
}

function predictGlyphChar(feat: Float32Array): string {
  const { classes, mean, scale, coefs, intercepts } = MLP_MODEL;
  let cur = new Float64Array(feat.length);
  for (let i = 0; i < feat.length; i++) {
    const sc = scale[i] || 1;
    cur[i] = (feat[i] - mean[i]) / sc;
  }

  for (let layer = 0; layer < coefs.length; layer++) {
    const mat = coefs[layer];
    const bias = intercepts[layer];
    const outLen = bias.length;
    const next = new Float64Array(outLen);
    const isLast = layer === coefs.length - 1;

    for (let j = 0; j < outLen; j++) {
      let acc = bias[j];
      for (let i = 0; i < cur.length; i++) {
        acc += cur[i] * mat[i][j];
      }
      next[j] = isLast ? acc : Math.max(0, acc);
    }
    cur = next;
  }

  let bestIdx = 0;
  let bestVal = cur[0];
  for (let k = 1; k < cur.length; k++) {
    if (cur[k] > bestVal) {
      bestVal = cur[k];
      bestIdx = k;
    }
  }
  return classes[bestIdx] || "0";
}

async function readTightBoxWithMl(
  patch: RawRgbImage | null,
  whiteOnly: boolean,
  stopAtPipe = false
): Promise<number | null> {
  if (!patch || patch.width < 2 || patch.height < 2) return null;

  const upW = Math.max(4, Math.round(patch.width * 3.5));
  const upH = Math.max(4, Math.round(patch.height * 3.5));
  const upBuf = await sharp(Buffer.from(patch.data), {
    raw: { width: patch.width, height: patch.height, channels: 3 }
  })
    .resize(upW, upH, { kernel: "lanczos3" })
    .raw()
    .toBuffer();

  const mask = new Uint8Array(upW * upH);
  if (whiteOnly) {
    for (let i = 0; i < upW * upH; i++) {
      const r = upBuf[i * 3];
      const g = upBuf[i * 3 + 1];
      const b = upBuf[i * 3 + 2];
      const [, s, v] = rgbToOpenCvHsv(r, g, b);
      mask[i] = s <= 75 && v >= 150 ? 255 : 0;
    }
  } else {
    const gray = new Uint8Array(upW * upH);
    for (let i = 0; i < upW * upH; i++) {
      const r = upBuf[i * 3];
      const g = upBuf[i * 3 + 1];
      const b = upBuf[i * 3 + 2];
      gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
    mask.set(otsuThreshold(gray));
  }

  let chars = connectedComponents8(mask, upW, upH);
  if (chars.length === 0) return null;

  if (stopAtPipe) {
    const maxH = Math.max(...chars.map((c) => c.h));
    const filtered: GlyphComponent[] = [];
    for (const c of chars) {
      if (c.h > maxH * 0.85 && c.h / Math.max(c.w, 1) > 3.8 && filtered.length >= 1) {
        break;
      }
      filtered.push(c);
    }
    chars = filtered;
  }

  if (chars.length === 0) return null;
  const rawStr = chars
    .map((c) => predictGlyphChar(glyphToFeature(c)))
    .join("")
    .replace(/^\.+|\.+$/g, "");

  if (!/^\d+(?:\.\d+)?$/.test(rawStr)) return null;
  return Number(rawStr);
}

interface SpreadBoxMeasurement {
  foundYellow: boolean;
  xLeft: number;
  xRight: number;
  yTopBox: number;
  yBottom: number;
  barNorms: number[];
  barTops: number[];
}

function measureSpreadBoxAndBars(crop: RawRgbImage): SpreadBoxMeasurement {
  const { width: w, height: h, data } = crop;
  const rawYellow = new Uint8Array(w * h);

  for (let i = 0; i < w * h; i++) {
    const r = data[i * 3];
    const g = data[i * 3 + 1];
    const b = data[i * 3 + 2];
    const [hue, sat, val] = rgbToOpenCvHsv(r, g, b);
    if (hue >= 10 && hue <= 40 && sat >= 80 && val >= 80) {
      rawYellow[i] = 255;
    }
  }

  const yellowMask = morphOpen2x2(rawYellow, w, h);
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  let count = 0;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (yellowMask[y * w + x]) {
        count++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (count < 15) {
    return {
      foundYellow: false,
      xLeft: 0,
      xRight: w,
      yTopBox: 0,
      yBottom: h,
      barNorms: Array(10).fill(0),
      barTops: Array(10).fill(Math.floor(h / 2))
    };
  }

  const xLeft = Math.max(0, minX - 6);
  const xRight = Math.min(w, maxX + 6);
  const yBottom = maxY;
  const yTopBars = minY;
  let yTopBox = yTopBars;

  const spanW = Math.max(1, xRight - xLeft);
  for (let y = Math.max(0, yTopBars - 2); y >= 0; y--) {
    let sumGray = 0;
    let brightCount = 0;
    for (let x = xLeft; x < xRight; x++) {
      const idx = (y * w + x) * 3;
      const gray = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      sumGray += gray;
      if (gray > 45) brightCount++;
    }
    if (sumGray / spanW > 42 && brightCount / spanW > 0.65) {
      yTopBox = y;
      break;
    }
  }

  const boxH = Math.max(yBottom - yTopBox, 45);
  const colW = (xRight - xLeft) / 10.0;
  const barNorms: number[] = [];
  const barTops: number[] = [];

  for (let i = 0; i < 10; i++) {
    const c1 = Math.max(0, Math.trunc(xLeft + i * colW + colW * 0.15));
    const c2 = Math.min(w, Math.max(c1 + 1, Math.trunc(xLeft + (i + 1) * colW - colW * 0.15)));
    let colMinY = h;
    let colMaxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = c1; x < c2; x++) {
        if (yellowMask[y * w + x]) {
          if (y < colMinY) colMinY = y;
          if (y > colMaxY) colMaxY = y;
        }
      }
    }
    if (colMaxY >= 0) {
      const barPx = colMaxY - colMinY + 1;
      barNorms.push(Math.min(1.0, barPx / boxH));
      barTops.push(colMinY);
    } else {
      barNorms.push(0.0);
      barTops.push(yBottom);
    }
  }

  return { foundYellow: true, xLeft, xRight, yTopBox, yBottom, barNorms, barTops };
}

function isValueConsistentWithBarHeight(val: number, barNorm: number): boolean {
  if (barNorm <= 0.16 && val > 1.8) return false;
  if (barNorm <= 0.25 && val > 3.0) return false;
  if (barNorm >= 0.72 && val < 2.5) return false;
  return true;
}

function median(arr: number[]): number {
  if (arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function fitRampPlateau(observed: Map<number, number>, barNorms: number[]): number[] | null {
  if (observed.size === 0) return null;

  const vals = Array.from(observed.values());
  const uniqueVals = new Set(vals);
  const normSpan = Math.max(...barNorms) - Math.min(...barNorms);
  if (uniqueVals.size === 1 && normSpan < 0.08) {
    const v = Math.min(8.0, Math.max(0.0, vals[0]));
    return Array(10).fill(v);
  }

  if (observed.size === 10) {
    const arr = Array.from({ length: 10 }, (_, i) => Math.min(8.0, Math.max(0.0, observed.get(i)!)));
    let isMono = true;
    let hasFlatBeforeClimb = false;
    for (let i = 0; i < 9; i++) {
      if (arr[i] > arr[i + 1] + 1e-6) isMono = false;
      if (Math.abs(arr[i] - arr[i + 1]) < 1e-6 && arr[i + 1] < arr[9] - 1e-6) {
        hasFlatBeforeClimb = true;
      }
    }
    if (isMono && !hasFlatBeforeClimb) return arr;
  }

  const obsItems = Array.from(observed.entries()).sort((a, b) => a[0] - b[0]);
  const diffs: number[] = [];
  for (let i = 0; i < obsItems.length - 1; i++) {
    const [idx1, v1] = obsItems[i];
    const [idx2, v2] = obsItems[i + 1];
    if (v2 > v1 + 1e-6) {
      diffs.push((v2 - v1) / (idx2 - idx1));
    }
  }

  const step = diffs.length > 0 ? Math.round(median(diffs) * 100) / 100 : 0.0;
  const b0Candidates = obsItems.map(([idx, v]) => Math.max(0.0, Math.round((v - step * idx) * 100) / 100));
  let b0 = b0Candidates.length > 0 ? median(b0Candidates) : 0.0;
  if (b0 < 0.05) b0 = 0.0;

  const rightVals = obsItems.filter(([idx]) => idx >= 5).map(([, v]) => v);
  let cap: number;
  if (rightVals.length > 0) {
    cap = Math.max(...rightVals);
    for (const v of rightVals) {
      if (rightVals.filter((x) => x === v).length >= 2) {
        cap = v;
        break;
      }
    }
  } else {
    cap = Math.max(...vals);
  }

  const tol = step > 0 ? Math.max(0.05, step * 0.45) : 0.15;
  const result: number[] = [];
  for (let i = 0; i < 10; i++) {
    const pred = Math.round(Math.min(cap, b0 + step * i) * 100) / 100;
    const obsV = observed.get(i);
    if (obsV !== undefined && Math.abs(obsV - pred) <= tol) {
      result.push(obsV);
    } else {
      result.push(pred);
    }
  }

  for (let i = 1; i < 10; i++) {
    if (result[i] < result[i - 1]) result[i] = result[i - 1];
  }
  return result.map((v) => Math.min(8.0, Math.max(0.0, Number(v))));
}

async function extractSpreadBarsFromCrop(crop: RawRgbImage): Promise<number[] | null> {
  const { foundYellow, xLeft, xRight, yBottom, barNorms, barTops } = measureSpreadBoxAndBars(crop);

  // If zero yellow bars exist AND white digits "0" sit along the bottom of the spread box (e.g. 0-spread sniper/starbeamer)
  if (!foundYellow) {
    const colW = crop.width / 10.0;
    const zeroObs = new Map<number, number>();
    for (let i = 0; i < 10; i++) {
      const px1 = Math.max(0, Math.trunc(i * colW));
      const px2 = Math.min(crop.width, Math.trunc((i + 1) * colW));
      const py1 = Math.max(0, crop.height - 46);
      const py2 = crop.height;
      const v = await readTightBoxWithMl(cropRgb(crop, px1, py1, px2, py2), true, false);
      if (v !== null && v >= 0 && v <= 8) {
        zeroObs.set(i, v);
      }
    }
    if (zeroObs.size >= 4) {
      return fitRampPlateau(zeroObs, Array(10).fill(0));
    }
    return null;
  }

  const colW = (xRight - xLeft) / 10.0;
  const observed = new Map<number, number>();

  for (let i = 0; i < 10; i++) {
    const bt = barTops[i];
    const px1 = Math.max(0, Math.trunc(xLeft + i * colW - colW * 0.08));
    const px2 = Math.min(crop.width, Math.trunc(xLeft + (i + 1) * colW + colW * 0.08));

    // Window 1: exact 25px window above bar top (matches training dataset)
    const py2 = Math.max(1, bt - 1);
    const py1 = Math.max(0, bt - 26);
    let mlV = await readTightBoxWithMl(cropRgb(crop, px1, py1, px2, py2), true, false);

    // Window 2 fallback: slightly taller window for "8" sitting above top border
    if (mlV === null || mlV > 8 || !isValueConsistentWithBarHeight(mlV, barNorms[i])) {
      const py1Tall = Math.max(0, bt - 32);
      const altV = await readTightBoxWithMl(cropRgb(crop, px1, py1Tall, px2, py2), true, false);
      if (altV !== null && altV >= 0 && altV <= 8 && isValueConsistentWithBarHeight(altV, barNorms[i])) {
        mlV = altV;
      }
    }

    if (mlV !== null && mlV >= 0 && mlV <= 8 && isValueConsistentWithBarHeight(mlV, barNorms[i])) {
      observed.set(i, mlV);
    } else if (barNorms[i] === 0 && yBottom > 26) {
      // Bar height 0 (value "0" sitting right above baseline yBottom)
      const zPatch = cropRgb(crop, px1, Math.max(0, yBottom - 28), px2, Math.min(crop.height, yBottom + 2));
      const zVal = await readTightBoxWithMl(zPatch, true, false);
      if (zVal === 0) observed.set(i, 0);
    }
  }

  return fitRampPlateau(observed, barNorms);
}

async function runTesseractItems(img: RawRgbImage, scale: number): Promise<OcrBoxItem[]> {
  const upW = Math.max(16, Math.round(img.width * scale));
  const upH = Math.max(16, Math.round(img.height * scale));

  // Build inverted grayscale PNG so Tesseract reads light UI text on dark background accurately
  const pngBuf = await sharp(Buffer.from(img.data), {
    raw: { width: img.width, height: img.height, channels: 3 }
  })
    .resize(upW, upH, { kernel: "lanczos3" })
    .grayscale()
    .negate({ alpha: false })
    .normalise()
    .png()
    .toBuffer();

  const page = await runWithWorker(async (worker) => {
    const res = await worker.recognize(pngBuf, {}, { blocks: true, text: true });
    return res.data;
  });

  const items: OcrBoxItem[] = [];
  for (const block of page.blocks || []) {
    for (const para of block.paragraphs || []) {
      for (const line of para.lines || []) {
        // Group words on the same line into coherent left-label vs right-value segments
        // whenever horizontal gap between consecutive words exceeds 24px (in original coords)
        const words = (line.words || []).filter((w) => w.text && w.text.trim());
        if (words.length === 0) continue;

        let segWords = [words[0]];
        const flushSegment = (grp: typeof words) => {
          const text = grp.map((w) => w.text.trim()).join(" ").trim();
          if (!text) return;
          const minX = Math.min(...grp.map((w) => w.bbox.x0)) / scale;
          const maxX = Math.max(...grp.map((w) => w.bbox.x1)) / scale;
          const minY = Math.min(...grp.map((w) => w.bbox.y0)) / scale;
          const maxY = Math.max(...grp.map((w) => w.bbox.y1)) / scale;
          const conf = grp.reduce((acc, w) => acc + (w.confidence || 0), 0) / grp.length / 100;
          items.push({
            text,
            conf,
            cx: (minX + maxX) / 2,
            cy: (minY + maxY) / 2,
            minX,
            maxX,
            minY,
            maxY
          });
        };

        for (let i = 1; i < words.length; i++) {
          const prevW = words[i - 1];
          const curW = words[i];
          const gapOrig = (curW.bbox.x0 - prevW.bbox.x1) / scale;
          if (gapOrig > 22) {
            flushSegment(segWords);
            segWords = [curW];
          } else {
            segWords.push(curW);
          }
        }
        flushSegment(segWords);
      }
    }
  }

  items.sort((a, b) => a.cy - b.cy || a.cx - b.cx);
  return items;
}

export async function analyzeWeaponImageBuffer(imageBuffer: Buffer): Promise<WeaponOcrOutput> {
  const meta = await sharp(imageBuffer).metadata();
  if (!meta.width || !meta.height || meta.width < 32 || meta.height < 32) {
    return {
      name: "",
      dps: null,
      body: null,
      hs: null,
      rps: null,
      ammo: null,
      fireMode: null,
      spread: null,
      falloffDps: null,
      falloffBody: null,
      falloffHs: null,
      startStuds: null,
      endStuds: null,
      minDamagePct: null,
      error: "Image dimensions are too small to analyze."
    };
  }
  if (meta.width > 4096 || meta.height > 4096) {
    return {
      name: "",
      dps: null,
      body: null,
      hs: null,
      rps: null,
      ammo: null,
      fireMode: null,
      spread: null,
      falloffDps: null,
      falloffBody: null,
      falloffHs: null,
      startStuds: null,
      endStuds: null,
      minDamagePct: null,
      error: "Image dimensions exceed maximum allowed 4096x4096 resolution."
    };
  }

  const { data: rawBuf, info } = await sharp(imageBuffer)
    .removeAlpha()
    .toColorspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });

  const img: RawRgbImage = {
    data: new Uint8Array(rawBuf.buffer, rawBuf.byteOffset, rawBuf.byteLength),
    width: info.width,
    height: info.height
  };

  const items = await runTesseractItems(img, 2.2);

  const out: WeaponOcrOutput = {
    name: "",
    dps: null,
    body: null,
    hs: null,
    rps: null,
    ammo: null,
    fireMode: null,
    spread: null,
    falloffDps: null,
    falloffBody: null,
    falloffHs: null,
    startStuds: null,
    endStuds: null,
    minDamagePct: null
  };

  // 1. Check for Damage Falloff tooltip ("Full damage up to 50 studs, then drops to 60% by 120 studs.")
  const joinedText = items.map((it) => it.text).join(" ");
  const mStudTip = joinedText.match(
    /up\s*to\s*(\d+(?:\.\d+)?)\s*studs.*?drops?\s*to\s*(\d+(?:\.\d+)?)\s*%\s*(?:by|at)\s*(\d+(?:\.\d+)?)\s*studs/i
  );
  if (mStudTip) {
    out.startStuds = Number(mStudTip[1]);
    out.minDamagePct = Number(mStudTip[2]);
    out.endStuds = Number(mStudTip[3]);
  }

  // 2. Extract Weapon Title from top header
  for (const it of items) {
    const t = it.text.trim();
    if (!t) continue;
    if (
      /\bkills\b|damage\s*(?:per\s*second|falloff)|full\s*damage|drops?\s*to|spread\s*for\s*each|spreadforeach/i.test(
        t
      )
    ) {
      break;
    }
    const cleanedTitle = t
      .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9)'-]+$/g, "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .trim();
    if (cleanedTitle.length >= 2) {
      out.name = cleanedTitle;
      break;
    }
  }

  // 3. Extract Stats using Hypershot MLP Glyph Classifier on each detected row + Tesseract arrow-falloff support
  const extractStatRow = async (
    labelRe: RegExp,
    isAmmo = false
  ): Promise<[number | null, number | null]> => {
    for (const it of items) {
      if (!labelRe.test(it.text)) continue;

      const rightCands = items
        .filter((other) => other !== it && Math.abs(other.cy - it.cy) < 20 && other.cx > it.cx)
        .sort((a, b) => a.cx - b.cx);

      // Check arrow falloff format first (e.g. "538 -> 323")
      for (const cand of rightCands) {
        const txt = cand.text.trim().replace(/,/g, ".");
        const mArrow = txt.match(/^(\d+(?:\.\d+)?)\s*(?:->|→|=>|~|-)\s*(\d+(?:\.\d+)?)$/);
        if (mArrow && !isAmmo) {
          return [Number(mArrow[1]), Number(mArrow[2])];
        }
      }

      // Primary: Read exact mint-green/white characters using our Hypershot-trained MLP Glyph Model
      // across the right-hand value column of this row (matches training crop in train_digit_model.py!)
      const rowY1 = Math.max(0, Math.trunc(it.minY) - 5);
      const rowY2 = Math.min(img.height, Math.trunc(it.maxY) + 5);
      const rowX1 = Math.max(Math.trunc(img.width * 0.62), Math.trunc(it.maxX) + 10);
      const rowX2 = Math.min(img.width, Math.trunc(img.width * 0.96));
      const rowPatch = cropRgb(img, rowX1, rowY1, rowX2, rowY2);
      const mlRowVal = await readTightBoxWithMl(rowPatch, false, isAmmo);
      if (mlRowVal !== null) {
        return [mlRowVal, null];
      }

      // Fallback: Tight bounding box of right-hand Tesseract candidate or clean Tesseract numeric token
      if (rightCands.length > 0) {
        const cand = rightCands[0];
        const tightPatch = cropRgb(
          img,
          Math.max(0, cand.minX - 4),
          Math.max(0, cand.minY - 4),
          Math.min(img.width, cand.maxX + 4),
          Math.min(img.height, cand.maxY + 4)
        );
        const mlTight = await readTightBoxWithMl(tightPatch, false, isAmmo);
        if (mlTight !== null) return [mlTight, null];

        const txt = cand.text.trim().replace(/,/g, ".");
        if (isAmmo) {
          const mAm = txt.match(/^(\d+(?:\.\d+)?)\s*(?:[|/\\]|$)/);
          if (mAm) return [Number(mAm[1]), null];
        } else if (/^\d+(?:\.\d+)?$/.test(txt)) {
          return [Number(txt), null];
        }
      }
    }
    return [null, null];
  };

  const isInfiniteAmmoToken = (raw: string): boolean => {
    const cleaned = raw.trim().replace(/[^A-Za-z0-9\u221e|]/g, "");
    if (!cleaned) return false;
    return /^(?:INF(?:INITE)?|1NF|lNF|\|NF|INP|INE|\u221e)$/i.test(cleaned);
  };

  let detectedInfAmmo = false;
  for (const it of items) {
    if (/^ammo$/i.test(it.text)) {
      const rightCands = items
        .filter((other) => other !== it && Math.abs(other.cy - it.cy) < 22 && other.cx > it.cx)
        .sort((a, b) => a.cx - b.cx);
      if (rightCands.some((c) => isInfiniteAmmoToken(c.text) || /\bINF(?:INITE)?\b|\u221e/i.test(c.text))) {
        detectedInfAmmo = true;
        break;
      }
    }
  }
  if (!detectedInfAmmo) {
    // Secondary check: any standalone right-column "INF" token aligned below RPS and above Other/Spread
    const rpsItem = items.find((it) => /fire\s*rate|\brps\b/i.test(it.text));
    for (const it of items) {
      if (it.cx > img.width * 0.6 && isInfiniteAmmoToken(it.text)) {
        if (!rpsItem || (it.cy > rpsItem.cy + 8 && it.cy < rpsItem.cy + 90)) {
          detectedInfAmmo = true;
          break;
        }
      }
    }
  }

  [out.dps, out.falloffDps] = await extractStatRow(/damage\s*per\s*second/i);
  [out.body, out.falloffBody] = await extractStatRow(/^damage(?:\s*\(?i\)?)?$|^body$/i);
  [out.hs, out.falloffHs] = await extractStatRow(/head\s*damage/i);
  [out.rps] = await extractStatRow(/fire\s*rate|\brps\b/i);
  if (detectedInfAmmo) {
    out.ammo = "INF";
    out.infiniteAmmo = true;
  } else {
    const [parsedAmmo] = await extractStatRow(/^ammo$/i, true);
    out.ammo = parsedAmmo;
  }

  if (out.minDamagePct === null) {
    const pairs: Array<[number | null, number | null]> = [
      [out.body, out.falloffBody],
      [out.hs, out.falloffHs],
      [out.dps, out.falloffDps]
    ];
    for (const [bVal, fVal] of pairs) {
      if (bVal && bVal > 0 && fVal !== null) {
        out.minDamagePct = Math.round((fVal / bVal) * 1000) / 10;
        break;
      }
    }
  }

  if (out.ammo === null) {
    for (const it of items) {
      const mAmmo = it.text.match(/^(\d+)\s*[|/\\]\s*\d+$/);
      if (mAmmo) {
        out.ammo = Number(mAmmo[1]);
        break;
      }
    }
  }

  // 4. Extract Fire Mode ("Other: Auto | Semi | Burst")
  for (const it of items) {
    if (/^other\b|fire\s*mode/i.test(it.text)) {
      const cands = items.filter((o) => o !== it && Math.abs(o.cy - it.cy) < 22 && o.cx > it.cx);
      for (const c of [it, ...cands]) {
        const mFm = c.text.match(/\b(Auto|Semi|Burst)\b/i);
        if (mFm) {
          const cap = (mFm[1][0].toUpperCase() + mFm[1].slice(1).toLowerCase()) as
            | "Auto"
            | "Semi"
            | "Burst";
          out.fireMode = cap;
          break;
        }
      }
      if (out.fireMode) break;
    }
  }

  // 5. Extract 10-Bar Spread Graph
  const spreadLabel = items.find((it) =>
    /spread\s*for\s*each\s*shot|spread\s*for\s*each|spreadforeach/i.test(it.text)
  );
  if (spreadLabel) {
    const y2 = Math.max(0, Math.trunc(spreadLabel.minY) - 2);
    const y1 = Math.max(0, y2 - Math.max(Math.trunc(img.height * 0.42), 125));
    const spCrop = cropRgb(img, 0, y1, img.width, y2);
    if (spCrop) {
      out.spread = await extractSpreadBarsFromCrop(spCrop);
    }
  } else {
    // Fallback: auto-detect yellow spread bar box in the bottom 55% of the weapon card
    const fallbackCrop = cropRgb(img, 0, Math.trunc(img.height * 0.42), img.width, img.height);
    if (fallbackCrop && measureSpreadBoxAndBars(fallbackCrop).foundYellow) {
      out.spread = await extractSpreadBarsFromCrop(fallbackCrop);
    }
  }

  const hasAnyValue =
    Boolean(out.name) ||
    out.dps !== null ||
    out.body !== null ||
    out.hs !== null ||
    out.rps !== null ||
    out.ammo !== null ||
    out.spread !== null ||
    out.startStuds !== null;

  if (!hasAnyValue) {
    out.error = "No weapon stats detected in uploaded image.";
  }

  return out;
}
