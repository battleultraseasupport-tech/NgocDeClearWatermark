import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  SplitSquareHorizontal,
  ZoomIn,
} from 'lucide-react';
import { removeWatermarksFromFrame } from '../lib/sharpInpaint.ts';
import { formatTimecode } from '../lib/presets.ts';
import type {
  BrushStroke,
  CropRect,
  VideoMetadata,
  WatermarkRegion,
} from '../types/video.ts';

interface VideoStageProps {
  videoUrl: string;
  metadata: VideoMetadata;
  watermarks: WatermarkRegion[];
  selectedWatermarkId: string | null;
  onSelectWatermark: (id: string | null) => void;
  onUpdateWatermark: (id: string, patch: Partial<WatermarkRegion>) => void;
  onCreateWatermark: (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => void;
  onAddBrushStroke: (regionId: string, stroke: BrushStroke) => void;
  crop: CropRect;
  lockedAspectRatio: number | null;
  onUpdateCrop: (next: CropRect) => void;
  activeTool: 'watermark' | 'brush' | 'crop';
  onChangeTool: (tool: 'watermark' | 'brush' | 'crop') => void;
}

type DragAction =
  | { type: 'none' }
  | {
      type: 'move-wm';
      id: string;
      startX: number;
      startY: number;
      orig: WatermarkRegion;
    }
  | {
      type: 'resize-wm';
      id: string;
      handle: string;
      startX: number;
      startY: number;
      orig: WatermarkRegion;
    }
  | {
      type: 'draw-wm';
      startX: number;
      startY: number;
      curX: number;
      curY: number;
    }
  | {
      type: 'draw-brush';
      regionId: string;
      strokeId: string;
      radius: number;
      points: Array<{ x: number; y: number }>;
    }
  | {
      type: 'move-crop';
      startX: number;
      startY: number;
      orig: CropRect;
    }
  | {
      type: 'resize-crop';
      handle: string;
      startX: number;
      startY: number;
      orig: CropRect;
    }
  | {
      type: 'split-line';
    };

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;

export const VideoStage: React.FC<VideoStageProps> = ({
  videoUrl,
  metadata,
  watermarks,
  selectedWatermarkId,
  onSelectWatermark,
  onUpdateWatermark,
  onCreateWatermark,
  onAddBrushStroke,
  crop,
  lockedAspectRatio,
  onUpdateCrop,
  activeTool,
  onChangeTool,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement>(null);
  const offscreenOrigRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenCleanRef = useRef<HTMLCanvasElement | null>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement>(null);

  const [stageSize, setStageSize] = useState({ width: 800, height: 500 });
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [previewClean, setPreviewClean] = useState(true);
  const [compareSplit, setCompareSplit] = useState(false);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [showLoupe, setShowLoupe] = useState(false);
  const [brushRadius, setBrushRadius] = useState(24);
  const [pointerVideoPos, setPointerVideoPos] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const [drag, setDrag] = useState<DragAction>({ type: 'none' });

  const srcW = metadata.width || 1280;
  const srcH = metadata.height || 720;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect;
        if (width > 20 && height > 20) {
          setStageSize({ width, height });
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pad = 20;
  const availW = Math.max(100, stageSize.width - pad * 2);
  const availH = Math.max(100, stageSize.height - pad * 2);
  const displayScale = Math.min(availW / srcW, availH / srcH);
  const dispW = Math.round(srcW * displayScale);
  const dispH = Math.round(srcH * displayScale);
  const offsetX = Math.round((stageSize.width - dispW) / 2);
  const offsetY = Math.round((stageSize.height - dispH) / 2);

  const toVideoCoords = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      const vx = (clientX - rect.left - offsetX) / displayScale;
      const vy = (clientY - rect.top - offsetY) / displayScale;
      return {
        x: Math.max(0, Math.min(srcW, vx)),
        y: Math.max(0, Math.min(srcH, vy)),
      };
    },
    [displayScale, offsetX, offsetY, srcH, srcW]
  );

  const renderCleanedPreview = useCallback(() => {
    const video = videoRef.current;
    const canvas = previewCanvasRef.current;
    if (!video || !canvas || video.readyState < 2) return;

    if (!offscreenOrigRef.current) {
      offscreenOrigRef.current = document.createElement('canvas');
    }
    if (!offscreenCleanRef.current) {
      offscreenCleanRef.current = document.createElement('canvas');
    }
    const origCanvas = offscreenOrigRef.current;
    const cleanCanvas = offscreenCleanRef.current;

    if (origCanvas.width !== srcW || origCanvas.height !== srcH) {
      origCanvas.width = srcW;
      origCanvas.height = srcH;
      cleanCanvas.width = srcW;
      cleanCanvas.height = srcH;
    }
    if (canvas.width !== srcW || canvas.height !== srcH) {
      canvas.width = srcW;
      canvas.height = srcH;
    }

    const origCtx = origCanvas.getContext('2d', { willReadFrequently: true });
    const cleanCtx = cleanCanvas.getContext('2d', { willReadFrequently: true });
    const outCtx = canvas.getContext('2d');
    if (!origCtx || !cleanCtx || !outCtx) return;

    origCtx.drawImage(video, 0, 0, srcW, srcH);

    if (!previewClean || watermarks.length === 0) {
      outCtx.drawImage(origCanvas, 0, 0);
      return;
    }

    const imgData = origCtx.getImageData(0, 0, srcW, srcH);
    const cleanData = new Uint8ClampedArray(imgData.data);
    removeWatermarksFromFrame(
      { data: cleanData, width: srcW, height: srcH, channels: 4 },
      watermarks
    );
    const cleanedImgData = new ImageData(cleanData, srcW, srcH);
    cleanCtx.putImageData(cleanedImgData, 0, 0);

    if (!compareSplit) {
      outCtx.drawImage(cleanCanvas, 0, 0);
    } else {
      const splitPx = Math.round(srcW * splitRatio);
      outCtx.clearRect(0, 0, srcW, srcH);
      if (splitPx > 0) {
        outCtx.drawImage(
          origCanvas,
          0,
          0,
          splitPx,
          srcH,
          0,
          0,
          splitPx,
          srcH
        );
      }
      if (splitPx < srcW) {
        outCtx.drawImage(
          cleanCanvas,
          splitPx,
          0,
          srcW - splitPx,
          srcH,
          splitPx,
          0,
          srcW - splitPx,
          srcH
        );
      }
    }
  }, [compareSplit, previewClean, splitRatio, srcH, srcW, watermarks]);

  useEffect(() => {
    if (!isPlaying) {
      renderCleanedPreview();
    }
  }, [isPlaying, currentTime, renderCleanedPreview]);

  useEffect(() => {
    if (!showLoupe && drag.type === 'none') return;
    if (!pointerVideoPos) return;
    const loupe = loupeCanvasRef.current;
    const srcCanvas =
      previewClean && !isPlaying && offscreenCleanRef.current
        ? offscreenCleanRef.current
        : offscreenOrigRef.current || videoRef.current;
    if (!loupe || !srcCanvas) return;
    const lctx = loupe.getContext('2d');
    if (!lctx) return;

    const zoomSize = 56;
    const sx = Math.max(
      0,
      Math.min(srcW - zoomSize, pointerVideoPos.x - zoomSize / 2)
    );
    const sy = Math.max(
      0,
      Math.min(srcH - zoomSize, pointerVideoPos.y - zoomSize / 2)
    );
    lctx.imageSmoothingEnabled = false;
    lctx.clearRect(0, 0, 140, 140);
    lctx.drawImage(srcCanvas, sx, sy, zoomSize, zoomSize, 0, 0, 140, 140);
  }, [drag.type, isPlaying, pointerVideoPos, previewClean, showLoupe, srcH, srcW]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play();
    } else {
      v.pause();
    }
  }, []);

  const stepFrame = useCallback(
    (deltaFrames: number) => {
      const v = videoRef.current;
      if (!v) return;
      v.pause();
      const fps = metadata.fps || 30;
      const next = Math.max(
        0,
        Math.min(metadata.duration, v.currentTime + deltaFrames / fps)
      );
      v.currentTime = next;
      setCurrentTime(next);
    },
    [metadata.duration, metadata.fps]
  );

  useEffect(() => {
    if (drag.type === 'none') return;

    const onPointerMove = (e: PointerEvent) => {
      const pt = toVideoCoords(e.clientX, e.clientY);
      setPointerVideoPos({ x: Math.round(pt.x), y: Math.round(pt.y) });

      if (drag.type === 'split-line') {
        setSplitRatio(Math.max(0.05, Math.min(0.95, pt.x / srcW)));
        return;
      }

      if (drag.type === 'draw-wm') {
        setDrag({ ...drag, curX: pt.x, curY: pt.y });
        return;
      }

      if (drag.type === 'draw-brush') {
        const nextPoints = [...drag.points, { x: Math.round(pt.x), y: Math.round(pt.y) }];
        setDrag({ ...drag, points: nextPoints });
        return;
      }

      if (drag.type === 'move-wm') {
        const dx = pt.x - drag.startX;
        const dy = pt.y - drag.startY;
        const nx = Math.round(
          Math.max(0, Math.min(srcW - drag.orig.width, drag.orig.x + dx))
        );
        const ny = Math.round(
          Math.max(0, Math.min(srcH - drag.orig.height, drag.orig.y + dy))
        );
        onUpdateWatermark(drag.id, { x: nx, y: ny });
        return;
      }

      if (drag.type === 'resize-wm') {
        const dx = pt.x - drag.startX;
        const dy = pt.y - drag.startY;
        let { x, y, width, height } = drag.orig;
        const minSize = 8;

        if (drag.handle.includes('e')) {
          width = Math.max(minSize, Math.min(srcW - x, drag.orig.width + dx));
        }
        if (drag.handle.includes('s')) {
          height = Math.max(
            minSize,
            Math.min(srcH - y, drag.orig.height + dy)
          );
        }
        if (drag.handle.includes('w')) {
          const right = drag.orig.x + drag.orig.width;
          x = Math.max(0, Math.min(right - minSize, drag.orig.x + dx));
          width = right - x;
        }
        if (drag.handle.includes('n')) {
          const bottom = drag.orig.y + drag.orig.height;
          y = Math.max(0, Math.min(bottom - minSize, drag.orig.y + dy));
          height = bottom - y;
        }

        onUpdateWatermark(drag.id, {
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(width),
          height: Math.round(height),
        });
        return;
      }

      if (drag.type === 'move-crop') {
        const dx = pt.x - drag.startX;
        const dy = pt.y - drag.startY;
        const nx = Math.round(
          Math.max(0, Math.min(srcW - drag.orig.width, drag.orig.x + dx))
        );
        const ny = Math.round(
          Math.max(0, Math.min(srcH - drag.orig.height, drag.orig.y + dy))
        );
        onUpdateCrop({ ...drag.orig, x: nx, y: ny });
        return;
      }

      if (drag.type === 'resize-crop') {
        const dx = pt.x - drag.startX;
        const dy = pt.y - drag.startY;
        let { x, y, width, height } = drag.orig;
        const minC = 32;

        if (drag.handle.includes('e')) {
          width = Math.max(minC, Math.min(srcW - x, drag.orig.width + dx));
        }
        if (drag.handle.includes('s')) {
          height = Math.max(minC, Math.min(srcH - y, drag.orig.height + dy));
        }
        if (drag.handle.includes('w')) {
          const right = drag.orig.x + drag.orig.width;
          x = Math.max(0, Math.min(right - minC, drag.orig.x + dx));
          width = right - x;
        }
        if (drag.handle.includes('n')) {
          const bottom = drag.orig.y + drag.orig.height;
          y = Math.max(0, Math.min(bottom - minC, drag.orig.y + dy));
          height = bottom - y;
        }

        if (lockedAspectRatio && lockedAspectRatio > 0) {
          if (drag.handle === 'n' || drag.handle === 's') {
            width = height * lockedAspectRatio;
            if (x + width > srcW) {
              width = srcW - x;
              height = width / lockedAspectRatio;
            }
          } else {
            height = width / lockedAspectRatio;
            if (y + height > srcH) {
              height = srcH - y;
              width = height * lockedAspectRatio;
            }
          }
          if (drag.handle.includes('w')) {
            x = Math.max(0, drag.orig.x + drag.orig.width - width);
          }
          if (drag.handle.includes('n')) {
            y = Math.max(0, drag.orig.y + drag.orig.height - height);
          }
        }

        onUpdateCrop({
          x: Math.round(x),
          y: Math.round(y),
          width: Math.round(width),
          height: Math.round(height),
        });
      }
    };

    const onPointerUp = () => {
      if (drag.type === 'draw-wm') {
        const x = Math.round(Math.min(drag.startX, drag.curX));
        const y = Math.round(Math.min(drag.startY, drag.curY));
        const width = Math.round(Math.abs(drag.curX - drag.startX));
        const height = Math.round(Math.abs(drag.curY - drag.startY));
        if (width >= 10 && height >= 10) {
          onCreateWatermark({ x, y, width, height });
        }
      } else if (drag.type === 'draw-brush') {
        if (drag.points.length > 0) {
          const stroke: BrushStroke = {
            id: drag.strokeId,
            points: drag.points,
            radius: drag.radius,
          };
          onAddBrushStroke(drag.regionId, stroke);
        }
      }
      setDrag({ type: 'none' });
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [
    drag,
    lockedAspectRatio,
    onAddBrushStroke,
    onCreateWatermark,
    onUpdateCrop,
    onUpdateWatermark,
    srcH,
    srcW,
    toVideoCoords,
  ]);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const pt = toVideoCoords(e.clientX, e.clientY);
    if (activeTool === 'watermark') {
      setDrag({
        type: 'draw-wm',
        startX: pt.x,
        startY: pt.y,
        curX: pt.x,
        curY: pt.y,
      });
    } else if (activeTool === 'brush') {
      let targetRegionId = selectedWatermarkId;
      if (!targetRegionId || watermarks.length === 0) {
        // Create a default watermark region if none selected
        const id = crypto.randomUUID();
        onCreateWatermark({
          x: Math.max(0, Math.round(pt.x - 50)),
          y: Math.max(0, Math.round(pt.y - 30)),
          width: 100,
          height: 60,
        });
        return;
      }
      setDrag({
        type: 'draw-brush',
        regionId: targetRegionId,
        strokeId: crypto.randomUUID(),
        radius: brushRadius,
        points: [{ x: Math.round(pt.x), y: Math.round(pt.y) }],
      });
    } else {
      onSelectWatermark(null);
    }
  };

  const renderHandleStyle = (handle: string): React.CSSProperties => {
    const base: React.CSSProperties = {
      position: 'absolute',
      width: 10,
      height: 10,
      transform: 'translate(-50%, -50%)',
    };
    if (handle.includes('n')) base.top = '0%';
    else if (handle.includes('s')) base.top = '100%';
    else base.top = '50%';

    if (handle.includes('w')) base.left = '0%';
    else if (handle.includes('e')) base.left = '100%';
    else base.left = '50%';

    const cursorMap: Record<string, string> = {
      nw: 'nwse-resize',
      se: 'nwse-resize',
      ne: 'nesw-resize',
      sw: 'nesw-resize',
      n: 'ns-resize',
      s: 'ns-resize',
      e: 'ew-resize',
      w: 'ew-resize',
    };
    base.cursor = cursorMap[handle] || 'pointer';
    return base;
  };

  const cropLeft = crop.x * displayScale;
  const cropTop = crop.y * displayScale;
  const cropDispW = crop.width * displayScale;
  const cropDispH = crop.height * displayScale;

  const isLoupeVisible =
    (showLoupe && pointerVideoPos !== null) ||
    drag.type === 'resize-wm' ||
    drag.type === 'move-wm' ||
    drag.type === 'draw-wm' ||
    drag.type === 'draw-brush';

  return (
    <div className="flex flex-col h-full bg-[#090B0F]">
      {/* Stage Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-white/[0.08] bg-[#101319]">
        <div className="flex items-center gap-1 p-0.5 bg-[#181C24] rounded-lg border border-white/[0.06]">
          <button
            type="button"
            onClick={() => onChangeTool('watermark')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTool === 'watermark'
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            Vẽ hộp chữ nhật
          </button>
          <button
            type="button"
            onClick={() => onChangeTool('brush')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTool === 'brush'
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            Bôi cọ tự do (Brush)
          </button>
          <button
            type="button"
            onClick={() => onChangeTool('crop')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
              activeTool === 'crop'
                ? 'bg-blue-600/25 text-blue-300 border border-blue-500/35'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            Di chuyển khung cắt
          </button>
        </div>

        {activeTool === 'brush' && (
          <div className="flex items-center gap-2 text-xs text-slate-300 bg-[#181C24] px-3 py-1 rounded-lg border border-white/[0.06]">
            <span>Cỡ cọ:</span>
            {[16, 24, 36, 48].map((sz) => (
              <button
                key={sz}
                type="button"
                onClick={() => setBrushRadius(sz)}
                className={`w-6 h-6 rounded flex items-center justify-center font-mono text-[11px] ${
                  brushRadius === sz
                    ? 'bg-amber-500 text-[#0B0D11] font-bold'
                    : 'bg-white/[0.06] text-slate-300 hover:bg-white/[0.12]'
                }`}
              >
                {sz}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPreviewClean((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              previewClean
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                : 'bg-[#181C24] text-slate-300 border-white/[0.08] hover:border-white/20'
            }`}
          >
            {previewClean ? (
              <Eye className="w-3.5 h-3.5" />
            ) : (
              <EyeOff className="w-3.5 h-3.5" />
            )}
            <span>{previewClean ? 'Đang xem kết quả xóa' : 'Xem video gốc'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setCompareSplit((v) => !v);
              if (!previewClean) setPreviewClean(true);
            }}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              compareSplit
                ? 'bg-blue-600/20 text-blue-300 border-blue-500/35'
                : 'bg-[#181C24] text-slate-300 border-white/[0.08] hover:border-white/20'
            }`}
          >
            <SplitSquareHorizontal className="w-3.5 h-3.5" />
            <span>So sánh Trước / Sau</span>
          </button>

          <button
            type="button"
            onClick={() => setShowLoupe((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
              showLoupe
                ? 'bg-amber-500/20 text-amber-300 border-amber-500/35'
                : 'bg-[#181C24] text-slate-300 border-white/[0.08] hover:border-white/20'
            }`}
          >
            <ZoomIn className="w-3.5 h-3.5" />
            <span>Kính lúp 2.5×</span>
          </button>
        </div>
      </div>

      {/* Main Stage */}
      <div
        ref={containerRef}
        className="relative flex-1 overflow-hidden select-none"
        onPointerMove={(e) => {
          const pt = toVideoCoords(e.clientX, e.clientY);
          setPointerVideoPos({ x: Math.round(pt.x), y: Math.round(pt.y) });
        }}
        onPointerLeave={() => {
          if (drag.type === 'none') setPointerVideoPos(null);
        }}
      >
        <div
          style={{
            position: 'absolute',
            left: offsetX,
            top: offsetY,
            width: dispW,
            height: dispH,
            cursor:
              activeTool === 'watermark'
                ? 'crosshair'
                : activeTool === 'brush'
                  ? 'crosshair'
                  : 'default',
          }}
          className="bg-black shadow-2xl ring-1 ring-white/10"
          onPointerDown={handleStagePointerDown}
        >
          <video
            ref={videoRef}
            src={videoUrl}
            playsInline
            preload="auto"
            onLoadedData={() => {
              renderCleanedPreview();
            }}
            onSeeked={() => {
              renderCleanedPreview();
            }}
            onTimeUpdate={(e) => {
              setCurrentTime(e.currentTarget.currentTime);
            }}
            onPlay={() => setIsPlaying(true)}
            onPause={() => {
              setIsPlaying(false);
              renderCleanedPreview();
            }}
            onEnded={() => {
              setIsPlaying(false);
              renderCleanedPreview();
            }}
            className="w-full h-full object-contain pointer-events-none"
          />

          <canvas
            ref={previewCanvasRef}
            className={`absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-100 ${
              !isPlaying && previewClean ? 'opacity-100' : 'opacity-0'
            }`}
          />

          {/* Outside-Crop Dimming Scrim */}
          <div
            className="absolute left-0 top-0 right-0 bg-black/60 pointer-events-none"
            style={{ height: Math.max(0, cropTop) }}
          />
          <div
            className="absolute left-0 right-0 bottom-0 bg-black/60 pointer-events-none"
            style={{ top: cropTop + cropDispH }}
          />
          <div
            className="absolute left-0 bg-black/60 pointer-events-none"
            style={{
              top: cropTop,
              height: cropDispH,
              width: Math.max(0, cropLeft),
            }}
          />
          <div
            className="absolute right-0 bg-black/60 pointer-events-none"
            style={{
              top: cropTop,
              height: cropDispH,
              left: cropLeft + cropDispW,
            }}
          />

          {/* Crop Box */}
          <div
            style={{
              left: cropLeft,
              top: cropTop,
              width: cropDispW,
              height: cropDispH,
            }}
            className={`absolute border-[1.5px] border-blue-400 ${
              activeTool === 'crop'
                ? 'cursor-move pointer-events-auto'
                : 'pointer-events-none'
            }`}
            onPointerDown={(e) => {
              if (activeTool !== 'crop') return;
              e.stopPropagation();
              const pt = toVideoCoords(e.clientX, e.clientY);
              setDrag({
                type: 'move-crop',
                startX: pt.x,
                startY: pt.y,
                orig: { ...crop },
              });
            }}
          >
            <div className="absolute inset-0 grid grid-cols-3 grid-rows-3 pointer-events-none">
              <div className="border-r border-b border-white/15" />
              <div className="border-r border-b border-white/15" />
              <div className="border-b border-white/15" />
              <div className="border-r border-b border-white/15" />
              <div className="border-r border-b border-white/15" />
              <div className="border-b border-white/15" />
              <div className="border-r border-white/15" />
              <div className="border-r border-white/15" />
              <div />
            </div>

            <div className="absolute left-1.5 top-1.5 px-1.5 py-0.5 bg-blue-600/90 text-[10px] font-mono tabular-nums text-white rounded pointer-events-none">
              Khung cắt · {crop.width}×{crop.height}
            </div>

            {HANDLES.map((h) => (
              <div
                key={`crop-${h}`}
                style={renderHandleStyle(h)}
                className="bg-blue-400 border border-[#0B0D11] rounded-xs pointer-events-auto hover:scale-125 transition-transform"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onChangeTool('crop');
                  const pt = toVideoCoords(e.clientX, e.clientY);
                  setDrag({
                    type: 'resize-crop',
                    handle: h,
                    startX: pt.x,
                    startY: pt.y,
                    orig: { ...crop },
                  });
                }}
              />
            ))}
          </div>

          {/* Watermark Regions & Brush Strokes */}
          {watermarks.map((wm, idx) => {
            const isSel = wm.id === selectedWatermarkId;
            return (
              <div
                key={wm.id}
                style={{
                  left: wm.x * displayScale,
                  top: wm.y * displayScale,
                  width: wm.width * displayScale,
                  height: wm.height * displayScale,
                }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onSelectWatermark(wm.id);
                  const pt = toVideoCoords(e.clientX, e.clientY);
                  setDrag({
                    type: 'move-wm',
                    id: wm.id,
                    startX: pt.x,
                    startY: pt.y,
                    orig: { ...wm },
                  });
                }}
                className={`absolute cursor-move border-[1.5px] transition-colors ${
                  isSel
                    ? 'border-amber-400 bg-amber-400/10 ring-1 ring-amber-300/40'
                    : 'border-amber-500/75 bg-amber-500/5 hover:border-amber-300'
                }`}
              >
                <div className="absolute -top-5 left-0 px-1.5 py-0.5 bg-amber-500 text-[#0B0D11] text-[10px] font-semibold font-mono tabular-nums rounded-t whitespace-nowrap pointer-events-none">
                  WM {idx + 1} {wm.brushStrokes?.length ? `· ${wm.brushStrokes.length} cọ` : ''}
                </div>

                {/* Render Brush Strokes inside Region */}
                {wm.brushStrokes?.map((stroke) => (
                  <svg
                    key={stroke.id}
                    className="absolute inset-0 w-full h-full pointer-events-none overflow-visible"
                  >
                    <path
                      d={stroke.points
                        .map(
                          (p, i) =>
                            `${i === 0 ? 'M' : 'L'} ${(p.x - wm.x) * displayScale} ${(p.y - wm.y) * displayScale}`
                        )
                        .join(' ')}
                      fill="none"
                      stroke="rgba(245, 158, 11, 0.85)"
                      strokeWidth={stroke.radius * 2 * displayScale}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                ))}

                {isSel &&
                  HANDLES.map((h) => (
                    <div
                      key={`${wm.id}-${h}`}
                      style={renderHandleStyle(h)}
                      className="bg-amber-400 border border-[#0B0D11] rounded-xs hover:scale-125 transition-transform"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        const pt = toVideoCoords(e.clientX, e.clientY);
                        setDrag({
                          type: 'resize-wm',
                          id: wm.id,
                          handle: h,
                          startX: pt.x,
                          startY: pt.y,
                          orig: { ...wm },
                        });
                      }}
                    />
                  ))}
              </div>
            );
          })}

          {/* Active Drawing Brush Stroke */}
          {drag.type === 'draw-brush' && (
            <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible">
              <path
                d={drag.points
                  .map(
                    (p, i) =>
                      `${i === 0 ? 'M' : 'L'} ${p.x * displayScale} ${p.y * displayScale}`
                  )
                  .join(' ')}
                fill="none"
                stroke="rgba(245, 158, 11, 0.9)"
                strokeWidth={drag.radius * 2 * displayScale}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}

          {drag.type === 'draw-wm' && (
            <div
              style={{
                left: Math.min(drag.startX, drag.curX) * displayScale,
                top: Math.min(drag.startY, drag.curY) * displayScale,
                width: Math.abs(drag.curX - drag.startX) * displayScale,
                height: Math.abs(drag.curY - drag.startY) * displayScale,
              }}
              className="absolute border-2 border-dashed border-amber-300 bg-amber-400/15 pointer-events-none"
            />
          )}

          {compareSplit && previewClean && !isPlaying && (
            <div
              style={{ left: `${splitRatio * 100}%` }}
              className="absolute inset-y-0 w-0.5 bg-white shadow-[0_0_8px_rgba(0,0,0,0.8)] cursor-ew-resize z-20"
              onPointerDown={(e) => {
                e.stopPropagation();
                setDrag({ type: 'split-line' });
              }}
            >
              <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 px-2 py-1 bg-[#13161D] border border-white/25 rounded text-[10px] font-medium text-white whitespace-nowrap shadow-lg">
                Gốc | Đã xóa
              </div>
            </div>
          )}
        </div>

        {isLoupeVisible && pointerVideoPos && (
          <div className="absolute right-4 bottom-4 z-30 pointer-events-none bg-[#101319] border border-white/20 rounded-lg overflow-hidden shadow-2xl">
            <div className="relative w-[140px] h-[140px]">
              <canvas
                ref={loupeCanvasRef}
                width={140}
                height={140}
                className="w-full h-full"
              />
              <div className="absolute inset-x-0 top-1/2 h-px bg-amber-400/60" />
              <div className="absolute inset-y-0 left-1/2 w-px bg-amber-400/60" />
            </div>
            <div className="px-2 py-1 text-[11px] font-mono tabular-nums text-slate-200 bg-[#151922] border-t border-white/10 text-center">
              X: {pointerVideoPos.x} · Y: {pointerVideoPos.y}
            </div>
          </div>
        )}
      </div>

      {/* Transport Bar */}
      <div className="px-4 py-3 border-t border-white/[0.08] bg-[#101319] flex items-center gap-4">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => stepFrame(-1)}
            title="Lùi 1 khung hình"
            className="p-2 rounded-md bg-[#181C24] hover:bg-[#222733] text-slate-300 border border-white/[0.08] transition-colors"
          >
            <SkipBack className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={togglePlay}
            title={isPlaying ? 'Tạm dừng (Space)' : 'Phát (Space)'}
            className="p-2 rounded-md bg-blue-600 hover:bg-blue-500 text-white transition-colors"
          >
            {isPlaying ? (
              <Pause className="w-4 h-4" />
            ) : (
              <Play className="w-4 h-4" />
            )}
          </button>
          <button
            type="button"
            onClick={() => stepFrame(1)}
            title="Tới 1 khung hình"
            className="p-2 rounded-md bg-[#181C24] hover:bg-[#222733] text-slate-300 border border-white/[0.08] transition-colors"
          >
            <SkipForward className="w-4 h-4" />
          </button>
        </div>

        <div className="text-xs font-mono tabular-nums text-slate-300 whitespace-nowrap shrink-0">
          {formatTimecode(currentTime)}{' '}
          <span className="text-slate-500">
            / {formatTimecode(metadata.duration)}
          </span>
        </div>

        <input
          type="range"
          min={0}
          max={Math.max(0.1, metadata.duration)}
          step={0.01}
          value={currentTime}
          onChange={(e) => {
            const val = Number(e.target.value);
            if (videoRef.current) {
              videoRef.current.pause();
              videoRef.current.currentTime = val;
            }
            setCurrentTime(val);
          }}
          className="flex-1 h-1.5 accent-blue-500 cursor-pointer bg-[#1E232E] rounded-lg"
        />

        <div className="hidden lg:flex items-center gap-2 text-xs font-mono tabular-nums text-slate-400 whitespace-nowrap shrink-0">
          <span>
            Gốc {metadata.width}×{metadata.height}
          </span>
          <span aria-hidden="true">·</span>
          <span>{Math.round(metadata.fps)} fps</span>
        </div>
      </div>
    </div>
  );
};
