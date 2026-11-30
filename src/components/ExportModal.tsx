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
import { saveArchiveItem } from '../lib/firebase.ts';
import { formatBytes } from '../lib/presets.ts';
import type {
  AspectPresetId,
  ProcessJobConfig,
  ProcessJobStatus,
  VideoMetadata,
} from '../types/video.ts';

interface ExportModalProps {
  file: File;
  metadata: VideoMetadata;
  aspectPreset: AspectPresetId;
  config: ProcessJobConfig;
  outputLabel: string;
  user: User | null;
  thumbnailDataUrl: string;
  onRequestLogin: () => void;
  onSavedToArchive: () => void;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  file,
  metadata,
  aspectPreset,
  config,
  outputLabel,
  user,
  thumbnailDataUrl,
  onRequestLogin,
  onSavedToArchive,
  onClose,
}) => {
  const [uploadPct, setUploadPct] = useState(0);
  const [phase, setPhase] = useState<'uploading' | 'processing'>('uploading');
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<ProcessJobStatus | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savingArchive, setSavingArchive] = useState(false);
  const [savedArchive, setSavedArchive] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);

  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const formData = new FormData();
    formData.append('video', file);
    formData.append('config', JSON.stringify(config));

    const xhr = new XMLHttpRequest();
    xhrRef.current = xhr;

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        setUploadPct(Math.round((e.loaded / e.total) * 100));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText);
          setJobId(data.jobId);
          setPhase('processing');
        } catch {
          setErrorMsg('Phản hồi máy chủ không hợp lệ.');
        }
      } else {
        try {
          const err = JSON.parse(xhr.responseText);
          setErrorMsg(err.error || 'Không thể tải video lên máy chủ.');
        } catch {
          setErrorMsg('Không thể tải video lên máy chủ.');
        }
      }
    };

    xhr.onerror = () => {
      setErrorMsg('Lỗi kết nối mạng khi tải video lên.');
    };

    xhr.open('POST', '/api/process-video');
    xhr.send(formData);

    return () => {
      xhr.abort();
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, [config, file]);

  useEffect(() => {
    if (!jobId) return;

    const poll = async () => {
      try {
        const res = await fetch(`/api/jobs/${jobId}`);
        if (!res.ok) return;
        const data: ProcessJobStatus = await res.json();
        setJobStatus(data);
        if (
          data.status === 'completed' ||
          data.status === 'error' ||
          data.status === 'cancelled'
        ) {
          if (pollTimerRef.current) {
            clearInterval(pollTimerRef.current);
            pollTimerRef.current = null;
          }
          if (data.status === 'error') {
            setErrorMsg(data.error || data.message);
          }
        }
      } catch {
        // transient network retry on next tick
      }
    };

    void poll();
    pollTimerRef.current = setInterval(poll, 350);

    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, [jobId]);

  const handleCancel = async () => {
    if (phase === 'uploading' && xhrRef.current) {
      xhrRef.current.abort();
      onClose();
      return;
    }
    if (jobId && jobStatus?.status !== 'completed') {
      try {
        await fetch(`/api/jobs/${jobId}/cancel`, { method: 'POST' });
      } catch {
        // ignore
      }
    }
    onClose();
  };

  const handleSaveToArchive = async () => {
    if (!user) {
      onRequestLogin();
      return;
    }
    if (!jobId) return;

    setSavingArchive(true);
    setArchiveError(null);
    try {
      const token = await user.getIdToken();
      const resp = await fetch(`/api/archive/save-job/${jobId}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || 'Không thể lưu video vào máy chủ lưu trữ.');
      }
      const { archiveFileId, sizeBytes } = (await resp.json()) as {
        archiveFileId: string;
        sizeBytes: number;
      };

      await saveArchiveItem(user, {
        id: archiveFileId,
        title: metadata.name.replace(/\.mp4$/i, '') || 'Video đã xóa watermark',
        sourceWidth: metadata.width,
        sourceHeight: metadata.height,
        outputWidth: config.output.width,
        outputHeight: config.output.height,
        aspectPreset,
        duration: metadata.duration,
        fileSizeBytes: sizeBytes || jobStatus?.outputSizeBytes || metadata.sizeBytes,
        hasExportedFile: true,
        archiveFileId,
        thumbnailDataUrl,
        watermarkCount: config.watermarks.length,
        watermarks: config.watermarks,
        crop: config.crop,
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

  const isCompleted = jobStatus?.status === 'completed' && jobId;
  const pct =
    phase === 'uploading' ? uploadPct : jobStatus?.progress ?? 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4">
      <div className="w-full max-w-xl bg-[#13161D] border border-white/[0.12] rounded-xl shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.08]">
          <div>
            <h3 className="text-base font-semibold text-white">
              {isCompleted
                ? 'Video đã xử lý xong'
                : errorMsg
                  ? 'Không thể hoàn tất xuất video'
                  : 'Đang xuất video MP4'}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5 font-mono tabular-nums">
              {outputLabel}
            </p>
          </div>
          <button
            type="button"
            onClick={handleCancel}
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
          ) : isCompleted ? (
            <div className="space-y-4">
              <div className="rounded-lg overflow-hidden bg-black border border-white/[0.08] aspect-video max-h-[320px] flex items-center justify-center">
                <video
                  src={`/api/jobs/${jobId}/download?inline=1`}
                  controls
                  autoPlay
                  playsInline
                  className="w-full h-full object-contain"
                />
              </div>

              <div className="flex items-center justify-between gap-4 text-xs text-slate-300">
                <div className="flex items-center gap-2 text-emerald-400">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Đã xóa watermark sắc nét &amp; cắt khung MP4</span>
                </div>
                {jobStatus.outputSizeBytes && (
                  <span className="font-mono tabular-nums text-slate-400">
                    {formatBytes(jobStatus.outputSizeBytes)}
                  </span>
                )}
              </div>

              {archiveError && (
                <div className="px-3 py-2 text-xs text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg">
                  {archiveError}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-3 py-2">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center gap-2 text-slate-200">
                  <Loader2 className="w-4 h-4 animate-spin text-blue-400" />
                  <span>
                    {phase === 'uploading'
                      ? 'Đang tải video lên bộ xử lý...'
                      : jobStatus?.message || 'Đang xử lý video...'}
                  </span>
                </div>
                <span className="font-mono tabular-nums text-white font-medium">
                  {pct}%
                </span>
              </div>

              <div className="w-full h-2 bg-[#1D222D] rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-500 transition-[width] duration-200"
                  style={{ width: `${Math.max(2, pct)}%` }}
                />
              </div>

              {phase === 'processing' &&
                jobStatus &&
                jobStatus.totalFrames > 0 && (
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-400">
                    <span>
                      Khung hình: {jobStatus.currentFrame} /{' '}
                      {jobStatus.totalFrames}
                    </span>
                    <span>H.264 · MP4</span>
                  </div>
                )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2.5 px-5 py-3.5 border-t border-white/[0.08] bg-[#101319]">
          {isCompleted ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-medium text-slate-300 bg-[#181C24] hover:bg-[#222733] border border-white/[0.08] rounded-md transition-colors"
              >
                Tiếp tục sửa
              </button>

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

              <a
                href={`/api/jobs/${jobId}/download`}
                download
                className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-md transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tải xuống MP4</span>
              </a>
            </>
          ) : (
            <button
              type="button"
              onClick={handleCancel}
              className="px-4 py-2 text-xs font-medium text-slate-300 bg-[#181C24] hover:bg-[#222733] border border-white/[0.08] rounded-md transition-colors"
            >
              {errorMsg ? 'Đóng' : 'Hủy xử lý'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
