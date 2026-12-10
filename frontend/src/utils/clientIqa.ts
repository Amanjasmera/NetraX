import type { IqaResult, QualityStatus } from "../types";

export interface ClientIqaThresholds {
  maxDimension: number;
  maskThreshold: number;
  maskErosionRatio: number;
  blurThreshold: number;
  darkThreshold: number;
  glarePixelThreshold: number;
  glarePercentThreshold: number;
  maxBrightness: number;
  minForegroundRatio: number;
}

const DEFAULT_THRESHOLDS: ClientIqaThresholds = {
  maxDimension: 640,
  maskThreshold: 15,
  maskErosionRatio: 0.03,
  blurThreshold: 80.0,
  darkThreshold: 60.0,
  glarePixelThreshold: 252,
  glarePercentThreshold: 8.0,
  maxBrightness: 235.0,
  minForegroundRatio: 0.05,
};

function computeContrastStd(
  gray: Uint8Array,
  mask: Uint8Array,
  meanGray: number,
  fgCount: number
): number {
  if (fgCount <= 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < gray.length; i++) {
    if (mask[i]) {
      const diff = gray[i] - meanGray;
      sumSq += diff * diff;
    }
  }
  return Math.sqrt(sumSq / fgCount);
}

/**
 * Separable box erosion with radius r across a 0/1 mask buffer.
 * Removes the bright aperture ring separating black corners from the circular fundus
 * so the border step does not inflate the Laplacian variance on blurry photos.
 */
function erodeMask(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return mask;
  const total = width * height;
  const horiz = new Uint8Array(total);
  const out = new Uint8Array(total);
  const win = 2 * radius + 1;

  // Horizontal pass using sliding zero count per row
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let ones = 0;
    for (let x = 0; x < Math.min(win, width); x++) {
      ones += mask[rowOff + x];
    }
    for (let x = 0; x < width; x++) {
      if (x - radius >= 0 && x + radius < width) {
        if (ones === win) horiz[rowOff + x] = 1;
      }
      const leftIdx = x - radius;
      const rightIdx = x + radius + 1;
      if (leftIdx >= 0) ones -= mask[rowOff + leftIdx];
      if (rightIdx < width) ones += mask[rowOff + rightIdx];
    }
  }

  // Vertical pass using sliding zero count per column
  for (let x = 0; x < width; x++) {
    let ones = 0;
    for (let y = 0; y < Math.min(win, height); y++) {
      ones += horiz[y * width + x];
    }
    for (let y = 0; y < height; y++) {
      if (y - radius >= 0 && y + radius < height) {
        if (ones === win) out[y * width + x] = 1;
      }
      const topIdx = y - radius;
      const botIdx = y + radius + 1;
      if (topIdx >= 0) ones -= horiz[topIdx * width + x];
      if (botIdx < height) ones += horiz[botIdx * width + x];
    }
  }

  return out;
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image in browser."));
    };
    img.src = url;
  });
}

function clamp01(val: number): number {
  return Math.max(0, Math.min(1, val));
}

function computeQualityScore(
  meanV: number,
  glarePct: number,
  blurScore: number,
  thresholds: ClientIqaThresholds,
  passed: boolean
): number {
  let illumSub = 1.0;
  if (meanV < thresholds.darkThreshold) {
    illumSub = clamp01(meanV / Math.max(thresholds.darkThreshold, 1));
  } else if (meanV < 90) {
    illumSub = clamp01(0.75 + 0.25 * ((meanV - thresholds.darkThreshold) / (90 - thresholds.darkThreshold)));
  } else if (meanV > thresholds.maxBrightness) {
    illumSub = clamp01(1.0 - (meanV - thresholds.maxBrightness) / 20.0);
  } else if (meanV > 195) {
    illumSub = clamp01(1.0 - 0.25 * ((meanV - 195) / Math.max(thresholds.maxBrightness - 195, 1)));
  }

  const glareSub = clamp01(1.0 - glarePct / Math.max(thresholds.glarePercentThreshold * 2.0, 1.0));
  const blurSub = clamp01(blurScore / Math.max(thresholds.blurThreshold * 2.5, 1.0));
  let score = 0.45 * blurSub + 0.35 * illumSub + 0.2 * glareSub;
  if (!passed) {
    score = Math.min(score, 0.48);
  }
  return Number(clamp01(score).toFixed(3));
}

/**
 * Runs an instant (<50ms) zero-backend-RAM circular fundus Image Quality Gate
 * directly on an HTML5 Canvas using the exact backend quality_gate.py status contract.
 */
export async function runClientFundusIqa(
  file: File,
  overrides: Partial<ClientIqaThresholds> = {}
): Promise<IqaResult> {
  const cfg: ClientIqaThresholds = { ...DEFAULT_THRESHOLDS, ...overrides };
  const img = await loadImageFromFile(file);

  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  if (!naturalW || !naturalH) {
    throw new Error("Empty or unreadable image dimensions.");
  }

  const longest = Math.max(naturalW, naturalH);
  const scale = longest > cfg.maxDimension ? cfg.maxDimension / longest : 1.0;
  const width = Math.max(32, Math.round(naturalW * scale));
  const height = Math.max(32, Math.round(naturalH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("2D canvas context unavailable.");
  }
  ctx.drawImage(img, 0, 0, width, height);

  const { data } = ctx.getImageData(0, 0, width, height);
  const totalPixels = width * height;
  const gray = new Uint8Array(totalPixels);
  const vChannel = new Uint8Array(totalPixels);
  const fgMask = new Uint8Array(totalPixels);

  let fgCount = 0;
  let sumV = 0;
  let sumGray = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let glareCount = 0;

  for (let i = 0; i < totalPixels; i++) {
    const off = i * 4;
    const r = data[off];
    const g = data[off + 1];
    const b = data[off + 2];

    const yGray = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    const vVal = r > g ? (r > b ? r : b) : g > b ? g : b;

    gray[i] = yGray;
    vChannel[i] = vVal;

    if (yGray > cfg.maskThreshold || vVal > cfg.maskThreshold) {
      fgMask[i] = 1;
      fgCount++;
      sumV += vVal;
      sumGray += yGray;
      sumR += r;
      sumG += g;
      sumB += b;
      if (vVal >= cfg.glarePixelThreshold) {
        glareCount++;
      }
    }
  }

  // Release canvas memory immediately
  canvas.width = 0;
  canvas.height = 0;

  const fovScore = Number((fgCount / totalPixels).toFixed(3));
  if (fgCount < totalPixels * cfg.minForegroundRatio) {
    return {
      passed: false,
      status: "RETAKE_DARK",
      score: 0.05,
      reason: "Image is dark or blank (no retinal disc detected). Increase illumination and recenter.",
      error_codes: ["UNDEREXPOSED_DARK"],
      blur_score: 0,
      illumination_score: 0,
      contrast_score: 0,
      fov_score: fovScore,
      glare_pct: 0,
      feedback: "Image is dark or blank. Check camera alignment and illumination.",
      recapture_instructions: "Re-center the pupil in the viewfinder and increase fundus illumination before capturing.",
    };
  }

  const meanV = sumV / fgCount;
  const meanGray = sumGray / fgCount;
  const meanR = sumR / fgCount;
  const meanG = sumG / fgCount;
  const meanB = sumB / fgCount;
  const glarePct = (glareCount / fgCount) * 100.0;
  const contrastStd = computeContrastStd(gray, fgMask, meanGray, fgCount);

  // Chromatic blue guard for obviously non-retinal imagery
  if (meanB > meanR * 1.15 && meanB > 40.0 && meanB > meanG * 0.95) {
    return {
      passed: false,
      status: "RETAKE_BLUR",
      score: 0.1,
      reason: "Uploaded photo does not match retinal fundus color characteristics. Upload a valid retinal image.",
      error_codes: ["NON_RETINAL_IMAGE"],
      blur_score: 0,
      illumination_score: Number(meanV.toFixed(1)),
      contrast_score: Number(contrastStd.toFixed(1)),
      fov_score: fovScore,
      glare_pct: Number(glarePct.toFixed(2)),
      feedback: "Non-retinal color profile detected. Please upload a valid retinal fundus photograph.",
      recapture_instructions: "Capture or upload a true posterior-pole retinal fundus photograph.",
    };
  }

  // Erode mask border so circular fundus edge does not bias Laplacian blur check
  const erosionRadius = Math.max(1, Math.round(Math.min(width, height) * cfg.maskErosionRatio));
  const eroded = erodeMask(fgMask, width, height, erosionRadius);
  let lapCount = 0;
  let lapSum = 0;
  let lapSqSum = 0;

  for (let y = 1; y < height - 1; y++) {
    const rowOff = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = rowOff + x;
      if (eroded[idx]) {
        const lap =
          gray[idx - width] +
          gray[idx + width] +
          gray[idx - 1] +
          gray[idx + 1] -
          4 * gray[idx];
        lapSum += lap;
        lapSqSum += lap * lap;
        lapCount++;
      }
    }
  }

  // Fallback to non-eroded interior if foreground is small
  if (lapCount < 64) {
    lapCount = 0;
    lapSum = 0;
    lapSqSum = 0;
    for (let y = 1; y < height - 1; y++) {
      const rowOff = y * width;
      for (let x = 1; x < width - 1; x++) {
        const idx = rowOff + x;
        if (fgMask[idx]) {
          const lap =
            gray[idx - width] +
            gray[idx + width] +
            gray[idx - 1] +
            gray[idx + 1] -
            4 * gray[idx];
          lapSum += lap;
          lapSqSum += lap * lap;
          lapCount++;
        }
      }
    }
  }

  const lapMean = lapCount > 0 ? lapSum / lapCount : 0;
  const blurScore = lapCount > 0 ? Math.max(0, lapSqSum / lapCount - lapMean * lapMean) : 0;

  let status: QualityStatus = "PASS";
  let passed = true;
  const errorCodes: string[] = [];
  let reason = "Image quality meets diagnostic standards.";
  let instructions = "";

  if (meanV < cfg.darkThreshold) {
    status = "RETAKE_DARK";
    passed = false;
    errorCodes.push("UNDEREXPOSED_DARK");
    reason = `Too Dark / Underexposed (brightness ${meanV.toFixed(1)} < ${cfg.darkThreshold}).`;
    instructions = "Increase flash/illumination setting or dim ambient room light, then retake.";
  } else if (glarePct > cfg.glarePercentThreshold || meanV > cfg.maxBrightness) {
    status = "RETAKE_GLARE";
    passed = false;
    errorCodes.push("OVEREXPOSED_GLARE");
    reason = `Overexposed / Glare detected (${glarePct.toFixed(1)}% saturated pixels, brightness ${meanV.toFixed(1)}).`;
    instructions = "Reduce flash intensity, reposition corneal reflection off-axis, and recapture.";
  } else if (blurScore < cfg.blurThreshold) {
    status = "RETAKE_BLUR";
    passed = false;
    errorCodes.push("BLURRY_IMAGE");
    reason = `Image Blurry / Out of focus (sharpness ${blurScore.toFixed(1)} < ${cfg.blurThreshold}).`;
    instructions = "Ask patient to blink once, steady chin rest, focus on macular vessels, and retake.";
  }

  const score = computeQualityScore(meanV, glarePct, blurScore, cfg, passed);

  return {
    passed,
    status,
    score,
    reason,
    error_codes: errorCodes,
    blur_score: Number(blurScore.toFixed(1)),
    illumination_score: Number(meanV.toFixed(1)),
    contrast_score: Number(contrastStd.toFixed(1)),
    fov_score: fovScore,
    glare_pct: Number(glarePct.toFixed(2)),
    feedback: passed ? "Quality Gate Passed: Clear retinal focus & illumination." : reason,
    recapture_instructions: instructions,
  };
}

