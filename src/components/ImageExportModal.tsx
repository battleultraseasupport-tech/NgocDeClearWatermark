import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  Archive,
  Check,
  CheckCircle2,
  Download,
  Loader2,
  LogIn,
  X,
} from 'lucide-react';
import { removeWatermarksFromFrame } from '../lib/sharpInpaint.ts';
import { saveArchiveItem } from '../lib/firebase.ts';
import { formatBytes } from '../lib/presets.ts';
import type {
  AspectPresetId,
  CropRect,
  VideoMetadata,
  WatermarkRegion,
} from '../types/video.ts';

interface ImageExportModalProps {
  file: File;
  metadata: VideoMetadata;
  aspectPreset: AspectPresetId;
  watermarks: WatermarkRegion[];
  crop: CropRect;
  outputWidth: number;
  outputHeight: number;
  outputLabel: string;
  user: User | null;
  onRequestLogin: () => void;
  onSavedToArchive: () => void;
  onClose: () => void;
}

export const ImageExportModal: React.FC<ImageExportModalProps> = ({
  file,
  metadata,
  aspectPreset,
  watermarks,
  crop,
  outputWidth,
  outputHeight,
  outputLabel,
  user,
  onRequestLogin,
  onSavedToArchive,
  onClose,
}) => {
  const [processing, setProcessing] = useState(true);
  const [resultBlobUrl, setResultBlobUrl] = useState<string | null>(null);
  const [resultBlob, setResultBlob] = useState<Blob | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savingArchive, setSavingArchive] = useState(false);
  const [savedArchive, setSavedArchive] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  const archiveFileIdRef = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    const processImage = async () => {
      try {
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.src = url;
        await new Promise((res, rej) => {
          img.onload = res;
          img.onerror = rej;
        });
        URL.revokeObjectURL(url);

        if (!active) return;

        const srcW = metadata.width;
        const srcH = metadata.height;

        const canvas = document.createElement('canvas');
        canvas.width = srcW;
        canvas.height = srcH;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('Không thể khởi tạo canvas xử lý ảnh.');

        ctx.drawImage(img, 0, 0, srcW, srcH);
        const imgData = ctx.getImageData(0, 0, srcW, srcH);
        const cleanData = new Uint8ClampedArray(imgData.data);

        const activeWatermarks = watermarks.filter(
          (wm) =>
            wm.width >= 2 &&
            wm.height >= 2 &&
            wm.x < crop.x + crop.width &&
            wm.x + wm.width > crop.x &&
            wm.y < crop.y + crop.height &&
            wm.y + wm.height > crop.y
        );

        if (activeWatermarks.length > 0) {
          removeWatermarksFromFrame(
            { data: cleanData, width: srcW, height: srcH, channels: 4 },
            activeWatermarks
          );
        }

        const cleanedImgData = new ImageData(cleanData, srcW, srcH);
        ctx.putImageData(cleanedImgData, 0, 0);

        // Crop & scale final output
        const outCanvas = document.createElement('canvas');
        outCanvas.width = outputWidth;
        outCanvas.height = outputHeight;
        const outCtx = outCanvas.getContext('2d');
        if (!outCtx) throw new Error('Không thể tạo canvas kết quả xuất.');

        const cx = Math.max(0, Math.min(srcW - 2, crop.x));
        const cy = Math.max(0, Math.min(srcH - 2, crop.y));
        const cw = Math.max(16, Math.min(srcW - cx, crop.width));
        const ch = Math.max(16, Math.min(srcH - cy, crop.height));

        outCtx.imageSmoothingEnabled = true;
        outCtx.imageSmoothingQuality = 'high';
        outCtx.drawImage(
          canvas,
          cx,
          cy,
          cw,
          ch,
          0,
          0,
          outputWidth,
          outputHeight
        );

        outCanvas.toBlob(
          (blob) => {
            if (!blob) {
              setErrorMsg('Không thể tạo tệp ảnh kết quả.');
              setProcessing(false);
              return;
            }
            setResultBlob(blob);
            setResultBlobUrl(URL.createObjectURL(blob));
            setProcessing(false);
          },
          file.type === 'image/png' ? 'image/png' : 'image/jpeg',
          0.92
        );
      } catch (err) {
        if (!active) return;
        setErrorMsg(
          err instanceof Error ? err.message : 'Lỗi xử lý ảnh không xác định.'
        );
        setProcessing(false);
      }
    };

    void processImage();
    return () => {
      active = false;
    };
  }, [crop, file, metadata.height, metadata.width, outputHeight, outputWidth, watermarks]);

  const handleSaveToArchive = async () => {
    if (!user) {
      onRequestLogin();
      return;
    }
    if (!resultBlob) return;

    setSavingArchive(true);
    setArchiveError(null);
    try {
      const token = await user.getIdToken();
      const formData = new FormData();
      formData.append(
        'video',
        resultBlob,
        file.name.replace(/\.[^/.]+$/, '.jpg')
      );

      const resp = await fetch('/api/archive/upload', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || 'Không thể lưu vào kho lưu trữ.');
      }

      const { archiveFileId, sizeBytes } = (await resp.json()) as {
        archiveFileId: string;
        sizeBytes: number;
      };
      archiveFileIdRef.current = archiveFileId;

      const thumbCanvas = document.createElement('canvas');
      thumbCanvas.width = 320;
      thumbCanvas.height = Math.max(
        2,
        Math.round((320 * outputHeight) / outputWidth)
      );
      const tCtx = thumbCanvas.getContext('2d');
      if (tCtx && resultBlobUrl) {
        const img = new Image();
        img.src = resultBlobUrl;
        await new Promise((res) => {
          img.onload = res;
        });
        tCtx.drawImage(img, 0, 0, thumbCanvas.width, thumbCanvas.height);
      }
      const thumbnailDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.72);

      await saveArchiveItem(user, {
        id: archiveFileId,
        title: metadata.name.replace(/\.[^/.]+$/, '') || 'Ảnh đã xử lý',
        sourceWidth: metadata.width,
        sourceHeight: metadata.height,
        outputWidth,
        outputHeight,
        aspectPreset,
        duration: 0,
        fileSizeBytes: sizeBytes || resultBlob.size,
        hasExportedFile: true,
        archiveFileId,
        thumbnailDataUrl,
        watermarkCount: watermarks.length,
        watermarks,
        crop,
        mediaType: 'image',
      });

      setSavedArchive(true);
      onSavedToArchive();
    } catch (err) {
      setArchiveError(
        err instanceof Error ? err.message : 'Không thể lưu vào kho lưu trữ.'
      );
    } finally {
      setSavingArchive(false);
    }
  };

  const handleDownload = () => {
    if (!resultBlobUrl) return;
    const a = document.createElement('a');
    a.href = resultBlobUrl;
    const safeName = metadata.name.replace(/\.[^/.]+$/, '') || 'clearframe-image';
    const ext = file.type === 'image/png' ? 'png' : 'jpg';
    a.download = `${safeName}-clean.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
      <div className="w-full max-w-xl bg-[#13161D] border border-white/[0.12] rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
          <div>
            <h3 className="text-base font-semibold text-white">
              {processing
                ? 'Đang xử lý ảnh...'
                : errorMsg
                  ? 'Không thể hoàn tất xuất ảnh'
                  : 'Ảnh đã xử lý thành công'}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
              {outputLabel}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-white rounded-md transition-colors"
            title="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {errorMsg ? (
            <div className="flex items-start gap-3 p-3.5 bg-red-500/10 border border-red-500/30 rounded-lg text-red-200 text-xs leading-relaxed">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <div>{errorMsg}</div>
            </div>
          ) : processing ? (
            <div className="py-12 flex flex-col items-center justify-center space-y-3">
              <Loader2 className="w-8 h-8 animate-spin text-blue-400" />
              <p className="text-xs text-slate-300">
                Đang xóa watermark &amp; cắt khung ảnh sắc nét...
              </p>
            </div>
          ) : resultBlobUrl ? (
            <div className="space-y-4">
              <div className="rounded-lg overflow-hidden bg-black border border-white/[0.08] aspect-video max-h-[320px] flex items-center justify-center">
                <img
                  src={resultBlobUrl}
                  alt="Processed preview"
                  className="w-full h-full object-contain"
                />
              </div>

              <div className="flex items-center justify-between gap-4 text-xs text-slate-300">
                <div className="flex items-center gap-2 text-emerald-400">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Đã xóa watermark sắc nét &amp; cắt khung ảnh</span>
                </div>
                {resultBlob && (
                  <span className="font-mono tabular-nums text-slate-400">
                    {formatBytes(resultBlob.size)}
                  </span>
                )}
              </div>

              {archiveError && (
                <div className="px-3 py-2 text-xs text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg">
                  {archiveError}
                </div>
              )}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 px-5 py-3.5 border-t border-white/[0.08] bg-[#101319]">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-300 bg-[#181C24] hover:bg-[#222733] border border-white/[0.08] rounded-md transition-colors"
          >
            Tiếp tục sửa
          </button>

          {!processing && resultBlobUrl && (
            <>
              <button
                type="button"
                onClick={handleSaveToArchive}
                disabled={savingArchive || savedArchive}
                className={`flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md border transition-colors ${
                  savedArchive
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                    : 'bg-[#181C24] hover:bg-[#222733] text-slate-200 border-white/[0.1]'
                }`}
              >
                {savingArchive ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : savedArchive ? (
                  <Check className="w-3.5 h-3.5" />
                ) : user ? (
                  <Archive className="w-3.5 h-3.5 text-amber-400" />
                ) : (
                  <LogIn className="w-3.5 h-3.5 text-blue-400" />
                )}
                <span>
                  {savedArchive
                    ? 'Đã lưu vào kho'
                    : user
                      ? 'Lưu vào kho lưu trữ'
                      : 'Đăng nhập để lưu kho'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleDownload}
                className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-md transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tải xuống ảnh</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
