import type { WatermarkRegion } from '../types/video.ts';

export interface BufferView {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  channels: 3 | 4;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

function clampInt(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v | 0;
}

/**
 * Extracts a compact ROI around a watermark box for fast, localized processing.
 */
function extractRoi(
  buf: BufferView,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
  pad: number
) {
  const x0 = Math.max(0, rx - pad);
  const y0 = Math.max(0, ry - pad);
  const x1 = Math.min(buf.width, rx + rw + pad);
  const y1 = Math.min(buf.height, ry + rh + pad);
  const roiW = x1 - x0;
  const roiH = y1 - y0;

  const maskX0 = rx - x0;
  const maskY0 = ry - y0;
  const maskX1 = maskX0 + rw;
  const maskY1 = maskY0 + rh;

  const rgb = new Uint8Array(roiW * roiH * 3);
  const known = new Uint8Array(roiW * roiH);
  const src = buf.data;
  const ch = buf.channels;

  for (let y = 0; y < roiH; y++) {
    const sy = y0 + y;
    const insideY = y >= maskY0 && y < maskY1;
    for (let x = 0; x < roiW; x++) {
      const sx = x0 + x;
      const si = (sy * buf.width + sx) * ch;
      const di = y * roiW + x;
      const di3 = di * 3;
      rgb[di3] = src[si];
      rgb[di3 + 1] = src[si + 1];
      rgb[di3 + 2] = src[si + 2];
      known[di] = insideY && x >= maskX0 && x < maskX1 ? 0 : 1;
    }
  }

  return {
    x0,
    y0,
    roiW,
    roiH,
    maskX0,
    maskY0,
    maskX1,
    maskY1,
    rgb,
    known,
  };
}

function writeBackRoi(
  buf: BufferView,
  roi: ReturnType<typeof extractRoi>
) {
  const dst = buf.data;
  const ch = buf.channels;
  const { x0, y0, roiW, maskX0, maskY0, maskX1, maskY1, rgb } = roi;

  for (let y = maskY0; y < maskY1; y++) {
    const dy = y0 + y;
    for (let x = maskX0; x < maskX1; x++) {
      const dx = x0 + x;
      const si3 = (y * roiW + x) * 3;
      const di = (dy * buf.width + dx) * ch;
      dst[di] = rgb[si3];
      dst[di + 1] = rgb[si3 + 1];
      dst[di + 2] = rgb[si3 + 2];
    }
  }
}

/**
 * Estimates dominant edge direction at each pixel around the mask perimeter
 * using Sobel operators on known pixels.
 */
function computeGradientMap(
  rgb: Uint8Array,
  known: Uint8Array,
  w: number,
  h: number
) {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const mag = new Float32Array(w * h);

  const luma = (idx: number) => {
    const i3 = idx * 3;
    return 0.299 * rgb[i3] + 0.587 * rgb[i3 + 1] + 0.114 * rgb[i3 + 2];
  };

  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (known[i] === 0) continue;
      // Ensure 3x3 neighborhood is known
      if (
        !known[i - w - 1] ||
        !known[i - w] ||
        !known[i - w + 1] ||
        !known[i - 1] ||
        !known[i + 1] ||
        !known[i + w - 1] ||
        !known[i + w] ||
        !known[i + w + 1]
      ) {
        continue;
      }
      const tl = luma(i - w - 1);
      const tc = luma(i - w);
      const tr = luma(i - w + 1);
      const ml = luma(i - 1);
      const mr = luma(i + 1);
      const bl = luma(i + w - 1);
      const bc = luma(i + w);
      const br = luma(i + w + 1);

      const dx = tr + 2 * mr + br - (tl + 2 * ml + bl);
      const dy = bl + 2 * bc + br - (tl + 2 * tc + tr);
      gx[i] = dx;
      gy[i] = dy;
      mag[i] = Math.hypot(dx, dy);
    }
  }

  return { gx, gy, mag };
}

/**
 * Mode 1: Sharp Exemplar Texture Synthesis (Criminisi-inspired priority patch matching)
 * Copies real crisp patches & texture grain from the clean surround instead of blurring.
 */
function runSharpTextureSynthesis(
  roi: ReturnType<typeof extractRoi>,
  sharpness: number
) {
  const { roiW: w, roiH: h, maskX0, maskY0, maskX1, maskY1, rgb, known } = roi;
  const maskW = maskX1 - maskX0;
  const maskH = maskY1 - maskY0;

  // Keep a frozen snapshot of the original clean pixels so exemplar lookup
  // always prefers untouched real textures when available
  const origClean = new Uint8Array(known);
  const { gx, gy, mag } = computeGradientMap(rgb, known, w, h);

  // Adaptive patch radius: 3 (7x7) for medium/large boxes, 2 (5x5) for compact boxes
  const pRad = maskW * maskH > 2800 ? 3 : 2;

  // Build candidate source patch centers strictly inside clean untouched surround
  const candidates: number[] = [];
  const stride = maskW * maskH > 4000 ? 4 : 3;
  for (let y = pRad + 1; y < h - pRad - 1; y += stride) {
    for (let x = pRad + 1; x < w - pRad - 1; x += stride) {
      let allClean = true;
      for (let dy = -pRad; dy <= pRad && allClean; dy++) {
        const row = (y + dy) * w;
        for (let dx = -pRad; dx <= pRad; dx++) {
          if (origClean[row + x + dx] === 0) {
            allClean = false;
            break;
          }
        }
      }
      if (allClean) {
        candidates.push(y * w + x);
      }
    }
  }

  // Fallback if ROI is tiny or almost fully masked
  if (candidates.length === 0) {
    runDirectionalEdgeLock(roi, sharpness);
    return;
  }

  // Cap candidate list to at most ~220 evenly distributed patches for real-time speed
  let activeCandidates = candidates;
  if (candidates.length > 220) {
    activeCandidates = [];
    const step = candidates.length / 220;
    for (let i = 0; i < 220; i++) {
      activeCandidates.push(candidates[Math.floor(i * step)]);
    }
  }

  // Confidence map: 1.0 for clean pixels, 0.0 for masked
  const confidence = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    confidence[i] = known[i];
  }

  // Maintain incremental frontier list instead of rescanning entire mask every step
  const inFrontier = new Uint8Array(w * h);
  let frontier: number[] = [];

  const maybePushFrontier = (idx: number) => {
    if (known[idx] === 1 || inFrontier[idx] === 1) return;
    const x = idx % w;
    const y = (idx / w) | 0;
    if (x < maskX0 || x >= maskX1 || y < maskY0 || y >= maskY1) return;
    const hasKnownNeighbor =
      (x > 0 && known[idx - 1] === 1) ||
      (x < w - 1 && known[idx + 1] === 1) ||
      (y > 0 && known[idx - w] === 1) ||
      (y < h - 1 && known[idx + w] === 1);
    if (hasKnownNeighbor) {
      inFrontier[idx] = 1;
      frontier.push(idx);
    }
  };

  // Seed initial perimeter of mask
  for (let x = maskX0; x < maskX1; x++) {
    maybePushFrontier(maskY0 * w + x);
    maybePushFrontier((maskY1 - 1) * w + x);
  }
  for (let y = maskY0 + 1; y < maskY1 - 1; y++) {
    maybePushFrontier(y * w + maskX0);
    maybePushFrontier(y * w + (maskX1 - 1));
  }

  let remaining = maskW * maskH;
  const maxIterations = remaining + 16;
  let iter = 0;

  while (remaining > 0 && frontier.length > 0 && iter < maxIterations) {
    iter++;

    let bestIdx = -1;
    let bestPriority = -1;
    const nextFrontier: number[] = [];

    for (let f = 0; f < frontier.length; f++) {
      const idx = frontier[f];
      if (known[idx] === 1) {
        inFrontier[idx] = 0;
        continue;
      }
      nextFrontier.push(idx);

      const x = idx % w;
      const y = (idx / w) | 0;

      let confSum = 0;
      let count = 0;
      let maxIso = 0;

      for (let dy = -pRad; dy <= pRad; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        const nrow = ny * w;
        for (let dx = -pRad; dx <= pRad; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const nidx = nrow + nx;
          count++;
          if (known[nidx] === 1) {
            confSum += confidence[nidx];
            if (mag[nidx] > maxIso) {
              maxIso = mag[nidx];
            }
          }
        }
      }

      const cTerm = count > 0 ? confSum / count : 0;
      const dTerm = 0.1 + maxIso / 255;
      const priority = cTerm * dTerm;

      if (priority > bestPriority) {
        bestPriority = priority;
        bestIdx = idx;
      }
    }

    frontier = nextFrontier;
    if (bestIdx === -1) break;

    const px = bestIdx % w;
    const py = (bestIdx / w) | 0;

    // Collect known offsets in target patch
    const knownOffsets: number[] = [];
    const knownChannelWeights: number[] = [];
    for (let dy = -pRad; dy <= pRad; dy++) {
      const ny = py + dy;
      if (ny < 0 || ny >= h) continue;
      for (let dx = -pRad; dx <= pRad; dx++) {
        const nx = px + dx;
        if (nx < 0 || nx >= w) continue;
        const nidx = ny * w + nx;
        if (known[nidx] === 1) {
          knownOffsets.push(dy * w + dx);
          const dist2 = dx * dx + dy * dy;
          knownChannelWeights.push(dist2 <= 2 ? 1.5 : 1.0);
        }
      }
    }

    // Coarse search across clean candidates
    let bestCand = activeCandidates[0];
    let bestErr = Infinity;

    for (let c = 0; c < activeCandidates.length; c++) {
      const cIdx = activeCandidates[c];
      let err = 0;
      for (let k = 0; k < knownOffsets.length; k++) {
        const off = knownOffsets[k];
        const t3 = (bestIdx + off) * 3;
        const s3 = (cIdx + off) * 3;
        const dr = rgb[t3] - rgb[s3];
        const dg = rgb[t3 + 1] - rgb[s3 + 1];
        const db = rgb[t3 + 2] - rgb[s3 + 2];
        err += (dr * dr + dg * dg + db * db) * knownChannelWeights[k];
        if (err >= bestErr) break;
      }
      if (err < bestErr) {
        bestErr = err;
        bestCand = cIdx;
      }
    }

    // Local 1px refinement around best candidate
    const bx = bestCand % w;
    const by = (bestCand / w) | 0;
    for (let ry = -2; ry <= 2; ry++) {
      const cy = by + ry;
      if (cy < pRad + 1 || cy >= h - pRad - 1) continue;
      for (let rx = -2; rx <= 2; rx++) {
        if (rx === 0 && ry === 0) continue;
        const cx = bx + rx;
        if (cx < pRad + 1 || cx >= w - pRad - 1) continue;
        const cIdx = cy * w + cx;
        let allClean = true;
        for (let dy = -pRad; dy <= pRad && allClean; dy++) {
          const row = (cy + dy) * w;
          for (let dx = -pRad; dx <= pRad; dx++) {
            if (origClean[row + cx + dx] === 0) {
              allClean = false;
              break;
            }
          }
        }
        if (!allClean) continue;

        let err = 0;
        for (let k = 0; k < knownOffsets.length; k++) {
          const off = knownOffsets[k];
          const t3 = (bestIdx + off) * 3;
          const s3 = (cIdx + off) * 3;
          const dr = rgb[t3] - rgb[s3];
          const dg = rgb[t3 + 1] - rgb[s3 + 1];
          const db = rgb[t3 + 2] - rgb[s3 + 2];
          err += (dr * dr + dg * dg + db * db) * knownChannelWeights[k];
          if (err >= bestErr) break;
        }
        if (err < bestErr) {
          bestErr = err;
          bestCand = cIdx;
        }
      }
    }

    // Copy crisp pixels from bestCand patch into unknown pixels of target patch
    const candConfidence = bestPriority > 0 ? Math.min(0.98, bestPriority) : 0.8;
    for (let dy = -pRad; dy <= pRad; dy++) {
      const ny = py + dy;
      if (ny < maskY0 || ny >= maskY1) continue;
      for (let dx = -pRad; dx <= pRad; dx++) {
        const nx = px + dx;
        if (nx < maskX0 || nx >= maskX1) continue;
        const tIdx = ny * w + nx;
        if (known[tIdx] === 1) continue;

        const sIdx = bestCand + dy * w + dx;
        const t3 = tIdx * 3;
        const s3 = sIdx * 3;
        rgb[t3] = rgb[s3];
        rgb[t3 + 1] = rgb[s3 + 1];
        rgb[t3 + 2] = rgb[s3 + 2];
        known[tIdx] = 1;
        inFrontier[tIdx] = 0;
        confidence[tIdx] = candConfidence;
        gx[tIdx] = gx[sIdx];
        gy[tIdx] = gy[sIdx];
        mag[tIdx] = mag[sIdx];
        remaining--;
      }
    }

    // Push newly adjacent unknown pixels around the filled patch to frontier
    for (let dy = -pRad - 1; dy <= pRad + 1; dy++) {
      const ny = py + dy;
      if (ny < maskY0 || ny >= maskY1) continue;
      for (let dx = -pRad - 1; dx <= pRad + 1; dx++) {
        const nx = px + dx;
        if (nx < maskX0 || nx >= maskX1) continue;
        maybePushFrontier(ny * w + nx);
      }
    }
  }

  // Tight 1px perimeter seam polish + optional micro-sharpening
  polishSeamAndCrispness(roi, sharpness);
}

/**
 * Mode 2: Semi-Transparent Alpha Matte Inversion
 * Separates semi-transparent watermark overlays from real underlying pixels
 * without blurring the underlying texture.
 */
function runAlphaMatteRemoval(
  roi: ReturnType<typeof extractRoi>,
  alphaStrength: number,
  sharpness: number
) {
  const { roiW: w, roiH: h, maskX0, maskY0, maskX1, maskY1, rgb, known } = roi;

  // Step 1: Build a smooth background reference inside the mask via directional edge-lock
  const bgRef = new Uint8Array(rgb);
  const bgRoi = { ...roi, rgb: bgRef, known: new Uint8Array(known) };
  runDirectionalEdgeLock(bgRoi, 20);

  const maskW = maskX1 - maskX0;
  const maskH = maskY1 - maskY0;

  // Estimate dominant watermark tint (usually white/bright or dark) relative to local background
  let sumDiffR = 0;
  let sumDiffG = 0;
  let sumDiffB = 0;
  let strongCount = 0;

  for (let y = maskY0; y < maskY1; y++) {
    for (let x = maskX0; x < maskX1; x++) {
      const i3 = (y * w + x) * 3;
      const dr = rgb[i3] - bgRef[i3];
      const dg = rgb[i3 + 1] - bgRef[i3 + 1];
      const db = rgb[i3 + 2] - bgRef[i3 + 2];
      const dist = Math.abs(dr) + Math.abs(dg) + Math.abs(db);
      if (dist > 36) {
        sumDiffR += dr;
        sumDiffG += dg;
        sumDiffB += db;
        strongCount++;
      }
    }
  }

  const isLightLogo =
    strongCount > 0 ? sumDiffR + sumDiffG + sumDiffB >= 0 : true;
  const wmR = isLightLogo ? 255 : 0;
  const wmG = isLightLogo ? 255 : 0;
  const wmB = isLightLogo ? 255 : 0;

  const baseAlpha = clampInt(alphaStrength, 10, 90) / 100;

  // Classify each pixel inside mask:
  // - Background pixel (matches surrounding smooth prediction) -> keep untouched!
  // - Semi-transparent stroke -> algebraically invert alpha matte to keep real detail!
  // - Nearly opaque stroke -> mark unknown for sharp exemplar texture synthesis!
  const maskUnknown = new Uint8Array(w * h);
  maskUnknown.fill(1);
  let opaqueCount = 0;

  for (let y = maskY0; y < maskY1; y++) {
    for (let x = maskX0; x < maskX1; x++) {
      const idx = y * w + x;
      const i3 = idx * 3;
      const obsR = rgb[i3];
      const obsG = rgb[i3 + 1];
      const obsB = rgb[i3 + 2];

      const refR = bgRef[i3];
      const refG = bgRef[i3 + 1];
      const refB = bgRef[i3 + 2];

      const delta =
        (Math.abs(obsR - refR) +
          Math.abs(obsG - refG) +
          Math.abs(obsB - refB)) /
        3;

      if (delta < 12) {
        // Original clean pixel under box padding -> leave completely untouched!
        continue;
      }

      // Estimate per-pixel alpha
      const estAlphaR =
        Math.abs(wmR - refR) > 16 ? (obsR - refR) / (wmR - refR) : 0;
      const estAlphaG =
        Math.abs(wmG - refG) > 16 ? (obsG - refG) / (wmG - refG) : 0;
      const estAlphaB =
        Math.abs(wmB - refB) > 16 ? (obsB - refB) / (wmB - refB) : 0;

      const estAlpha = Math.max(
        0,
        Math.min(0.95, (estAlphaR + estAlphaG + estAlphaB) / 3)
      );
      const alpha = Math.min(0.88, estAlpha * 0.65 + baseAlpha * 0.35);

      if (alpha > 0.76) {
        // Too opaque to recover reliably by subtraction alone -> patch synthesis
        maskUnknown[idx] = 0;
        opaqueCount++;
      } else {
        // Recover true pixel behind semi-transparent watermark
        const inv = 1 / Math.max(0.18, 1 - alpha);
        rgb[i3] = clampByte((obsR - alpha * wmR) * inv);
        rgb[i3 + 1] = clampByte((obsG - alpha * wmG) * inv);
        rgb[i3 + 2] = clampByte((obsB - alpha * wmB) * inv);
      }
    }
  }

  // Fill any nearly-opaque stroke pixels with sharp exemplar synthesis
  if (opaqueCount > 0 && opaqueCount < maskW * maskH) {
    const subRoi = { ...roi, known: maskUnknown };
    runSharpTextureSynthesis(subRoi, sharpness);
  } else if (opaqueCount >= maskW * maskH) {
    runSharpTextureSynthesis(roi, sharpness);
  } else {
    polishSeamAndCrispness(roi, sharpness);
  }
}

/**
 * Mode 3: Directional Edge-Lock Interpolation + High-Frequency Grain Injection
 * Fast reconstruction along dominant boundary gradients without muddy averaging.
 */
function runDirectionalEdgeLock(
  roi: ReturnType<typeof extractRoi>,
  sharpness: number
) {
  const { roiW: w, roiH: h, maskX0, maskY0, maskX1, maskY1, rgb, known } = roi;

  // Measure horizontal vs vertical vs diagonal edge continuity on clean perimeter
  let horizDiff = 0;
  let vertDiff = 0;

  for (let x = maskX0; x < maskX1; x++) {
    if (maskY0 > 1 && maskY1 < h - 1) {
      const top3 = ((maskY0 - 1) * w + x) * 3;
      const bot3 = (maskY1 * w + x) * 3;
      vertDiff +=
        Math.abs(rgb[top3] - rgb[bot3]) +
        Math.abs(rgb[top3 + 1] - rgb[bot3 + 1]) +
        Math.abs(rgb[top3 + 2] - rgb[bot3 + 2]);
    }
  }

  for (let y = maskY0; y < maskY1; y++) {
    if (maskX0 > 1 && maskX1 < w - 1) {
      const left3 = (y * w + (maskX0 - 1)) * 3;
      const right3 = (y * w + maskX1) * 3;
      horizDiff +=
        Math.abs(rgb[left3] - rgb[right3]) +
        Math.abs(rgb[left3 + 1] - rgb[right3 + 1]) +
        Math.abs(rgb[left3 + 2] - rgb[right3 + 2]);
    }
  }

  const mw = Math.max(1, maskX1 - maskX0);
  const mh = Math.max(1, maskY1 - maskY0);
  const avgVertDiff = vertDiff / mw;
  const avgHorizDiff = horizDiff / mh;

  // Weight toward the axis with strongest continuity (smallest boundary jump)
  const wV = 1 / (avgVertDiff + 12);
  const wH = 1 / (avgHorizDiff + 12);
  const wSum = wV + wH;
  const vBias = wV / wSum;
  const hBias = wH / wSum;

  // Sample clean grain ring immediately outside the mask to inject matching micro-texture
  const ringOffsets: number[] = [];
  for (let x = maskX0; x < maskX1; x++) {
    if (maskY0 > 2) ringOffsets.push((maskY0 - 2) * w + x);
    if (maskY1 + 1 < h) ringOffsets.push((maskY1 + 1) * w + x);
  }

  for (let y = maskY0; y < maskY1; y++) {
    const ty = (y - maskY0 + 1) / (mh + 1);
    const topIdx = Math.max(0, maskY0 - 1);
    const botIdx = Math.min(h - 1, maskY1);

    for (let x = maskX0; x < maskX1; x++) {
      const idx = y * w + x;
      if (known[idx] === 1) continue;

      const tx = (x - maskX0 + 1) / (mw + 1);
      const leftIdx = Math.max(0, maskX0 - 1);
      const rightIdx = Math.min(w - 1, maskX1);

      const t3 = (topIdx * w + x) * 3;
      const b3 = (botIdx * w + x) * 3;
      const l3 = (y * w + leftIdx) * 3;
      const r3 = (y * w + rightIdx) * 3;

      const i3 = idx * 3;
      for (let c = 0; c < 3; c++) {
        const vVal = rgb[t3 + c] * (1 - ty) + rgb[b3 + c] * ty;
        const hVal = rgb[l3 + c] * (1 - tx) + rgb[r3 + c] * tx;
        let val = vVal * vBias + hVal * hBias;

        // Deterministic micro-grain transfer from clean surround so gradients stay natural
        if (ringOffsets.length > 4) {
          const rIdx = ringOffsets[(x * 7 + y * 13) % ringOffsets.length];
          const r3p = rIdx * 3;
          const n3p = Math.max(0, rIdx - 1) * 3;
          const grain = (rgb[r3p + c] - rgb[n3p + c]) * 0.35;
          val += grain;
        }
        rgb[i3 + c] = clampByte(val);
      }
      known[idx] = 1;
    }
  }

  polishSeamAndCrispness(roi, sharpness);
}

/**
 * Polishes only the 1px outer seam and applies adaptive unsharp crispness
 * inside the reconstructed region so it matches surrounding camera sharpness.
 */
function polishSeamAndCrispness(
  roi: ReturnType<typeof extractRoi>,
  sharpness: number
) {
  const { roiW: w, roiH: h, maskX0, maskY0, maskX1, maskY1, rgb } = roi;

  // 1px seam blend strictly on the mask perimeter
  const copy = new Uint8Array(rgb);
  for (let y = maskY0; y < maskY1; y++) {
    for (let x = maskX0; x < maskX1; x++) {
      const isEdge =
        x === maskX0 || x === maskX1 - 1 || y === maskY0 || y === maskY1 - 1;
      if (!isEdge) continue;

      const idx3 = (y * w + x) * 3;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let cnt = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const n3 = (ny * w + nx) * 3;
          sr += copy[n3];
          sg += copy[n3 + 1];
          sb += copy[n3 + 2];
          cnt++;
        }
      }
      if (cnt > 0) {
        rgb[idx3] = clampByte(copy[idx3] * 0.65 + (sr / cnt) * 0.35);
        rgb[idx3 + 1] = clampByte(copy[idx3 + 1] * 0.65 + (sg / cnt) * 0.35);
        rgb[idx3 + 2] = clampByte(copy[idx3 + 2] * 0.65 + (sb / cnt) * 0.35);
      }
    }
  }

  // Adaptive unsharp mask inside the filled box to preserve crispness
  const amount = clampInt(sharpness, 0, 100) / 140; // max ~0.71
  if (amount <= 0.02) return;

  const preSharp = new Uint8Array(rgb);
  for (let y = Math.max(1, maskY0); y < Math.min(h - 1, maskY1); y++) {
    for (let x = Math.max(1, maskX0); x < Math.min(w - 1, maskX1); x++) {
      const i3 = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) {
        const blur =
          (preSharp[((y - 1) * w + x) * 3 + c] +
            preSharp[((y + 1) * w + x) * 3 + c] +
            preSharp[(y * w + x - 1) * 3 + c] +
            preSharp[(y * w + x + 1) * 3 + c] +
            preSharp[i3 + c] * 2) /
          6;
        const sharpened = preSharp[i3 + c] + amount * (preSharp[i3 + c] - blur);
        rgb[i3 + c] = clampByte(sharpened);
      }
    }
  }
}

/**
 * Attempts temporal clean-plate recovery using neighboring frames when camera/subject moves.
 * Returns number of pixels recovered temporally; remaining pixels are filled spatially.
 */
function tryTemporalCleanPlate(
  roi: ReturnType<typeof extractRoi>,
  neighborFrames: BufferView[],
  rx: number,
  ry: number,
  rw: number,
  rh: number
): boolean {
  if (neighborFrames.length === 0) return false;

  const { x0, y0, roiW, roiH, maskX0, maskY0, maskX1, maskY1, rgb, known } = roi;

  // Check if background actually moved relative to current frame by testing clean border ring
  for (const nb of neighborFrames) {
    // Search small local motion vectors (dx, dy) that align the clean surround
    let bestDx = 0;
    let bestDy = 0;
    let bestBorderErr = Infinity;

    for (let dy = -16; dy <= 16; dy += 4) {
      for (let dx = -16; dx <= 16; dx += 4) {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) continue; // need enough shift to uncover logo
        let err = 0;
        let samples = 0;

        // Sample clean ring points outside mask
        for (let y = 4; y < roiH - 4; y += 6) {
          for (let x = 4; x < roiW - 4; x += 6) {
            if (x >= maskX0 && x < maskX1 && y >= maskY0 && y < maskY1) continue;
            const sy = y0 + y + dy;
            const sx = x0 + x + dx;
            if (sx < 0 || sx >= nb.width || sy < 0 || sy >= nb.height) continue;
            const c3 = (y * roiW + x) * 3;
            const nIdx = (sy * nb.width + sx) * nb.channels;
            err +=
              Math.abs(rgb[c3] - nb.data[nIdx]) +
              Math.abs(rgb[c3 + 1] - nb.data[nIdx + 1]) +
              Math.abs(rgb[c3 + 2] - nb.data[nIdx + 2]);
            samples++;
          }
        }

        if (samples > 10) {
          const avgErr = err / (samples * 3);
          if (avgErr < bestBorderErr) {
            bestBorderErr = avgErr;
            bestDx = dx;
            bestDy = dy;
          }
        }
      }
    }

    // If clean surround aligns tightly (< 10 luma error) with a spatial shift,
    // recover uncovered real background pixels from the neighbor frame!
    if (bestBorderErr < 10.5) {
      let recoveredAny = false;
      for (let y = maskY0; y < maskY1; y++) {
        for (let x = maskX0; x < maskX1; x++) {
          const idx = y * roiW + x;
          if (known[idx] === 1) continue;
          const sx = x0 + x + bestDx;
          const sy = y0 + y + bestDy;
          // Ensure source pixel in neighbor frame is NOT inside the watermark box itself
          const inNeighborMask =
            sx >= rx && sx < rx + rw && sy >= ry && sy < ry + rh;
          if (
            !inNeighborMask &&
            sx >= 0 &&
            sx < nb.width &&
            sy >= 0 &&
            sy < nb.height
          ) {
            const c3 = idx * 3;
            const nIdx = (sy * nb.width + sx) * nb.channels;
            rgb[c3] = nb.data[nIdx];
            rgb[c3 + 1] = nb.data[nIdx + 1];
            rgb[c3 + 2] = nb.data[nIdx + 2];
            known[idx] = 1;
            recoveredAny = true;
          }
        }
      }
      if (recoveredAny) {
        // Check if all pixels in mask are now known
        let allKnown = true;
        for (let y = maskY0; y < maskY1 && allKnown; y++) {
          for (let x = maskX0; x < maskX1; x++) {
            if (known[y * roiW + x] === 0) {
              allKnown = false;
              break;
            }
          }
        }
        if (allKnown) return true;
      }
    }
  }

  return false;
}

/**
 * Main entry point: removes one or more watermark regions cleanly without blur/smudge.
 */
export function removeWatermarksFromFrame(
  frame: BufferView,
  regions: WatermarkRegion[],
  neighborFrames: BufferView[] = []
): void {
  for (const reg of regions) {
    const rx = clampInt(Math.round(reg.x), 0, frame.width - 1);
    const ry = clampInt(Math.round(reg.y), 0, frame.height - 1);
    const rw = clampInt(Math.round(reg.width), 2, frame.width - rx);
    const rh = clampInt(Math.round(reg.height), 2, frame.height - ry);
    if (rw < 2 || rh < 2) continue;

    const pad = clampInt(reg.searchRadius || 36, 16, 64);
    const roi = extractRoi(frame, rx, ry, rw, rh, pad);

    if (reg.brushStrokes && reg.brushStrokes.length > 0) {
      const { x0, y0, roiW, roiH, known } = roi;
      for (const stroke of reg.brushStrokes) {
        const radius = stroke.radius || 16;
        const pts = stroke.points;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          const cx = p.x - x0;
          const cy = p.y - y0;
          const rSq = radius * radius;
          const minX = Math.max(0, Math.floor(cx - radius));
          const maxX = Math.min(roiW - 1, Math.ceil(cx + radius));
          const minY = Math.max(0, Math.floor(cy - radius));
          const maxY = Math.min(roiH - 1, Math.ceil(cy + radius));

          for (let y = minY; y <= maxY; y++) {
            const dy = y - cy;
            const row = y * roiW;
            for (let x = minX; x <= maxX; x++) {
              const dx = x - cx;
              if (dx * dx + dy * dy <= rSq) {
                known[row + x] = 0;
              }
            }
          }
        }
      }
    }

    if (reg.mode === 'alpha-matte') {
      runAlphaMatteRemoval(roi, reg.alphaStrength ?? 45, reg.sharpness ?? 65);
    } else if (reg.mode === 'edge-lock') {
      const fullyTemporal = tryTemporalCleanPlate(
        roi,
        neighborFrames,
        rx,
        ry,
        rw,
        rh
      );
      if (!fullyTemporal) {
        runDirectionalEdgeLock(roi, reg.sharpness ?? 65);
      } else {
        polishSeamAndCrispness(roi, reg.sharpness ?? 40);
      }
    } else {
      // 'sharp-texture' (default): temporal clean-plate first, then sharp exemplar patch synthesis
      const fullyTemporal = tryTemporalCleanPlate(
        roi,
        neighborFrames,
        rx,
        ry,
        rw,
        rh
      );
      if (!fullyTemporal) {
        runSharpTextureSynthesis(roi, reg.sharpness ?? 65);
      } else {
        polishSeamAndCrispness(roi, reg.sharpness ?? 40);
      }
    }

    writeBackRoi(frame, roi);
  }
}
