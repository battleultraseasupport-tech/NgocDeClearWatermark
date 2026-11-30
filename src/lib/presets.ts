import type {
  AspectPresetId,
  CropRect,
  ResolutionPresetId,
} from '../types/video.ts';

export interface AspectPreset {
  id: AspectPresetId;
  label: string;
  sublabel: string;
  ratio: number | null; // width / height, null for original or free
}

export const ASPECT_PRESETS: AspectPreset[] = [
  { id: 'original', label: 'Tỷ lệ gốc', sublabel: 'Mặc định', ratio: null },
  { id: 'tiktok', label: 'TikTok · Reels', sublabel: '9:16', ratio: 9 / 16 },
  { id: 'youtube', label: 'YouTube · TV', sublabel: '16:9', ratio: 16 / 9 },
  { id: 'square', label: 'Vuông · Feed', sublabel: '1:1', ratio: 1 },
  { id: 'portrait45', label: 'Dọc Instagram', sublabel: '4:5', ratio: 4 / 5 },
  { id: 'cinema', label: 'Điện ảnh', sublabel: '21:9', ratio: 21 / 9 },
  { id: 'free', label: 'Tự do', sublabel: 'Tùy chỉnh', ratio: null },
];

export interface ResolutionPreset {
  id: ResolutionPresetId;
  label: string;
  shortSide: number | null;
}

export const RESOLUTION_PRESETS: ResolutionPreset[] = [
  { id: 'source', label: 'Theo khung cắt', shortSide: null },
  { id: '480p', label: '480p', shortSide: 480 },
  { id: '720p', label: '720p HD', shortSide: 720 },
  { id: '1080p', label: '1080p FHD', shortSide: 1080 },
  { id: '1440p', label: '1440p 2K', shortSide: 1440 },
  { id: '2160p', label: '2160p 4K', shortSide: 2160 },
  { id: 'custom', label: 'Tùy chỉnh', shortSide: null },
];

export function makeEven(n: number, min = 2): number {
  const rounded = Math.round(n);
  const even = rounded - (rounded % 2);
  return Math.max(min, even);
}

export function computeInitialCropForAspect(
  srcW: number,
  srcH: number,
  ratio: number | null
): CropRect {
  if (!ratio || ratio <= 0) {
    return { x: 0, y: 0, width: srcW, height: srcH };
  }

  const srcRatio = srcW / srcH;
  let width: number;
  let height: number;

  if (srcRatio > ratio) {
    // Source is wider than target -> fit height
    height = srcH;
    width = makeEven(height * ratio);
  } else {
    // Source is taller than target -> fit width
    width = srcW;
    height = makeEven(width / ratio);
  }

  width = Math.min(srcW, width);
  height = Math.min(srcH, height);

  const x = Math.round((srcW - width) / 2);
  const y = Math.round((srcH - height) / 2);

  return { x, y, width, height };
}

export function computeOutputDimensions(
  cropW: number,
  cropH: number,
  presetId: ResolutionPresetId,
  customW: number,
  customH: number
): { width: number; height: number } {
  if (presetId === 'custom') {
    return {
      width: makeEven(Math.max(16, customW)),
      height: makeEven(Math.max(16, customH)),
    };
  }

  const preset = RESOLUTION_PRESETS.find((p) => p.id === presetId);
  if (!preset || preset.shortSide === null) {
    return {
      width: makeEven(Math.max(16, cropW)),
      height: makeEven(Math.max(16, cropH)),
    };
  }

  const shortSide = preset.shortSide;
  const aspect = cropW / Math.max(1, cropH);

  if (cropW >= cropH) {
    // Landscape or square: height is short side
    const height = makeEven(shortSide);
    const width = makeEven(height * aspect);
    return { width, height };
  } else {
    // Portrait (e.g. TikTok 9:16): width is short side
    const width = makeEven(shortSide);
    const height = makeEven(width / aspect);
    return { width, height };
  }
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const tenths = Math.floor((seconds % 1) * 10);
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}
