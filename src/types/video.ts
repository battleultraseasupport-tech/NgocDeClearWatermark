export type WatermarkMode = 'sharp-texture' | 'alpha-matte' | 'edge-lock';

export interface BrushStroke {
  id: string;
  points: Array<{ x: number; y: number }>;
  radius: number;
}

export interface WatermarkRegion {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  mode: WatermarkMode;
  sharpness: number; // 0 to 100
  searchRadius: number; // 16 to 64 px
  alphaStrength: number; // 10 to 90 % (used in alpha-matte mode)
  brushStrokes?: BrushStroke[];
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type AspectPresetId =
  | 'original'
  | 'tiktok'
  | 'youtube'
  | 'square'
  | 'portrait45'
  | 'cinema'
  | 'free';

export type ResolutionPresetId =
  | 'source'
  | '480p'
  | '720p'
  | '1080p'
  | '1440p'
  | '2160p'
  | 'custom';

export interface VideoMetadata {
  name: string;
  sizeBytes: number;
  width: number;
  height: number;
  duration: number;
  fps: number;
  mediaType: 'video' | 'image';
}

export interface OutputSettings {
  resolutionPreset: ResolutionPresetId;
  width: number;
  height: number;
  crf: number; // 16 (highest), 19 (balanced), 23 (compact)
  keepAudio: boolean;
}

export interface ProcessJobConfig {
  watermarks: WatermarkRegion[];
  crop: CropRect;
  output: {
    width: number;
    height: number;
    crf: number;
    keepAudio: boolean;
  };
}

export interface ProcessJobStatus {
  id: string;
  status:
    | 'queued'
    | 'probing'
    | 'processing'
    | 'encoding'
    | 'completed'
    | 'error'
    | 'cancelled';
  progress: number;
  currentFrame: number;
  totalFrames: number;
  message: string;
  outputSizeBytes?: number;
  error?: string;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoURL: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VideoArchiveItem {
  id: string;
  ownerId: string;
  title: string;
  sourceWidth: number;
  sourceHeight: number;
  outputWidth: number;
  outputHeight: number;
  aspectPreset: AspectPresetId;
  duration: number;
  fileSizeBytes: number;
  hasExportedFile: boolean;
  archiveFileId: string;
  thumbnailDataUrl: string;
  watermarkCount: number;
  watermarks: WatermarkRegion[];
  crop: CropRect;
  mediaType?: 'video' | 'image';
  createdAt?: { seconds: number; nanoseconds: number } | unknown;
  updatedAt?: { seconds: number; nanoseconds: number } | unknown;
}

