import React from 'react';
import { Minus, Plus, Trash2 } from 'lucide-react';
import type {
  VideoMetadata,
  WatermarkMode,
  WatermarkRegion,
} from '../types/video.ts';

interface WatermarkPanelProps {
  metadata: VideoMetadata;
  watermarks: WatermarkRegion[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onUpdate: (id: string, patch: Partial<WatermarkRegion>) => void;
  onDelete: (id: string) => void;
}

const MODE_OPTIONS: Array<{
  id: WatermarkMode;
  title: string;
  desc: string;
}> = [
  {
    id: 'sharp-texture',
    title: 'Tái tạo kết cấu sắc nét',
    desc: 'Ghép mẫu kết cấu & theo dõi khung hình lân cận để giữ nguyên độ nét, không mờ nhòe.',
  },
  {
    id: 'alpha-matte',
    title: 'Tách lớp logo bán trong suốt',
    desc: 'Phù hợp logo mờ trắng/xám (TikTok, CapCut, chữ chìm) để khôi phục chi tiết nền bên dưới.',
  },
  {
    id: 'edge-lock',
    title: 'Khóa cạnh định hướng nhanh',
    desc: 'Nối thẳng đường viền và hạt ảnh tự nhiên cho nền tường, bầu trời hoặc vật thể phẳng.',
  },
];

export const WatermarkPanel: React.FC<WatermarkPanelProps> = ({
  metadata,
  watermarks,
  selectedId,
  onSelect,
  onAdd,
  onUpdate,
  onDelete,
}) => {
  const selected =
    watermarks.find((w) => w.id === selectedId) || watermarks[0] || null;

  const snapCorner = (
    corner: 'tl' | 'tr' | 'bl' | 'br' | 'bc'
  ) => {
    if (!selected) return;
    const margin = Math.max(16, Math.round(metadata.width * 0.025));
    let x = selected.x;
    let y = selected.y;
    if (corner === 'tl') {
      x = margin;
      y = margin;
    } else if (corner === 'tr') {
      x = Math.max(0, metadata.width - selected.width - margin);
      y = margin;
    } else if (corner === 'bl') {
      x = margin;
      y = Math.max(0, metadata.height - selected.height - margin);
    } else if (corner === 'br') {
      x = Math.max(0, metadata.width - selected.width - margin);
      y = Math.max(0, metadata.height - selected.height - margin);
    } else if (corner === 'bc') {
      x = Math.round((metadata.width - selected.width) / 2);
      y = Math.max(0, metadata.height - selected.height - margin);
    }
    onUpdate(selected.id, { x, y });
  };

  const clampUpdate = (
    field: 'x' | 'y' | 'width' | 'height',
    raw: number
  ) => {
    if (!selected || !Number.isFinite(raw)) return;
    const val = Math.round(raw);
    if (field === 'x') {
      onUpdate(selected.id, {
        x: Math.max(0, Math.min(metadata.width - selected.width, val)),
      });
    } else if (field === 'y') {
      onUpdate(selected.id, {
        y: Math.max(0, Math.min(metadata.height - selected.height, val)),
      });
    } else if (field === 'width') {
      onUpdate(selected.id, {
        width: Math.max(8, Math.min(metadata.width - selected.x, val)),
      });
    } else if (field === 'height') {
      onUpdate(selected.id, {
        height: Math.max(8, Math.min(metadata.height - selected.y, val)),
      });
    }
  };

  return (
    <div className="flex flex-col divide-y divide-white/[0.08]">
      {/* Region List Header & Items */}
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Vùng xóa Watermark
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              Kéo trực tiếp trên video hoặc nhập tọa độ từng pixel
            </p>
          </div>
          <button
            type="button"
            onClick={onAdd}
            className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-amber-500 text-[#0B0D11] rounded-md hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Thêm vùng</span>
          </button>
        </div>

        {watermarks.length === 0 ? (
          <div className="py-6 px-3 text-center border border-dashed border-white/15 rounded-lg">
            <p className="text-xs text-slate-300">
              Chưa có vùng xóa watermark nào.
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Kéo chuột trực tiếp lên logo trên video hoặc bấm &ldquo;Thêm vùng&rdquo;.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06] border border-white/[0.08] rounded-lg overflow-hidden bg-[#13161D]">
            {watermarks.map((wm, idx) => {
              const isSelected = selected?.id === wm.id;
              return (
                <div
                  key={wm.id}
                  onClick={() => onSelect(wm.id)}
                  className={`flex items-center justify-between px-3 py-2.5 cursor-pointer transition-colors ${
                    isSelected
                      ? 'bg-amber-500/10 text-white'
                      : 'text-slate-300 hover:bg-white/[0.03]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium truncate">
                      {wm.label || `Watermark ${idx + 1}`}
                    </div>
                    <div className="text-[11px] font-mono tabular-nums text-slate-400 mt-0.5">
                      X:{wm.x} · Y:{wm.y} · {wm.width}×{wm.height}px
                      {wm.brushStrokes?.length ? ` · ${wm.brushStrokes.length} cọ vẽ` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    {wm.brushStrokes && wm.brushStrokes.length > 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdate(wm.id, { brushStrokes: [] });
                        }}
                        title="Xóa nét cọ"
                        className="text-[10px] text-amber-400 hover:text-amber-300 px-1.5 py-0.5 bg-amber-500/15 rounded"
                      >
                        Xóa cọ
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(wm.id);
                      }}
                      title="Xóa vùng này"
                      className="p-1.5 text-slate-400 hover:text-red-400 rounded transition-colors shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Selected Region Precision Controls */}
      {selected && (
        <>
          {/* Exact Pixel Coordinates */}
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold text-slate-200">
                Vị trí &amp; kích thước chính xác (px)
              </h4>
              <span className="text-[11px] text-slate-500">
                Phím mũi tên: dịch 1px
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  { key: 'x', label: 'Vị trí X' },
                  { key: 'y', label: 'Vị trí Y' },
                  { key: 'width', label: 'Chiều rộng' },
                  { key: 'height', label: 'Chiều cao' },
                ] as const
              ).map(({ key, label }) => (
                <div key={key} className="space-y-1">
                  <label className="block text-[11px] text-slate-400">
                    {label}
                  </label>
                  <div className="flex items-center bg-[#181C24] border border-white/[0.08] rounded-md overflow-hidden">
                    <button
                      type="button"
                      onClick={() => clampUpdate(key, selected[key] - 1)}
                      className="px-2 py-1.5 text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
                      title="Giảm 1px"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <input
                      type="number"
                      value={selected[key]}
                      onChange={(e) => clampUpdate(key, Number(e.target.value))}
                      className="w-full bg-transparent text-center text-xs font-mono tabular-nums text-white py-1.5 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => clampUpdate(key, selected[key] + 1)}
                      className="px-2 py-1.5 text-slate-400 hover:text-white hover:bg-white/[0.06] transition-colors"
                      title="Tăng 1px"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            {/* Quick Corner Snaps */}
            <div className="pt-1">
              <div className="text-[11px] text-slate-400 mb-1.5">
                Đặt nhanh theo góc khung hình
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => snapCorner('tl')}
                  className="px-2 py-1.5 text-[11px] text-slate-300 bg-[#181C24] hover:bg-[#222733] border border-white/[0.08] rounded transition-colors whitespace-nowrap"
                >
                  Trên trái
                </button>
                <button
                  type="button"
                  onClick={() => snapCorner('tr')}
                  className="px-2 py-1.5 text-[11px] text-slate-300 bg-[#181C24] hover:bg-[#222733] border border-white/[0.08] rounded transition-colors whitespace-nowrap"
                >
                  Trên phải
                </button>
                <button
                  type="button"
                  onClick={() => snapCorner('bc')}
                  className="px-2 py-1.5 text-[11px] text-slate-300 bg-[#181C24] hover:bg-[#222733] border border-white/[0.08] rounded transition-colors whitespace-nowrap"
                >
                  Giữa dưới
                </button>
                <button
                  type="button"
                  onClick={() => snapCorner('bl')}
                  className="px-2 py-1.5 text-[11px] text-slate-300 bg-[#181C24] hover:bg-[#222733] border border-white/[0.08] rounded transition-colors whitespace-nowrap"
                >
                  Dưới trái
                </button>
                <button
                  type="button"
                  onClick={() => snapCorner('br')}
                  className="px-2 py-1.5 text-[11px] text-slate-300 bg-[#181C24] hover:bg-[#222733] border border-white/[0.08] rounded transition-colors whitespace-nowrap"
                >
                  Dưới phải
                </button>
              </div>
            </div>
          </div>

          {/* Crisp Non-Blurry Reconstruction Mode */}
          <div className="p-4 space-y-3">
            <h4 className="text-xs font-semibold text-slate-200">
              Thuật toán xóa không mờ nhòe
            </h4>
            <div className="space-y-2">
              {MODE_OPTIONS.map((opt) => {
                const active = selected.mode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdate(selected.id, { mode: opt.id })}
                    className={`w-full text-left p-2.5 rounded-lg border transition-colors ${
                      active
                        ? 'bg-amber-500/12 border-amber-500/45 text-white'
                        : 'bg-[#13161D] border-white/[0.08] text-slate-300 hover:border-white/20'
                    }`}
                  >
                    <div className="text-xs font-medium">{opt.title}</div>
                    <div className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                      {opt.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Fine-tuning Sliders */}
          <div className="p-4 space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">Độ sắc nét vùng phục hồi</span>
                <span className="font-mono tabular-nums text-amber-300">
                  {selected.sharpness}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={selected.sharpness}
                onChange={(e) =>
                  onUpdate(selected.id, { sharpness: Number(e.target.value) })
                }
                className="w-full h-1.5 accent-amber-400 bg-[#1E232E] rounded-lg cursor-pointer"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-300">Bán kính lấy mẫu kết cấu</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {selected.searchRadius} px
                </span>
              </div>
              <input
                type="range"
                min={16}
                max={64}
                step={4}
                value={selected.searchRadius}
                onChange={(e) =>
                  onUpdate(selected.id, {
                    searchRadius: Number(e.target.value),
                  })
                }
                className="w-full h-1.5 accent-amber-400 bg-[#1E232E] rounded-lg cursor-pointer"
              />
            </div>

            {selected.mode === 'alpha-matte' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">Độ đục của logo gốc</span>
                  <span className="font-mono tabular-nums text-amber-300">
                    {selected.alphaStrength}%
                  </span>
                </div>
                <input
                  type="range"
                  min={15}
                  max={85}
                  value={selected.alphaStrength}
                  onChange={(e) =>
                    onUpdate(selected.id, {
                      alphaStrength: Number(e.target.value),
                    })
                  }
                  className="w-full h-1.5 accent-amber-400 bg-[#1E232E] rounded-lg cursor-pointer"
                />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};
