import React, { useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { ErrorBoundary } from './components/ErrorBoundary';
import { GuestView } from './components/GuestView';
import { OfflineIndicator, PWAInstallButton, PWAUpdatePrompt } from './components/PWAControls';
import { StaffAuthGate } from './components/StaffAuthGate';
import { StaffView } from './components/StaffView';
import { BossView } from './components/BossView';
import { auth } from './firebase';
import { useAppResumeClock } from './hooks/usePWA';
import {
  ensureStoreDocsExist,
  subscribeDateQueuePrivate,
  subscribeDateQueuePublic,
  subscribePrivateConfig,
  subscribeReservations,
  subscribeSettings,
} from './services/firestoreService';
import {
  AppMode,
  DEFAULT_PRIVATE_CONFIG,
  DEFAULT_SETTINGS,
  QueueTicketPrivate,
  QueueTicketPublic,
  Reservation,
  StorePrivateConfig,
  StoreSettings,
} from './types';
import { isAdminEmail } from './utils/queueLogic';

const MODE_STORAGE_KEY = 'waitingAppMode';

function storeMode(m: AppMode) {
  try {
    window.localStorage.setItem(MODE_STORAGE_KEY, m);
  } catch {
    // localStorage unavailable (e.g. private browsing) — ignore
  }
}

function readStoredMode(): AppMode | null {
  try {
    const v = window.localStorage.getItem(MODE_STORAGE_KEY);
    if (v === 'staff' || v === 'boss' || v === 'guest') return v;
  } catch {
    // localStorage unavailable (e.g. private browsing) — ignore
  }
  return null;
}

function getInitialMode(): AppMode {
  const params = new URLSearchParams(window.location.search);
  const m = params.get('mode');
  if (m === 'staff' || m === 'boss' || m === 'guest') {
    // Remember the explicitly requested mode so a home-screen (PWA)
    // launch without ?mode returns to the same portal.
    storeMode(m);
    return m;
  }
  const stored = readStoredMode();
  if (stored === 'staff' || stored === 'boss') return stored;
  return 'guest';
}

export default function App() {
  const [mode, setMode] = useState<AppMode>(getInitialMode);
  const { nowMs, todayStr } = useAppResumeClock();

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);

  const [settings, setSettings] = useState<StoreSettings>(DEFAULT_SETTINGS);
  const [privateConfig, setPrivateConfig] = useState<StorePrivateConfig>(DEFAULT_PRIVATE_CONFIG);
  const [todayPublic, setTodayPublic] = useState<QueueTicketPublic[]>([]);
  const [todayPrivateMap, setTodayPrivateMap] = useState<Record<string, QueueTicketPrivate>>({});
  const [reservations, setReservations] = useState<Reservation[]>([]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setAuthReady(true);
      if (u && u.emailVerified && isAdminEmail(u.email)) {
        void ensureStoreDocsExist();
      }
    });
    return unsub;
  }, []);

  const isAdmin = Boolean(
    authReady && user && user.emailVerified && isAdminEmail(user.email),
  );
  const isStaffAuthorized = Boolean(
    isAdmin ||
      (authReady &&
        user &&
        user.emailVerified &&
        user.email &&
        privateConfig.staffEmails.includes(user.email.toLowerCase())),
  );

  // Public real-time subscriptions (Settings + Public Queue)
  useEffect(() => {
    return subscribeSettings((next) => setSettings(next));
  }, []);

  useEffect(() => {
    return subscribeDateQueuePublic(todayStr, (list) => setTodayPublic(list));
  }, [todayStr]);

  // Authenticated Staff/Boss real-time subscriptions
  useEffect(() => {
    if (!authReady || !user) {
      setPrivateConfig(DEFAULT_PRIVATE_CONFIG);
      return;
    }
    return subscribePrivateConfig(
      true,
      (cfg) => setPrivateConfig(cfg),
      () => setPrivateConfig(DEFAULT_PRIVATE_CONFIG),
    );
  }, [authReady, user]);

  useEffect(() => {
    return subscribeDateQueuePrivate(isStaffAuthorized, todayStr, (map) =>
      setTodayPrivateMap(map),
    );
  }, [isStaffAuthorized, todayStr]);

  useEffect(() => {
    return subscribeReservations(isStaffAuthorized, todayStr, (items) =>
      setReservations(items),
    );
  }, [isStaffAuthorized, todayStr]);

  const [titleTapCount, setTitleTapCount] = useState(0);
  const [showPortalSwitcher, setShowPortalSwitcher] = useState(() => {
    const m = new URLSearchParams(window.location.search).get('mode');
    return m === 'staff' || m === 'boss';
  });

  const handleTitleTap = () => {
    if (showPortalSwitcher) return;
    const next = titleTapCount + 1;
    setTitleTapCount(next);
    if (next >= 5) {
      setShowPortalSwitcher(true);
      setTitleTapCount(0);
    }
  };

  const handleModeChange = (nextMode: AppMode) => {
    storeMode(nextMode);
    setMode(nextMode);
    if (nextMode === 'staff' || nextMode === 'boss') {
      setShowPortalSwitcher(true);
    }
    const url = new URL(window.location.href);
    url.searchParams.set('mode', nextMode);
    window.history.replaceState({}, '', url.toString());
  };

  const titleText = useMemo(() => {
    if (mode === 'staff') return '現場員工控台';
    if (mode === 'boss') return '老闆遠端後台';
    return '現場候位系統';
  }, [mode]);

  return (
    <ErrorBoundary>
      <div className="min-h-screen bg-[#F8F7F4] text-[#1A1917] flex flex-col">
        {/* Clean 3-Zone Mobile-First Header */}
        <header className="sticky top-0 z-40 border-b border-[#E4E0D8] bg-white/90 backdrop-blur-md">
          <div className="mx-auto max-w-5xl px-3 sm:px-4 h-[53px] flex items-center justify-between gap-2 sm:gap-4">
            <button
              type="button"
              onClick={handleTitleTap}
              className="text-left text-sm sm:text-base font-bold tracking-tight text-[#1A1917] whitespace-nowrap shrink-0"
            >
              {titleText}
            </button>

            {(showPortalSwitcher || mode !== 'guest') && (
              <nav
                aria-label="端點切換"
                className="flex items-center gap-0.5 sm:gap-1 rounded-xl bg-[#EFECE6] p-1 shrink-0"
              >
                <button
                  type="button"
                  onClick={() => handleModeChange('guest')}
                  className={`px-2 sm:px-2.5 py-1.5 text-xs font-semibold rounded-lg transition whitespace-nowrap shrink-0 ${
                    mode === 'guest'
                      ? 'bg-white text-[#1A1917] shadow-sm'
                      : 'text-[#68645D] hover:text-[#1A1917]'
                  }`}
                >
                  客人掃碼
                </button>
                <button
                  type="button"
                  onClick={() => handleModeChange('staff')}
                  className={`px-2 sm:px-2.5 py-1.5 text-xs font-semibold rounded-lg transition whitespace-nowrap shrink-0 ${
                    mode === 'staff'
                      ? 'bg-white text-[#1A1917] shadow-sm'
                      : 'text-[#68645D] hover:text-[#1A1917]'
                  }`}
                >
                  員工控台
                </button>
                <button
                  type="button"
                  onClick={() => handleModeChange('boss')}
                  className={`px-2 sm:px-2.5 py-1.5 text-xs font-semibold rounded-lg transition whitespace-nowrap shrink-0 ${
                    mode === 'boss'
                      ? 'bg-white text-[#1A1917] shadow-sm'
                      : 'text-[#68645D] hover:text-[#1A1917]'
                  }`}
                >
                  老闆後台
                </button>
              </nav>
            )}

            <div className="flex items-center shrink-0">
              <PWAInstallButton />
            </div>
          </div>
        </header>

        <PWAUpdatePrompt />

        <main className="flex-1">
          {mode === 'guest' && (
            <GuestView
              todayStr={todayStr}
              nowMs={nowMs}
              settings={settings}
              todayTickets={todayPublic}
            />
          )}

          {mode === 'staff' &&
            (isStaffAuthorized ? (
              <StaffView
                todayStr={todayStr}
                nowMs={nowMs}
                settings={settings}
                todayPublic={todayPublic}
                todayPrivateMap={todayPrivateMap}
                reservations={reservations}
              />
            ) : (
              <StaffAuthGate
                user={user}
                isAuthorized={isStaffAuthorized}
                roleLabel="員工控台"
              />
            ))}

          {mode === 'boss' &&
            (isAdmin ? (
              <BossView
                todayStr={todayStr}
                nowMs={nowMs}
                settings={settings}
                privateConfig={privateConfig}
                todayPublic={todayPublic}
                todayPrivateMap={todayPrivateMap}
                reservations={reservations}
              />
            ) : (
              <StaffAuthGate
                user={user}
                isAuthorized={isAdmin}
                roleLabel="老闆總後台"
              />
            ))}
        </main>

        <OfflineIndicator />
      </div>
    </ErrorBoundary>
  );
}
