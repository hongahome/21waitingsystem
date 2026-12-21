import React, { useEffect, useRef, useState } from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { useOnlineStatus } from '../hooks/usePWA';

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
