import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Check,
  Download,
  Edit3,
  Film,
  FolderOpen,
  Loader2,
  Play,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  deleteArchiveItem,
  renameArchiveItem,
  subscribeUserArchives,
} from '../lib/firebase.ts';
import { ASPECT_PRESETS, formatBytes, formatTimecode } from '../lib/presets.ts';
import type { VideoArchiveItem } from '../types/video.ts';
import { LoginBox } from './LoginModal.tsx';

interface ArchiveViewProps {
  user: User | null;
  authReady: boolean;
  onOpenEditorWithArchive: (file: File, item: VideoArchiveItem) => Promise<void>;
  onGoToUpload: () => void;
}

type FilterKey = 'all' | 'exported' | 'tiktok' | 'youtube';

export const ArchiveView: React.FC<ArchiveViewProps> = ({
  user,
  authReady,
  onOpenEditorWithArchive,
  onGoToUpload,
}) => {
  const [items, setItems] = useState<VideoArchiveItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<FilterKey>('all');

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  const [previewItem, setPreviewItem] = useState<VideoArchiveItem | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setItems([]);
      setLoading(false);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    const unsubscribe = subscribeUserArchives(
      user.uid,
      (list) => {
        setItems(list);
        setLoading(false);
      },
      (err) => {
        setErrorMsg(err.message);
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [authReady, user]);

  useEffect(() => {
    return () => {
      if (previewBlobUrl) URL.revokeObjectURL(previewBlobUrl);
    };
  }, [previewBlobUrl]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (q && !item.title.toLowerCase().includes(q)) return false;
      if (filter === 'exported' && !item.hasExportedFile) return false;
      if (filter === 'tiktok' && item.aspectPreset !== 'tiktok') return false;
      if (filter === 'youtube' && item.aspectPreset !== 'youtube') return false;
      return true;
    });
  }, [filter, items, search]);

  const fetchArchiveBlob = async (archiveFileId: string): Promise<Blob> => {
    if (!user) throw new Error('Vui lòng đăng nhập.');
    const token = await user.getIdToken();
    const res = await fetch(`/api/archive/${encodeURIComponent(archiveFileId)}`, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) {
      throw new Error('Không tìm thấy tệp video trong kho lưu trữ máy chủ.');
    }
    return await res.blob();
  };

  const handleWatch = async (item: VideoArchiveItem) => {
    setPreviewItem(item);
    setPreviewLoading(true);
    if (previewBlobUrl) {
      URL.revokeObjectURL(previewBlobUrl);
      setPreviewBlobUrl(null);
    }
    try {
      const blob = await fetchArchiveBlob(item.archiveFileId);
      const url = URL.createObjectURL(blob);
      setPreviewBlobUrl(url);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể phát video lưu trữ.'
      );
      setPreviewItem(null);
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDownload = async (item: VideoArchiveItem) => {
    setBusyId(item.id);
    try {
      const blob = await fetchArchiveBlob(item.archiveFileId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName = item.title.replace(/\.mp4$/i, '') || 'clearframe-video';
      a.download = `${safeName}.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể tải tệp video.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenInEditor = async (item: VideoArchiveItem) => {
    setBusyId(item.id);
    try {
      const blob = await fetchArchiveBlob(item.archiveFileId);
      const fileName = item.title.toLowerCase().endsWith('.mp4')
        ? item.title
        : `${item.title}.mp4`;
      const file = new File([blob], fileName, { type: 'video/mp4' });
      await onOpenEditorWithArchive(file, item);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Không thể mở lại video này vào trình chỉnh sửa.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: VideoArchiveItem) => {
    if (!user) return;
    setBusyId(item.id);
    try {
      const token = await user.getIdToken();
      await fetch(`/api/archive/${encodeURIComponent(item.archiveFileId)}`, {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }).catch(() => undefined);
      await deleteArchiveItem(user.uid, item.id);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Không thể xóa mục lưu trữ.'
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleCommitRename = async (item: VideoArchiveItem) => {
    if (!user) return;
    const trimmed = editingTitle.trim();
    if (trimmed && trimmed !== item.title) {
      try {
        await renameArchiveItem(user.uid, item.id, trimmed);
      } catch (err) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Không thể đổi tên video.'
        );
      }
    }
    setEditingId(null);
  };

  if (!authReady) {
    return (
      <div className="flex-1 flex items-center justify-center p-8">
        <Loader2 className="w-6 h-6 animate-spin text-blue-400" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex-1 overflow-y-auto px-6 py-12 flex items-center justify-center">
        <LoginBox
          title="Đăng nhập để mở Kho lưu trữ"
          subtitle="Kho lưu trữ giữ lại các video MP4 bạn đã xóa watermark, khung cắt và cài đặt chỉnh sửa theo tài khoản Google."
        />
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-6 py-8">
      <div className="max-w-6xl mx-auto space-y-6">
        {/* Header & Search/Filter Controls */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-white/[0.08]">
          <div>
            <h1 className="font-display text-2xl font-bold text-white tracking-tight">
              Kho lưu trữ video
            </h1>
            <p className="text-xs text-slate-400 mt-1 tabular-nums">
              {items.length} video đã lưu · {user.email}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm video theo tên..."
                className="pl-8 pr-3 py-1.5 w-56 text-xs bg-[#13161D] border border-white/[0.08] rounded-lg text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#13161D] border border-white/[0.08] rounded-lg">
              {(
                [
                  { id: 'all', label: 'Tất cả' },
                  { id: 'exported', label: 'Đã xuất MP4' },
                  { id: 'tiktok', label: 'TikTok 9:16' },
                  { id: 'youtube', label: 'YouTube 16:9' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    filter === tab.id
                      ? 'bg-blue-600/25 text-blue-300'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {errorMsg && (
          <div className="px-4 py-3 text-xs text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg">
            {errorMsg}
          </div>
        )}

        {/* Loading State */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="bg-[#13161D] border border-white/[0.08] rounded-xl overflow-hidden animate-pulse"
              >
                <div className="aspect-video bg-[#1A1E28]" />
                <div className="p-4 space-y-2.5">
                  <div className="h-4 bg-[#1A1E28] rounded w-2/3" />
                  <div className="h-3 bg-[#1A1E28] rounded w-1/2" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          /* Empty State */
          <div className="py-16 px-6 border border-dashed border-white/15 rounded-xl text-center space-y-4 bg-[#101319]">
            <div className="w-12 h-12 mx-auto rounded-lg bg-[#181C24] border border-white/[0.08] flex items-center justify-center">
              <Film className="w-6 h-6 text-slate-400" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-white">
                {items.length === 0
                  ? 'Kho lưu trữ của bạn đang trống'
                  : 'Không có video nào khớp bộ lọc'}
              </h3>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                {items.length === 0
                  ? 'Sau khi xử lý hoặc xuất video MP4, hãy bấm "Lưu vào kho lưu trữ" để lưu lại thành quả và cấu hình chỉnh sửa.'
                  : 'Thử xóa từ khóa tìm kiếm hoặc chọn bộ lọc khác.'}
              </p>
            </div>
            {items.length === 0 && (
              <button
                type="button"
                onClick={onGoToUpload}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>Xử lý video đầu tiên</span>
              </button>
            )}
          </div>
        ) : (
          /* Populated Archive Grid */
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filteredItems.map((item) => {
              const aspectLabel =
                ASPECT_PRESETS.find((p) => p.id === item.aspectPreset)?.label ||
                'Tùy chỉnh';
              const isBusy = busyId === item.id;

              return (
                <div
                  key={item.id}
                  className="bg-[#13161D] border border-white/[0.08] rounded-xl overflow-hidden flex flex-col"
                >
                  {/* Thumbnail Preview */}
                  <div className="relative aspect-video bg-black border-b border-white/[0.06] overflow-hidden group">
                    {item.thumbnailDataUrl ? (
                      <img
                        src={item.thumbnailDataUrl}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-[#181C24]">
                        <Film className="w-8 h-8 text-slate-600" />
                      </div>
                    )}

                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent" />

                    <button
                      type="button"
                      onClick={() => handleWatch(item)}
                      disabled={isBusy}
                      className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity bg-black/35 cursor-pointer"
                      title="Xem video"
                    >
                      <span className="w-11 h-11 rounded-full bg-white/95 text-slate-900 flex items-center justify-center shadow-lg">
                        <Play className="w-5 h-5 ml-0.5" />
                      </span>
                    </button>

                    <div className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-200 pointer-events-none">
                      <span>
                        {item.outputWidth}×{item.outputHeight}
                      </span>
                      <span>{formatTimecode(item.duration)}</span>
                    </div>
                  </div>

                  {/* Body */}
                  <div className="p-4 flex-1 flex flex-col justify-between gap-4">
                    <div className="space-y-1.5">
                      {editingId === item.id ? (
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleCommitRename(item);
                              if (e.key === 'Escape') setEditingId(null);
                            }}
                            autoFocus
                            className="flex-1 px-2 py-1 text-xs bg-[#181C24] border border-blue-500 rounded text-white focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => void handleCommitRename(item)}
                            className="p-1 text-emerald-400 hover:text-emerald-300"
                            title="Lưu tên"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="text-sm font-semibold text-white truncate">
                            {item.title}
                          </h3>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(item.id);
                              setEditingTitle(item.title);
                            }}
                            title="Đổi tên"
                            className="p-1 text-slate-500 hover:text-slate-200 shrink-0"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}

                      {/* Unboxed Metadata Line (Zero-Pill Discipline) */}
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
                        <span>{aspectLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {item.watermarkCount} vùng xóa
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {formatBytes(item.fileSizeBytes)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {item.hasExportedFile ? 'Đã xuất MP4' : 'Bản nháp'}
                        </span>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/[0.06]">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleWatch(item)}
                          disabled={isBusy}
                          className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-200 bg-[#181C24] hover:bg-[#222733] border border-white/[0.08] rounded-md transition-colors whitespace-nowrap"
                        >
                          <Play className="w-3 h-3" />
                          <span>Xem</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownload(item)}
                          disabled={isBusy}
                          className="flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-md transition-colors whitespace-nowrap"
                        >
                          <Download className="w-3 h-3" />
                          <span>Tải MP4</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleOpenInEditor(item)}
                          disabled={isBusy}
                          className="px-2.5 py-1.5 text-xs text-slate-300 hover:text-white hover:bg-white/[0.05] rounded-md transition-colors whitespace-nowrap"
                        >
                          Sửa tiếp
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(item)}
                          disabled={isBusy}
                          title="Xóa khỏi kho"
                          className="p-1.5 text-slate-400 hover:text-red-400 rounded-md transition-colors"
                        >
                          {isBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Inline Archive Video Player Modal */}
      {previewItem && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-xs p-4"
          onClick={() => {
            setPreviewItem(null);
            if (previewBlobUrl) {
              URL.revokeObjectURL(previewBlobUrl);
              setPreviewBlobUrl(null);
            }
          }}
        >
          <div
            className="w-full max-w-3xl bg-[#13161D] border border-white/[0.12] rounded-xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/[0.08]">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-white truncate">
                  {previewItem.title}
                </h3>
                <p className="text-xs font-mono tabular-nums text-slate-400">
                  {previewItem.outputWidth} × {previewItem.outputHeight} px ·{' '}
                  {formatBytes(previewItem.fileSizeBytes)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPreviewItem(null);
                  if (previewBlobUrl) {
                    URL.revokeObjectURL(previewBlobUrl);
                    setPreviewBlobUrl(null);
                  }
                }}
                className="p-1.5 text-slate-400 hover:text-white rounded-md"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-black aspect-video max-h-[70vh] flex items-center justify-center">
              {previewLoading || !previewBlobUrl ? (
                <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
              ) : (
                <video
                  src={previewBlobUrl}
                  controls
                  autoPlay
                  playsInline
                  className="w-full h-full object-contain"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
