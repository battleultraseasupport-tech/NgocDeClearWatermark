import React, { useState } from 'react';
import { Archive, FolderCheck, Loader2, LogIn, ShieldCheck, X } from 'lucide-react';
import { signInWithGooglePopup } from '../lib/firebase.ts';

interface LoginBoxProps {
  onSuccess?: () => void;
  title?: string;
  subtitle?: string;
}

export const LoginBox: React.FC<LoginBoxProps> = ({
  onSuccess,
  title = 'Đăng nhập ClearFrame Studio',
  subtitle = 'Đồng bộ cấu hình xóa watermark, khung cắt và lưu trữ video MP4 trong kho cá nhân của bạn.',
}) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithGooglePopup();
      onSuccess?.();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('popup-closed-by-user') || msg.includes('cancelled-popup-request')) {
        setError('Bạn đã đóng cửa sổ đăng nhập trước khi hoàn tất.');
      } else if (msg.includes('popup-blocked')) {
        setError('Trình duyệt đang chặn cửa sổ bật lên. Vui lòng cho phép popup rồi thử lại.');
      } else {
        setError('Không thể đăng nhập bằng Google lúc này. Vui lòng thử lại.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="w-full max-w-md bg-[#13161D] border border-white/[0.1] rounded-xl p-6 space-y-5 shadow-2xl">
      <div className="space-y-2">
        <div className="w-10 h-10 rounded-lg bg-blue-600/15 border border-blue-500/30 flex items-center justify-center">
          <LogIn className="w-5 h-5 text-blue-400" />
        </div>
        <h2 className="font-display text-lg font-semibold text-white">
          {title}
        </h2>
        <p className="text-xs text-slate-400 leading-relaxed">
          {subtitle}
        </p>
      </div>

      <div className="space-y-2.5 pt-1 border-t border-white/[0.08] text-xs text-slate-300">
        <div className="flex items-center gap-2.5">
          <Archive className="w-4 h-4 text-blue-400 shrink-0" />
          <span>Lưu trữ video MP4 đã xử lý và tải lại mọi lúc</span>
        </div>
        <div className="flex items-center gap-2.5">
          <FolderCheck className="w-4 h-4 text-amber-400 shrink-0" />
          <span>Ghi nhớ chính xác tọa độ xóa watermark &amp; tỷ lệ cắt khung</span>
        </div>
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>Dữ liệu kho lưu trữ bảo mật riêng tư theo từng tài khoản</span>
        </div>
      </div>

      {error && (
        <div className="px-3 py-2.5 text-xs text-red-200 bg-red-500/10 border border-red-500/30 rounded-lg">
          {error}
        </div>
      )}

      <button
        type="button"
        onClick={handleGoogleSignIn}
        disabled={loading}
        className="w-full flex items-center justify-center gap-2.5 py-2.5 px-4 text-xs font-semibold bg-white text-slate-900 hover:bg-slate-100 rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
      >
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin text-slate-700" />
        ) : (
          <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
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
        )}
        <span>{loading ? 'Đang kết nối Google...' : 'Tiếp tục với Google'}</span>
      </button>
    </div>
  );
};

interface LoginModalProps {
  onClose: () => void;
  onSuccess?: () => void;
}

export const LoginModal: React.FC<LoginModalProps> = ({
  onClose,
  onSuccess,
}) => {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-md"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          title="Đóng hộp đăng nhập"
          className="absolute right-3 top-3 p-1.5 text-slate-400 hover:text-white rounded-md transition-colors z-10"
        >
          <X className="w-4 h-4" />
        </button>
        <LoginBox
          onSuccess={() => {
            onSuccess?.();
            onClose();
          }}
        />
      </div>
    </div>
  );
};
