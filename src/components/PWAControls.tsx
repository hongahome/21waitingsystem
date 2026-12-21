import React, { useEffect, useRef, useState } from 'react';
import { Download, RefreshCw, WifiOff, X } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWA';

const UPDATE_CHECK_INTERVAL_MS = 20 * 60 * 1000; // 20 minutes
const VISIBILITY_THROTTLE_MS = 15 * 60 * 1000; // 15 minutes

export const PWAUpdatePrompt: React.FC = () => {
  const lastCheckAtRef = useRef<number>(Date.now());
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const [updating, setUpdating] = useState(false);

  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (!registration) return;
      registrationRef.current = registration;
    },
  });

  useEffect(() => {
    const checkNow = () => {
      const reg = registrationRef.current;
      if (!reg) return;
      lastCheckAtRef.current = Date.now();
      void reg.update();
    };

    const intervalId = window.setInterval(checkNow, UPDATE_CHECK_INTERVAL_MS);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        if (Date.now() - lastCheckAtRef.current >= VISIBILITY_THROTTLE_MS) {
          checkNow();
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  if (!needRefresh) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="sticky top-[53px] z-50 border-b border-[#C2410C] bg-[#24211E] text-white px-4 py-2.5 shadow-md"
    >
      <div className="mx-auto max-w-5xl flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold">
          <RefreshCw className={`w-4 h-4 text-[#FB923C] shrink-0 ${updating ? 'animate-spin' : ''}`} />
          <span>有新版本，點此更新（不會遺失今日候位號碼）</span>
        </div>
        <button
          type="button"
          disabled={updating}
          onClick={async () => {
            setUpdating(true);
            try {
              await updateServiceWorker(true);
            } catch {
              window.location.reload();
            }
          }}
          className="min-h-[36px] px-3.5 rounded-lg bg-[#C2410C] hover:bg-[#EA580C] text-white text-xs font-bold whitespace-nowrap shrink-0 disabled:opacity-60"
        >
          {updating ? '更新中...' : '立即更新'}
        </button>
      </div>
    </div>
  );
};

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) return null;

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#24211E] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#38332E] transition whitespace-nowrap shrink-0"
      >
        <Download className="w-3.5 h-3.5" />
        <span>加入主畫面</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-[#D6D1C7] bg-white px-3 py-1.5 text-xs font-semibold text-[#1A1917] hover:bg-[#EFECE6] transition whitespace-nowrap shrink-0"
        >
          <Download className="w-3.5 h-3.5" />
          <span>加入主畫面</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-xl border border-[#E4E0D8]">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-bold text-[#1A1917]">安裝至 iPhone 主畫面</h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[#68645D] hover:bg-[#EFECE6]"
                  aria-label="關閉"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <ol className="mt-3 space-y-2 text-sm text-[#4A4640] leading-relaxed">
                <li>1. 點擊 Safari 下方工具列的「分享」圖示（方形向上箭頭）。</li>
                <li>2. 往下滑動並選擇「加入主畫面」。</li>
                <li>3. 點擊右上角「新增」即可全螢幕單手操作。</li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full min-h-[48px] rounded-xl bg-[#24211E] text-white text-sm font-semibold"
              >
                知道了
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-xl bg-[#B45309] px-4 py-2 text-xs font-semibold text-white shadow-lg">
      <WifiOff className="w-4 h-4 shrink-0" />
      <span>目前離線，恢復網路後將自動同步最新進度</span>
    </div>
  );
};
