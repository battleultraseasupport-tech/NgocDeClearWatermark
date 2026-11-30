import React, { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Archive,
  Check,
  Crop,
  Download,
  Eraser,
  Film,
  FolderOpen,
  Loader2,
  LogOut,
  Upload,
} from 'lucide-react';
import { ArchiveView } from './components/ArchiveView.tsx';
import { CropResolutionPanel } from './components/CropResolutionPanel.tsx';
import { ExportModal } from './components/ExportModal.tsx';
import { ImageExportModal } from './components/ImageExportModal.tsx';
import { ImageStage } from './components/ImageStage.tsx';
import { LoginModal } from './components/LoginModal.tsx';
import { VideoStage } from './components/VideoStage.tsx';
import { WatermarkPanel } from './components/WatermarkPanel.tsx';
import {
  auth,
  ensureUserProfile,
  saveArchiveItem,
  signOutUser,
} from './lib/firebase.ts';
import {
  ASPECT_PRESETS,
  computeInitialCropForAspect,
  computeOutputDimensions,
  formatBytes,
  formatTimecode,
} from './lib/presets.ts';
import type {
  AspectPresetId,
  BrushStroke,
  CropRect,
  OutputSettings,
  VideoArchiveItem,
  VideoMetadata,
  WatermarkRegion,
} from './types/video.ts';

function readMediaFileMetadata(
  url: string,
  name: string,
  sizeBytes: number,
  fileType: string
): Promise<{ metadata: VideoMetadata; thumbnailDataUrl: string }> {
  return new Promise((resolve, reject) => {
    const isVideo =
      fileType.startsWith('video/') || name.toLowerCase().endsWith('.mp4');

    if (isVideo) {
      const v = document.createElement('video');
      v.preload = 'auto';
      v.muted = true;
      v.playsInline = true;

      const cleanup = () => {
        v.removeAttribute('src');
        v.load();
      };

      v.onloadeddata = () => {
        const width = v.videoWidth || 1280;
        const height = v.videoHeight || 720;
        const duration =
          Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 5;

        let thumbnailDataUrl = '';
        try {
          const tw = 320;
          const th = Math.max(2, Math.round((tw * height) / width));
          const canvas = document.createElement('canvas');
          canvas.width = tw;
          canvas.height = th;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(v, 0, 0, tw, th);
            thumbnailDataUrl = canvas.toDataURL('image/jpeg', 0.72);
          }
        } catch {
          thumbnailDataUrl = '';
        }

        cleanup();
        resolve({
          metadata: {
            name,
            sizeBytes,
            width,
            height,
            duration,
            fps: 30,
            mediaType: 'video',
          },
          thumbnailDataUrl,
        });
      };

      v.onerror = () => {
        cleanup();
        reject(
          new Error('Không thể đọc tệp video. Hãy kiểm tra lại định dạng tệp.')
        );
      };
      v.src = url;
    } else {
      const img = new Image();
      img.onload = () => {
        const width = img.naturalWidth || 1280;
        const height = img.naturalHeight || 720;

        let thumbnailDataUrl = '';
        try {
          const tw = 320;
          const th = Math.max(2, Math.round((tw * height) / width));
          const canvas = document.createElement('canvas');
          canvas.width = tw;
          canvas.height = th;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(img, 0, 0, tw, th);
            thumbnailDataUrl = canvas.toDataURL('image/jpeg', 0.72);
          }
        } catch {
          thumbnailDataUrl = '';
        }

        resolve({
          metadata: {
            name,
            sizeBytes,
            width,
            height,
            duration: 0,
            fps: 0,
            mediaType: 'image',
          },
          thumbnailDataUrl,
        });
      };
      img.onerror = () =>
        reject(new Error('Không thể đọc tệp ảnh. Hãy chọn file PNG hoặc JPG.'));
      img.src = url;
    }
  });
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [showLoginModal, setShowLoginModal] = useState(false);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [activeView, setActiveView] = useState<'editor' | 'archive'>('editor');

  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [metadata, setMetadata] = useState<VideoMetadata | null>(null);
  const [thumbnailDataUrl, setThumbnailDataUrl] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  const [inspectorTab, setInspectorTab] = useState<'watermark' | 'crop' | 'brush'>('watermark');
  const [watermarks, setWatermarks] = useState<WatermarkRegion[]>([]);
  const [selectedWatermarkId, setSelectedWatermarkId] = useState<string | null>(null);

  const [aspectPreset, setAspectPreset] = useState<AspectPresetId>('original');
  const [crop, setCrop] = useState<CropRect>({ x: 0, y: 0, width: 1280, height: 720 });
  const [outputSettings, setOutputSettings] = useState<OutputSettings>({
    resolutionPreset: '1080p',
    width: 1920,
    height: 1080,
    crf: 18,
    keepAudio: true,
  });
  const [customWidth, setCustomWidth] = useState(1080);
  const [customHeight, setCustomHeight] = useState(1920);
  const [lockCustomRatio, setLockCustomRatio] = useState(true);

  const [showExportModal, setShowExportModal] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftSavedNotice, setDraftSavedNotice] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (currentUser) {
        void ensureUserProfile(currentUser).catch((err) => {
          console.error(err);
        });
      }
    });
    return () => unsubscribe();
  }, []);

  const loadFileIntoEditor = useCallback(
    async (
      file: File,
      presetWatermarks?: WatermarkRegion[],
      presetCrop?: CropRect,
      presetAspect?: AspectPresetId
    ) => {
      setUploadError(null);
      const isVideo =
        file.type.startsWith('video/') ||
        file.name.toLowerCase().endsWith('.mp4');
      const isImage =
        file.type.startsWith('image/') ||
        /\.(png|jpg|jpeg|webp|avif)$/i.test(file.name);

      if (!isVideo && !isImage) {
        setUploadError('Vui lòng chọn tệp video MP4 hoặc tệp ảnh hợp lệ.');
        return;
      }

      const nextUrl = URL.createObjectURL(file);
      try {
        const { metadata: meta, thumbnailDataUrl: thumb } =
          await readMediaFileMetadata(nextUrl, file.name, file.size, file.type);
        if (mediaUrl) URL.revokeObjectURL(mediaUrl);

        setMediaFile(file);
        setMediaUrl(nextUrl);
        setMetadata(meta);
        setThumbnailDataUrl(thumb);
        setAspectPreset(presetAspect || 'original');
        setCrop(
          presetCrop || { x: 0, y: 0, width: meta.width, height: meta.height }
        );
        setCustomWidth(meta.width);
        setCustomHeight(meta.height);
        setOutputSettings({
          resolutionPreset: 'source',
          width: meta.width,
          height: meta.height,
          crf: 18,
          keepAudio: true,
        });

        if (presetWatermarks) {
          setWatermarks(presetWatermarks);
          setSelectedWatermarkId(presetWatermarks[0]?.id ?? null);
        } else {
          const defaultWm: WatermarkRegion = {
            id: crypto.randomUUID(),
            label: 'Watermark 1',
            x: Math.max(16, Math.round(meta.width * 0.72)),
            y: Math.max(16, Math.round(meta.height * 0.05)),
            width: Math.max(40, Math.round(meta.width * 0.22)),
            height: Math.max(24, Math.round(meta.height * 0.08)),
            mode: 'sharp-texture',
            sharpness: 68,
            searchRadius: 36,
            alphaStrength: 45,
          };
          setWatermarks([defaultWm]);
          setSelectedWatermarkId(defaultWm.id);
        }
        setInspectorTab('watermark');
        setActiveView('editor');
        setDraftSavedNotice(false);
      } catch (err) {
        URL.revokeObjectURL(nextUrl);
        setUploadError(
          err instanceof Error ? err.message : 'Không thể mở tệp media.'
        );
      }
    },
    [mediaUrl]
  );

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void loadFileIntoEditor(file);
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDraggingOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void loadFileIntoEditor(file);
  };

  const handleAddWatermark = () => {
    if (!metadata) return;
    const id = crypto.randomUUID();
    const w = Math.max(40, Math.round(metadata.width * 0.18));
    const h = Math.max(24, Math.round(metadata.height * 0.08));
    const next: WatermarkRegion = {
      id,
      label: `Watermark ${watermarks.length + 1}`,
      x: Math.round((metadata.width - w) / 2),
      y: Math.round((metadata.height - h) / 2),
      width: w,
      height: h,
      mode: 'sharp-texture',
      sharpness: 68,
      searchRadius: 36,
      alphaStrength: 45,
    };
    setWatermarks((prev) => [...prev, next]);
    setSelectedWatermarkId(id);
    setInspectorTab('watermark');
  };

  const handleCreateWatermarkFromCanvas = (rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => {
    const id = crypto.randomUUID();
    const next: WatermarkRegion = {
      id,
      label: `Watermark ${watermarks.length + 1}`,
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      mode: 'sharp-texture',
      sharpness: 68,
      searchRadius: 36,
      alphaStrength: 45,
    };
    setWatermarks((prev) => [...prev, next]);
    setSelectedWatermarkId(id);
    setInspectorTab('watermark');
  };

  const handleUpdateWatermark = useCallback(
    (id: string, patch: Partial<WatermarkRegion>) => {
      setWatermarks((prev) =>
        prev.map((w) => (w.id === id ? { ...w, ...patch } : w))
      );
    },
    []
  );

  const handleAddBrushStroke = useCallback(
    (regionId: string, stroke: BrushStroke) => {
      setWatermarks((prev) =>
        prev.map((wm) => {
          if (wm.id === regionId) {
            const strokes = wm.brushStrokes ? [...wm.brushStrokes, stroke] : [stroke];
            return { ...wm, brushStrokes: strokes };
          }
          return wm;
        })
      );
    },
    []
  );

  const handleDeleteWatermark = (id: string) => {
    setWatermarks((prev) => {
      const filtered = prev.filter((w) => w.id !== id);
      if (selectedWatermarkId === id) {
        setSelectedWatermarkId(filtered[0]?.id ?? null);
      }
      return filtered;
    });
  };

  const handleSelectAspect = (presetId: AspectPresetId) => {
    if (!metadata) return;
    setAspectPreset(presetId);
    if (presetId === 'free') return;

    const preset = ASPECT_PRESETS.find((p) => p.id === presetId);
    const ratio =
      presetId === 'original'
        ? metadata.width / metadata.height
        : preset?.ratio ?? null;

    const nextCrop = computeInitialCropForAspect(
      metadata.width,
      metadata.height,
      ratio
    );
    setCrop(nextCrop);
    setInspectorTab('crop');
  };

  const handleResetCrop = () => {
    if (!metadata) return;
    setAspectPreset('original');
    setCrop({ x: 0, y: 0, width: metadata.width, height: metadata.height });
  };

  const lockedAspectRatio = (() => {
    if (!metadata || aspectPreset === 'free') return null;
    if (aspectPreset === 'original') return metadata.width / metadata.height;
    return ASPECT_PRESETS.find((p) => p.id === aspectPreset)?.ratio ?? null;
  })();

  const finalOutputDims = computeOutputDimensions(
    crop.width,
    crop.height,
    outputSettings.resolutionPreset,
    customWidth,
    customHeight
  );

  const handleSaveDraftToArchive = async () => {
    if (!mediaFile || !metadata) return;
    if (!user) {
      setShowLoginModal(true);
      return;
    }

    setSavingDraft(true);
    setUploadError(null);
    try {
      const token = await user.getIdToken();
      const formData = new FormData();
      formData.append('video', mediaFile);
      const resp = await fetch('/api/archive/upload', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
        body: formData,
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || 'Không thể tải file lên kho lưu trữ.');
      }
      const { archiveFileId, sizeBytes } = (await resp.json()) as {
        archiveFileId: string;
        sizeBytes: number;
      };

      await saveArchiveItem(user, {
        id: archiveFileId,
        title: metadata.name.replace(/\.[^/.]+$/, '') || 'Media chưa đặt tên',
        sourceWidth: metadata.width,
        sourceHeight: metadata.height,
        outputWidth: finalOutputDims.width,
        outputHeight: finalOutputDims.height,
        aspectPreset,
        duration: metadata.duration,
        fileSizeBytes: sizeBytes || metadata.sizeBytes,
        hasExportedFile: false,
        archiveFileId,
        thumbnailDataUrl,
        watermarkCount: watermarks.length,
        watermarks,
        crop,
        mediaType: metadata.mediaType,
      });

      setDraftSavedNotice(true);
      setTimeout(() => setDraftSavedNotice(false), 3000);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Không thể lưu bản nháp vào kho.'
      );
    } finally {
      setSavingDraft(false);
    }
  };

  const handleOpenArchiveInEditor = async (
    file: File,
    item: VideoArchiveItem
  ) => {
    await loadFileIntoEditor(
      file,
      item.watermarks || [],
      item.crop,
      item.aspectPreset || 'original'
    );
  };

  const triggerOpenFile = () => {
    setActiveView('editor');
    fileInputRef.current?.click();
  };

  return (
    <div className="min-h-screen h-screen flex flex-col bg-[#0B0D11] text-[#F3F4F6] overflow-hidden">
      <input
        ref={fileInputRef}
        type="file"
        accept="video/mp4,video/*,image/png,image/jpeg,image/webp,image/avif"
        onChange={handleFileInputChange}
        className="hidden"
      />

      {/* Top Navigation Bar (3-zone contract) */}
      <header className="h-14 shrink-0 px-6 border-b border-white/[0.08] bg-[#0F1218] flex items-center justify-between gap-8 relative z-30">
        {/* Zone 1: Single-element brand wordmark */}
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            setActiveView('editor');
          }}
          className="font-display text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          Ngọc Đế
        </a>

        {/* Zone 2: Clean single-line workflow links */}
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
          <button
            type="button"
            onClick={() => setActiveView('editor')}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              activeView === 'editor'
                ? 'text-white underline underline-offset-8 decoration-blue-400 decoration-2'
                : 'hover:text-white'
            }`}
          >
            Trình chỉnh sửa
          </button>
          <button
            type="button"
            onClick={() => {
              if (metadata) {
                setActiveView('editor');
                setInspectorTab('watermark');
              }
            }}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              activeView === 'editor' && metadata && inspectorTab === 'watermark'
                ? 'text-amber-300'
                : metadata
                  ? 'hover:text-white'
                  : 'opacity-45 cursor-default'
            }`}
          >
            Xóa watermark
          </button>
          <button
            type="button"
            onClick={() => {
              if (metadata) {
                setActiveView('editor');
                setInspectorTab('crop');
              }
            }}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              activeView === 'editor' && metadata && inspectorTab === 'crop'
                ? 'text-blue-300'
                : metadata
                  ? 'hover:text-white'
                  : 'opacity-45 cursor-default'
            }`}
          >
            Cắt khung &amp; Tỷ lệ
          </button>
          <button
            type="button"
            onClick={() => setActiveView('archive')}
            className={`transition-colors whitespace-nowrap shrink-0 ${
              activeView === 'archive'
                ? 'text-white underline underline-offset-8 decoration-blue-400 decoration-2'
                : 'hover:text-white'
            }`}
          >
            Kho lưu trữ
          </button>

          {/* Account / Google Login Button */}
          <div className="relative">
            {user ? (
              <button
                type="button"
                onClick={() => setShowAccountMenu((v) => !v)}
                className="flex items-center gap-2 text-slate-200 hover:text-white transition-colors whitespace-nowrap shrink-0"
              >
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Avatar'}
                    referrerPolicy="no-referrer"
                    className="w-5 h-5 rounded-full object-cover border border-white/20"
                  />
                ) : null}
                <span className="max-w-[130px] truncate">
                  {user.displayName || user.email?.split('@')[0]}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setShowLoginModal(true)}
                className="flex items-center gap-2 px-3 py-1.5 text-xs font-semibold text-slate-900 bg-white hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <svg className="w-3.5 h-3.5 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                <span>Đăng nhập Google</span>
              </button>
            )}

            {showAccountMenu && user && (
              <div
                className="absolute right-0 top-9 w-64 bg-[#13161D] border border-white/[0.12] rounded-xl shadow-2xl p-3 space-y-2.5 z-50"
                onMouseLeave={() => setShowAccountMenu(false)}
              >
                <div className="px-2 py-1.5 border-b border-white/[0.08]">
                  <div className="text-xs font-semibold text-white truncate">
                    {user.displayName || 'Người dùng'}
                  </div>
                  <div className="text-[11px] text-slate-400 truncate mt-0.5">
                    {user.email}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountMenu(false);
                    setActiveView('archive');
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 text-xs text-slate-200 hover:bg-white/[0.05] rounded-md transition-colors text-left"
                >
                  <Archive className="w-3.5 h-3.5 text-blue-400" />
                  <span>Mở kho lưu trữ</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAccountMenu(false);
                    void signOutUser();
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 text-xs text-red-300 hover:bg-red-500/10 rounded-md transition-colors text-left"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Đăng xuất</span>
                </button>
              </div>
            )}
          </div>
        </nav>

        {/* Zone 3: Single primary CTA */}
        <div className="flex items-center shrink-0">
          {metadata && activeView === 'editor' ? (
            <button
              type="button"
              onClick={() => setShowExportModal(true)}
              className="flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Xuất {metadata.mediaType === 'image' ? 'ảnh' : 'video'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={triggerOpenFile}
              className="flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Tải lên MP4 hoặc Ảnh</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Content Switch: Archive vs Editor */}
      {activeView === 'archive' ? (
        <ArchiveView
          user={user}
          authReady={authReady}
          onOpenEditorWithArchive={handleOpenArchiveInEditor}
          onGoToUpload={() => setActiveView('editor')}
        />
      ) : !metadata || !mediaUrl ? (
        <main className="flex-1 overflow-y-auto px-6 py-10 flex flex-col items-center justify-center">
          <div className="w-full max-w-5xl space-y-10">
            <div className="flex flex-col md:flex-row md:items-end justify-between gap-6">
              <div className="max-w-2xl space-y-3">
                <h1
                  className="font-display text-3xl sm:text-4xl font-bold tracking-tight text-white leading-tight"
                  style={{ textWrap: 'balance' }}
                >
                  Xóa watermark sắc nét, cắt khung TikTok &amp; YouTube cho Video và Ảnh
                </h1>
                <p className="text-sm sm:text-base text-slate-400 leading-relaxed">
                  Tái tạo kết cấu từng pixel theo vùng xung quanh để xóa logo trên
                  video MP4 và tệp ảnh (PNG, JPG) mà không làm mờ nhòe.
                </p>
              </div>

              <div className="flex items-center gap-3 shrink-0 md:hidden">
                <button
                  type="button"
                  onClick={() => setActiveView('archive')}
                  className="px-4 py-2 text-xs font-medium text-slate-200 bg-[#181C24] border border-white/[0.1] rounded-lg"
                >
                  Kho lưu trữ
                </button>
                {!user && (
                  <button
                    type="button"
                    onClick={() => setShowLoginModal(true)}
                    className="px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-lg"
                  >
                    Đăng nhập Google
                  </button>
                )}
              </div>
            </div>

            {uploadError && (
              <div className="px-4 py-3 text-xs text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg">
                {uploadError}
              </div>
            )}

            {/* Drag & Drop Media Area */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingOver(true);
              }}
              onDragLeave={() => setIsDraggingOver(false)}
              onDrop={handleDrop}
              className={`p-10 rounded-xl border border-dashed transition-colors flex flex-col items-center justify-center text-center ${
                isDraggingOver
                  ? 'border-blue-400 bg-blue-500/10'
                  : 'border-white/15 bg-[#11151D] hover:border-white/25'
              }`}
            >
              <div className="w-12 h-12 rounded-lg bg-[#181D27] border border-white/[0.08] flex items-center justify-center mb-4">
                <Film className="w-6 h-6 text-blue-400" />
              </div>
              <h2 className="text-base font-semibold text-white">
                Kéo thả tệp Video MP4 hoặc Ảnh (PNG, JPG) vào đây
              </h2>
              <p className="text-xs text-slate-400 mt-1.5 max-w-md">
                Hỗ trợ tệp video MP4 và ảnh tĩnh. Xử lý trực tiếp với bản xem
                trước Trước / Sau và kính lúp 2.5× chính xác.
              </p>

              <div className="flex flex-wrap items-center justify-center gap-3 mt-6">
                <button
                  type="button"
                  onClick={triggerOpenFile}
                  className="flex items-center gap-2 px-5 py-2.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors whitespace-nowrap"
                >
                  <FolderOpen className="w-4 h-4" />
                  <span>Tải lên Video hoặc Ảnh</span>
                </button>
              </div>
            </div>

            {/* Clean 3-column capability strip */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8 pt-4 border-t border-white/[0.08]">
              <div className="space-y-1.5">
                <h3 className="text-sm font-semibold text-white">
                  01. Xóa sạch cho Video &amp; Ảnh
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Kết hợp ghép mẫu kết cấu sắc nét và tách lớp logo cho cả tệp
                  video MP4 lẫn ảnh PNG, JPG mà không gây mờ nhòe.
                </p>
              </div>
              <div className="space-y-1.5">
                <h3 className="text-sm font-semibold text-white">
                  02. Định vị chính xác từng pixel
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Vẽ nhiều vùng watermark trên khung hình, phóng đại 2.5× và tinh
                  chỉnh tọa độ X, Y, Rộng, Cao từng 1px.
                </p>
              </div>
              <div className="space-y-1.5">
                <h3 className="text-sm font-semibold text-white">
                  03. Đăng nhập Google &amp; Kho lưu trữ
                </h3>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Đăng nhập trực tiếp bằng tài khoản Google để lưu trữ và quản lý
                  video, ảnh cá nhân an toàn trên mây.
                </p>
              </div>
            </div>
          </div>
        </main>
      ) : (
        <main className="flex-1 min-h-0 flex flex-col lg:flex-row">
          {/* Left / Main Media Stage Column */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col">
            <div className="px-4 py-2 border-b border-white/[0.08] bg-[#0D1016] flex items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-xs text-slate-400 min-w-0 truncate">
                <span className="font-medium text-slate-200 truncate">
                  {metadata.name}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums shrink-0">
                  {metadata.width}×{metadata.height}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums shrink-0">
                  {formatBytes(metadata.sizeBytes)}
                </span>
                <span aria-hidden="true">·</span>
                <span className="uppercase text-[10px] px-1.5 py-0.5 bg-blue-500/25 text-blue-300 rounded font-mono">
                  {metadata.mediaType === 'image' ? 'Ảnh' : 'Video'}
                </span>
              </div>

              <button
                type="button"
                onClick={triggerOpenFile}
                className="text-xs text-blue-400 hover:text-blue-300 transition-colors whitespace-nowrap shrink-0"
              >
                Đổi file khác
              </button>
            </div>

            {uploadError && (
              <div className="mx-4 mt-2 px-3 py-2 text-xs text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg">
                {uploadError}
              </div>
            )}

            <div className="flex-1 min-h-0">
              {metadata.mediaType === 'image' ? (
                <ImageStage
                  imageUrl={mediaUrl}
                  metadata={metadata}
                  watermarks={watermarks}
                  selectedWatermarkId={selectedWatermarkId}
                  onSelectWatermark={(id) => {
                    setSelectedWatermarkId(id);
                    if (id) setInspectorTab('watermark');
                  }}
                  onUpdateWatermark={handleUpdateWatermark}
                  onCreateWatermark={handleCreateWatermarkFromCanvas}
                  onAddBrushStroke={handleAddBrushStroke}
                  crop={crop}
                  lockedAspectRatio={lockedAspectRatio}
                  onUpdateCrop={setCrop}
                  activeTool={inspectorTab}
                  onChangeTool={setInspectorTab}
                />
              ) : (
                <VideoStage
                  videoUrl={mediaUrl}
                  metadata={metadata}
                  watermarks={watermarks}
                  selectedWatermarkId={selectedWatermarkId}
                  onSelectWatermark={(id) => {
                    setSelectedWatermarkId(id);
                    if (id) setInspectorTab('watermark');
                  }}
                  onUpdateWatermark={handleUpdateWatermark}
                  onCreateWatermark={handleCreateWatermarkFromCanvas}
                  onAddBrushStroke={handleAddBrushStroke}
                  crop={crop}
                  lockedAspectRatio={lockedAspectRatio}
                  onUpdateCrop={setCrop}
                  activeTool={inspectorTab}
                  onChangeTool={setInspectorTab}
                />
              )}
            </div>
          </div>

          {/* Right Precision Inspector Sidebar */}
          <aside className="w-full lg:w-[372px] shrink-0 border-t lg:border-t-0 lg:border-l border-white/[0.08] bg-[#0F1218] flex flex-col min-h-0">
            {/* Inspector Tab Switcher */}
            <div className="p-2.5 border-b border-white/[0.08] grid grid-cols-2 gap-1.5 bg-[#101319] shrink-0">
              <button
                type="button"
                onClick={() => setInspectorTab('watermark')}
                className={`flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  inspectorTab === 'watermark'
                    ? 'bg-amber-500/18 text-amber-300 border border-amber-500/35'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                <Eraser className="w-3.5 h-3.5" />
                <span>Xóa Watermark ({watermarks.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setInspectorTab('crop')}
                className={`flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  inspectorTab === 'crop'
                    ? 'bg-blue-600/20 text-blue-300 border border-blue-500/35'
                    : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                <Crop className="w-3.5 h-3.5" />
                <span>Cắt &amp; Độ phân giải</span>
              </button>
            </div>

            {/* Scrollable Panel Content */}
            <div className="flex-1 overflow-y-auto">
              {inspectorTab === 'watermark' ? (
                <WatermarkPanel
                  metadata={metadata}
                  watermarks={watermarks}
                  selectedId={selectedWatermarkId}
                  onSelect={setSelectedWatermarkId}
                  onAdd={handleAddWatermark}
                  onUpdate={handleUpdateWatermark}
                  onDelete={handleDeleteWatermark}
                />
              ) : (
                <CropResolutionPanel
                  metadata={metadata}
                  aspectPreset={aspectPreset}
                  onSelectAspect={handleSelectAspect}
                  crop={crop}
                  onUpdateCrop={setCrop}
                  onResetCrop={handleResetCrop}
                  output={outputSettings}
                  onUpdateOutput={(patch) =>
                    setOutputSettings((prev) => ({ ...prev, ...patch }))
                  }
                  customWidth={customWidth}
                  customHeight={customHeight}
                  lockCustomRatio={lockCustomRatio}
                  onChangeCustomSize={(w, h) => {
                    setCustomWidth(w);
                    setCustomHeight(h);
                  }}
                  onToggleLockCustomRatio={() =>
                    setLockCustomRatio((v) => !v)
                  }
                  watermarks={watermarks}
                />
              )}
            </div>

            {/* Export & Archive Footer */}
            <div className="p-4 border-t border-white/[0.08] bg-[#101319] space-y-2.5 shrink-0">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Đầu ra dự kiến</span>
                <span className="font-mono tabular-nums text-slate-200">
                  {finalOutputDims.width} × {finalOutputDims.height} px ·{' '}
                  {metadata.mediaType === 'image' ? 'Ảnh' : 'MP4'}
                </span>
              </div>

              <button
                type="button"
                onClick={() => setShowExportModal(true)}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-4 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
              >
                <Download className="w-4 h-4" />
                <span>Xuất {metadata.mediaType === 'image' ? 'ảnh' : 'video'} đã xử lý</span>
              </button>

              <button
                type="button"
                onClick={handleSaveDraftToArchive}
                disabled={savingDraft}
                className={`w-full flex items-center justify-center gap-2 py-2 px-4 text-xs font-medium rounded-lg border transition-colors ${
                  draftSavedNotice
                    ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                    : 'bg-[#181C24] hover:bg-[#222733] border-white/[0.08] text-slate-200'
                }`}
              >
                {savingDraft ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : draftSavedNotice ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Archive className="w-3.5 h-3.5 text-amber-400" />
                )}
                <span>
                  {draftSavedNotice
                    ? 'Đã lưu vào kho lưu trữ'
                    : user
                      ? 'Lưu vào kho lưu trữ'
                      : 'Đăng nhập để lưu vào kho'}
                </span>
              </button>
            </div>
          </aside>
        </main>
      )}

      {showExportModal && mediaFile && metadata && (
        metadata.mediaType === 'image' ? (
          <ImageExportModal
            file={mediaFile}
            metadata={metadata}
            aspectPreset={aspectPreset}
            watermarks={watermarks}
            crop={crop}
            outputWidth={finalOutputDims.width}
            outputHeight={finalOutputDims.height}
            outputLabel={`${finalOutputDims.width} × ${finalOutputDims.height} px · ${watermarks.length} vùng xóa · Ảnh`}
            user={user}
            onRequestLogin={() => setShowLoginModal(true)}
            onSavedToArchive={() => {}}
            onClose={() => setShowExportModal(false)}
          />
        ) : (
          <ExportModal
            file={mediaFile}
            metadata={metadata}
            aspectPreset={aspectPreset}
            config={{
              watermarks,
              crop,
              output: {
                width: finalOutputDims.width,
                height: finalOutputDims.height,
                crf: outputSettings.crf,
                keepAudio: outputSettings.keepAudio,
              },
            }}
            outputLabel={`${finalOutputDims.width} × ${finalOutputDims.height} px · ${watermarks.length} vùng xóa · H.264 MP4`}
            user={user}
            thumbnailDataUrl={thumbnailDataUrl}
            onRequestLogin={() => setShowLoginModal(true)}
            onSavedToArchive={() => {}}
            onClose={() => setShowExportModal(false)}
          />
        )
      )}

      {showLoginModal && (
        <LoginModal onClose={() => setShowLoginModal(false)} />
      )}
    </div>
  );
}
