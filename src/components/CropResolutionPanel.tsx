import React from 'react';
import { Lock, RotateCcw, Unlock } from 'lucide-react';
import {
  ASPECT_PRESETS,
  RESOLUTION_PRESETS,
  computeOutputDimensions,
  makeEven,
} from '../lib/presets.ts';
import type {
  AspectPresetId,
  CropRect,
  OutputSettings,
  ResolutionPresetId,
  VideoMetadata,
  WatermarkRegion,
} from '../types/video.ts';

interface CropResolutionPanelProps {
  metadata: VideoMetadata;
  aspectPreset: AspectPresetId;
  onSelectAspect: (presetId: AspectPresetId) => void;
  crop: CropRect;
  onUpdateCrop: (next: CropRect) => void;
  onResetCrop: () => void;
  output: OutputSettings;
  onUpdateOutput: (next: Partial<OutputSettings>) => void;
  customWidth: number;
  customHeight: number;
  lockCustomRatio: boolean;
  onChangeCustomSize: (w: number, h: number) => void;
  onToggleLockCustomRatio: () => void;
  watermarks: WatermarkRegion[];
}

export const CropResolutionPanel: React.FC<CropResolutionPanelProps> = ({
  metadata,
  aspectPreset,
  onSelectAspect,
  crop,
  onUpdateCrop,
  onResetCrop,
  output,
  onUpdateOutput,
  customWidth,
  customHeight,
  lockCustomRatio,
  onChangeCustomSize,
  onToggleLockCustomRatio,
  watermarks,
}) => {
  const srcW = metadata.width;
  const srcH = metadata.height;

  const finalDims = computeOutputDimensions(
    crop.width,
    crop.height,
    output.resolutionPreset,
    customWidth,
    customHeight
  );

  const centerCrop = () => {
    onUpdateCrop({
      ...crop,
      x: Math.round((srcW - crop.width) / 2),
      y: Math.round((srcH - crop.height) / 2),
    });
  };

  const clampCropField = (
    field: 'x' | 'y' | 'width' | 'height',
    raw: number
  ) => {
    if (!Number.isFinite(raw)) return;
    const val = Math.round(raw);
    const activePreset = ASPECT_PRESETS.find((p) => p.id === aspectPreset);
    const lockedRatio =
      aspectPreset === 'original'
        ? srcW / srcH
        : activePreset?.ratio || null;

    if (field === 'x') {
      onUpdateCrop({
        ...crop,
        x: Math.max(0, Math.min(srcW - crop.width, val)),
      });
    } else if (field === 'y') {
      onUpdateCrop({
        ...crop,
        y: Math.max(0, Math.min(srcH - crop.height, val)),
      });
    } else if (field === 'width') {
      const w = Math.max(32, Math.min(srcW - crop.x, val));
      if (lockedRatio) {
        const h = Math.max(32, Math.min(srcH - crop.y, Math.round(w / lockedRatio)));
        onUpdateCrop({
          ...crop,
          width: Math.round(h * lockedRatio),
          height: h,
        });
      } else {
        onUpdateCrop({ ...crop, width: w });
      }
    } else if (field === 'height') {
      const h = Math.max(32, Math.min(srcH - crop.y, val));
      if (lockedRatio) {
        const w = Math.max(32, Math.min(srcW - crop.x, Math.round(h * lockedRatio)));
        onUpdateCrop({
          ...crop,
          width: w,
          height: Math.round(w / lockedRatio),
        });
      } else {
        onUpdateCrop({ ...crop, height: h });
      }
    }
  };

  // Detect watermarks already excluded by cropping
  const excludedWatermarks = watermarks.filter(
    (wm) =>
      wm.x + wm.width <= crop.x ||
      wm.x >= crop.x + crop.width ||
      wm.y + wm.height <= crop.y ||
      wm.y >= crop.y + crop.height
  );

  return (
    <div className="flex flex-col divide-y divide-white/[0.08]">
      {/* Platform Aspect Ratios */}
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Tỷ lệ khung hình
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Chọn khung chuẩn TikTok, YouTube hoặc tự do
            </p>
          </div>
          <button
            type="button"
            onClick={onResetCrop}
            title="Khôi phục toàn khung"
            className="flex items-center gap-1 px-2.5 py-1 text-xs text-slate-300 bg-[#181C24] hover:bg-[#222733] border border-white/[0.08] rounded transition-colors whitespace-nowrap"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Đặt lại</span>
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {ASPECT_PRESETS.map((preset) => {
            const active = aspectPreset === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => onSelectAspect(preset.id)}
                className={`flex items-center justify-between px-3 py-2 rounded-lg border text-left transition-colors ${
                  active
                    ? 'bg-blue-600/20 border-blue-500/50 text-white'
                    : 'bg-[#13161D] border-white/[0.08] text-slate-300 hover:border-white/20'
                }`}
              >
                <span className="text-xs font-medium truncate">
                  {preset.label}
                </span>
                <span className="text-[11px] font-mono text-slate-400 ml-2 shrink-0">
                  {preset.sublabel}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Exact Crop Coordinates */}
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold text-slate-200">
            Vùng cắt khung chính xác (px)
          </h4>
          <button
            type="button"
            onClick={centerCrop}
            className="text-xs text-blue-400 hover:text-blue-300 transition-colors"
          >
            Căn giữa khung
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          {(
            [
              { key: 'x', label: 'Từ trái (X)' },
              { key: 'y', label: 'Từ trên (Y)' },
              { key: 'width', label: 'Rộng cắt (W)' },
              { key: 'height', label: 'Cao cắt (H)' },
            ] as const
          ).map(({ key, label }) => (
            <div key={key} className="space-y-1">
              <label className="block text-[11px] text-slate-400">
                {label}
              </label>
              <input
                type="number"
                value={crop[key]}
                onChange={(e) => clampCropField(key, Number(e.target.value))}
                className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums text-white bg-[#181C24] border border-white/[0.08] rounded-md focus:outline-none focus:border-blue-500"
              />
            </div>
          ))}
        </div>

        {excludedWatermarks.length > 0 && (
          <p className="text-[11px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-md px-2.5 py-2 leading-relaxed">
            {excludedWatermarks.length} vùng watermark nằm ngoài khung cắt và sẽ
            tự động bị loại bỏ khi cắt khung.
          </p>
        )}
      </div>

      {/* Output Resolution Selection */}
      <div className="p-4 space-y-3">
        <div>
          <h4 className="text-xs font-semibold text-slate-200">
            Độ phân giải xuất MP4
          </h4>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Đầu ra thực tế:{' '}
            <span className="font-mono tabular-nums text-white">
              {finalDims.width} × {finalDims.height} px
            </span>
          </p>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {RESOLUTION_PRESETS.map((res) => {
            const active = output.resolutionPreset === res.id;
            return (
              <button
                key={res.id}
                type="button"
                onClick={() =>
                  onUpdateOutput({
                    resolutionPreset: res.id as ResolutionPresetId,
                  })
                }
                className={`px-2 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-600/20 border-blue-500/50 text-white'
                    : 'bg-[#13161D] border-white/[0.08] text-slate-300 hover:border-white/20'
                }`}
              >
                {res.label}
              </button>
            );
          })}
        </div>

        {output.resolutionPreset === 'custom' && (
          <div className="pt-1 space-y-2">
            <div className="flex items-center gap-2">
              <div className="flex-1 space-y-1">
                <label className="block text-[11px] text-slate-400">
                  Rộng (px)
                </label>
                <input
                  type="number"
                  min={16}
                  max={4096}
                  step={2}
                  value={customWidth}
                  onChange={(e) => {
                    const nw = makeEven(Math.max(16, Number(e.target.value) || 16));
                    if (lockCustomRatio) {
                      const ratio = crop.width / Math.max(1, crop.height);
                      onChangeCustomSize(nw, makeEven(nw / ratio));
                    } else {
                      onChangeCustomSize(nw, customHeight);
                    }
                  }}
                  className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums text-white bg-[#181C24] border border-white/[0.08] rounded-md focus:outline-none focus:border-blue-500"
                />
              </div>

              <button
                type="button"
                onClick={onToggleLockCustomRatio}
                title={lockCustomRatio ? 'Đang khóa tỷ lệ' : 'Mở khóa tỷ lệ'}
                className={`mt-5 p-2 rounded-md border transition-colors ${
                  lockCustomRatio
                    ? 'bg-blue-600/20 border-blue-500/40 text-blue-300'
                    : 'bg-[#181C24] border-white/[0.08] text-slate-400'
                }`}
              >
                {lockCustomRatio ? (
                  <Lock className="w-3.5 h-3.5" />
                ) : (
                  <Unlock className="w-3.5 h-3.5" />
                )}
              </button>

              <div className="flex-1 space-y-1">
                <label className="block text-[11px] text-slate-400">
                  Cao (px)
                </label>
                <input
                  type="number"
                  min={16}
                  max={4096}
                  step={2}
                  value={customHeight}
                  onChange={(e) => {
                    const nh = makeEven(Math.max(16, Number(e.target.value) || 16));
                    if (lockCustomRatio) {
                      const ratio = crop.width / Math.max(1, crop.height);
                      onChangeCustomSize(makeEven(nh * ratio), nh);
                    } else {
                      onChangeCustomSize(customWidth, nh);
                    }
                  }}
                  className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums text-white bg-[#181C24] border border-white/[0.08] rounded-md focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Encoding Quality & Audio */}
      <div className="p-4 space-y-3">
        <h4 className="text-xs font-semibold text-slate-200">
          Chất lượng mã hóa &amp; âm thanh
        </h4>
        <div className="grid grid-cols-3 gap-1.5">
          {[
            { crf: 16, label: 'Siêu nét' },
            { crf: 19, label: 'Cân bằng' },
            { crf: 23, label: 'Nhẹ file' },
          ].map((q) => (
            <button
              key={q.crf}
              type="button"
              onClick={() => onUpdateOutput({ crf: q.crf })}
              className={`px-2 py-1.5 text-xs rounded-md border transition-colors ${
                output.crf === q.crf
                  ? 'bg-blue-600/20 border-blue-500/50 text-white'
                  : 'bg-[#13161D] border-white/[0.08] text-slate-300 hover:border-white/20'
              }`}
            >
              {q.label}
            </button>
          ))}
        </div>

        <label className="flex items-center justify-between pt-1 cursor-pointer">
          <span className="text-xs text-slate-300">Giữ âm thanh gốc (AAC)</span>
          <input
            type="checkbox"
            checked={output.keepAudio}
            onChange={(e) => onUpdateOutput({ keepAudio: e.target.checked })}
            className="w-4 h-4 accent-blue-600 rounded cursor-pointer"
          />
        </label>
      </div>
    </div>
  );
};
