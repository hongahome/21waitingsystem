import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Calendar,
  Download,
  Lock,
  Plus,
  QrCode,
  RotateCcw,
  Save,
  Settings,
  Unlock,
} from 'lucide-react';
import {
  autoCloseStaleTickets,
  bossForceUnlockTicket,
  bossRescueTicket,
  bossUpdatePrivateConfig,
  bossUpdateSettings,
  fetchAnalyticsHistory,
  staffFinishTicket,
  staffUpdateTicketNotes,
  updateReservationStatus,
} from '../services/firestoreService';
import {
  QueueTicket,
  QueueTicketPrivate,
  QueueTicketPublic,
  Reservation,
  StorePrivateConfig,
  StoreSettings,
} from '../types';
import {
  formatElapsedMMSS,
  formatTicketNumber,
  formatTimeHHMM,
  getElapsedMinutes,
} from '../utils/queueLogic';
import { ReservationModal } from './ReservationModal';
import { StandeeModal } from './StandeeModal';

const LS_BOSS_UNLOCKED = 'boss_console_unlocked_v1';

type BossTab = 'live' | 'calendar' | 'settings' | 'analytics';

function areSettingsEqual(a: StoreSettings, b: StoreSettings): boolean {
  return (
    a.queueOpen === b.queueOpen &&
    a.reservationsOpen === b.reservationsOpen &&
    a.maxQueueTables === b.maxQueueTables &&
    a.maxPartySizePerScan === b.maxPartySizePerScan &&
    a.splitTableThreshold === b.splitTableThreshold &&
    a.tier1MaxTables === b.tier1MaxTables &&
    a.tier2MinTables === b.tier2MinTables &&
    a.tier2Minutes === b.tier2Minutes &&
    a.tier3MinTables === b.tier3MinTables &&
    a.tier3Minutes === b.tier3Minutes &&
    a.callHoldMinutes === b.callHoldMinutes &&
    a.cutoffTime === b.cutoffTime &&
    a.beforeCutoffMaxTablesPerHour === b.beforeCutoffMaxTablesPerHour &&
    a.afterCutoffMaxTablesPerHour === b.afterCutoffMaxTablesPerHour &&
    a.holdAlertMinutes === b.holdAlertMinutes &&
    a.reservationLateMinutes === b.reservationLateMinutes &&
    (a.preOrderUrl ?? '') === (b.preOrderUrl ?? '')
  );
}

function areStringArraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, idx) => v === b[idx]);
}

function isValidEmailFormat(email: string): boolean {
  return email.length >= 3 && email.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

interface Props {
  todayStr: string;
  nowMs: number;
  settings: StoreSettings;
  privateConfig: StorePrivateConfig;
  todayPublic: QueueTicketPublic[];
  todayPrivateMap: Record<string, QueueTicketPrivate>;
  reservations: Reservation[];
}

export const BossView: React.FC<Props> = ({
  todayStr,
  nowMs,
  settings,
  privateConfig,
  todayPublic,
  todayPrivateMap,
  reservations,
}) => {
  const [unlocked, setUnlocked] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LS_BOSS_UNLOCKED) === 'true';
    } catch {
      return false;
    }
  });
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');

  const [tab, setTab] = useState<BossTab>('live');
  const [showResModal, setShowResModal] = useState(false);
  const [showStandee, setShowStandee] = useState(false);
  const [calendarDate, setCalendarDate] = useState(todayStr);

  // Settings draft state (protected against live snapshot overwrites while dirty)
  const [syncedSettings, setSyncedSettings] = useState<StoreSettings>(settings);
  const [draftSettings, setDraftSettings] = useState<StoreSettings>(settings);
  const [syncedPrivate, setSyncedPrivate] = useState<StorePrivateConfig>(privateConfig);
  const [draftPin, setDraftPin] = useState(privateConfig.bossPin);
  const [draftStaffEmails, setDraftStaffEmails] = useState<string[]>(privateConfig.staffEmails);
  const [newStaffEmail, setNewStaffEmail] = useState('');
  const [externalSettingsUpdated, setExternalSettingsUpdated] = useState(false);
  const [externalPrivateUpdated, setExternalPrivateUpdated] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  const [actionError, setActionError] = useState('');

  // Analytics state
  const [historyRows, setHistoryRows] = useState<QueueTicketPublic[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Note modal
  const [noteTarget, setNoteTarget] = useState<QueueTicket | null>(null);
  const [noteInput, setNoteInput] = useState('');

  const syncedSettingsRef = useRef(syncedSettings);
  const draftSettingsRef = useRef(draftSettings);
  syncedSettingsRef.current = syncedSettings;
  draftSettingsRef.current = draftSettings;

  const syncedPrivateRef = useRef(syncedPrivate);
  const draftPinRef = useRef(draftPin);
  const draftStaffEmailsRef = useRef(draftStaffEmails);
  const newStaffEmailRef = useRef(newStaffEmail);
  syncedPrivateRef.current = syncedPrivate;
  draftPinRef.current = draftPin;
  draftStaffEmailsRef.current = draftStaffEmails;
  newStaffEmailRef.current = newStaffEmail;

  // Day-end housekeeping (Lin 2026-12-22): once per open, auto-close any
  // previous-day queue ticket still waiting/notified/missed. Reservations
  // are never touched. Background only; never blocks boss work.
  const staleSweepDoneRef = useRef(false);
  useEffect(() => {
    if (staleSweepDoneRef.current) return;
    staleSweepDoneRef.current = true;
    void autoCloseStaleTickets(todayStr).catch(() => {});
  }, [todayStr]);

  useEffect(() => {
    if (areSettingsEqual(settings, syncedSettingsRef.current)) {
      setExternalSettingsUpdated(false);
      return;
    }
    const isDirty = !areSettingsEqual(draftSettingsRef.current, syncedSettingsRef.current);
    if (isDirty) {
      setExternalSettingsUpdated(true);
      return;
    }
    syncedSettingsRef.current = settings;
    draftSettingsRef.current = settings;
    setSyncedSettings(settings);
    setDraftSettings(settings);
    setExternalSettingsUpdated(false);
  }, [settings]);

  useEffect(() => {
    const incomingSameAsSynced =
      privateConfig.bossPin === syncedPrivateRef.current.bossPin &&
      areStringArraysEqual(privateConfig.staffEmails, syncedPrivateRef.current.staffEmails);
    if (incomingSameAsSynced) {
      setExternalPrivateUpdated(false);
      return;
    }
    const isDirty =
      draftPinRef.current !== syncedPrivateRef.current.bossPin ||
      !areStringArraysEqual(draftStaffEmailsRef.current, syncedPrivateRef.current.staffEmails) ||
      newStaffEmailRef.current.trim() !== '';
    if (isDirty) {
      setExternalPrivateUpdated(true);
      return;
    }
    syncedPrivateRef.current = privateConfig;
    draftPinRef.current = privateConfig.bossPin;
    draftStaffEmailsRef.current = privateConfig.staffEmails;
    setSyncedPrivate(privateConfig);
    setDraftPin(privateConfig.bossPin);
    setDraftStaffEmails(privateConfig.staffEmails);
    setExternalPrivateUpdated(false);
  }, [privateConfig]);

  useEffect(() => {
    if (unlocked && tab === 'analytics') {
      setLoadingHistory(true);
      fetchAnalyticsHistory(300)
        .then((rows) => setHistoryRows(rows))
        .finally(() => setLoadingHistory(false));
    }
  }, [unlocked, tab]);

  const mergedTickets: QueueTicket[] = useMemo(() => {
    return todayPublic.map((pub) => ({
      ...pub,
      phone: todayPrivateMap[pub.id]?.phone || '',
      customerName: todayPrivateMap[pub.id]?.customerName || '',
      notes: todayPrivateMap[pub.id]?.notes || '',
    }));
  }, [todayPublic, todayPrivateMap]);

  const activeQueue = useMemo(
    () =>
      mergedTickets.filter(
        (t) => t.status === 'waiting' || t.status === 'notified' || t.status === 'missed',
      ),
    [mergedTickets],
  );

  const finishedTickets = useMemo(
    () =>
      mergedTickets
        .filter((t) => t.status === 'seated' || t.status === 'cancelled')
        .slice()
        .reverse(),
    [mergedTickets],
  );

  const waitingTablesTotal = useMemo(
    () => activeQueue.reduce((acc, t) => acc + t.tablesNeeded, 0),
    [activeQueue],
  );

  const analyticsStats = useMemo(() => {
    const seated = historyRows.filter(
      (r) => r.status === 'seated' && typeof r.actualWaitMinutes === 'number',
    );
    const avgAll =
      seated.length > 0
        ? Math.round(seated.reduce((a, r) => a + (r.actualWaitMinutes || 0), 0) / seated.length)
        : 0;
    const singleTable = seated.filter((r) => r.tablesNeeded === 1);
    const avgSingle =
      singleTable.length > 0
        ? Math.round(
            singleTable.reduce((a, r) => a + (r.actualWaitMinutes || 0), 0) / singleTable.length,
          )
        : 0;
    const multiTable = seated.filter((r) => r.tablesNeeded >= 2);
    const avgMulti =
      multiTable.length > 0
        ? Math.round(
            multiTable.reduce((a, r) => a + (r.actualWaitMinutes || 0), 0) / multiTable.length,
          )
        : 0;
    return { totalSeated: seated.length, avgAll, avgSingle, avgMulti };
  }, [historyRows]);

  const handlePinSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pinInput.trim() === privateConfig.bossPin) {
      localStorage.setItem(LS_BOSS_UNLOCKED, 'true');
      setUnlocked(true);
      setPinError('');
      setPinInput('');
    } else {
      setPinError('密碼錯誤，請再試一次');
    }
  };

  const handleLock = () => {
    localStorage.removeItem(LS_BOSS_UNLOCKED);
    setUnlocked(false);
  };

  const handleQuickToggle = async (patch: Partial<StoreSettings>) => {
    setActionError('');
    try {
      await bossUpdateSettings({ ...settings, ...patch });
    } catch {
      setActionError('操作失敗，請再試一次');
    }
  };

  const handleDiscardAndReloadLatest = () => {
    syncedSettingsRef.current = settings;
    draftSettingsRef.current = settings;
    setSyncedSettings(settings);
    setDraftSettings(settings);

    syncedPrivateRef.current = privateConfig;
    draftPinRef.current = privateConfig.bossPin;
    draftStaffEmailsRef.current = privateConfig.staffEmails;
    newStaffEmailRef.current = '';
    setSyncedPrivate(privateConfig);
    setDraftPin(privateConfig.bossPin);
    setDraftStaffEmails(privateConfig.staffEmails);
    setNewStaffEmail('');
    setExternalSettingsUpdated(false);
    setExternalPrivateUpdated(false);
    setSaveError('');
    setActionError('');
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveMessage('');
    setSaveError('');
    setActionError('');
    if (!/^[0-9]{4,12}$/.test(draftPin)) {
      setSaveError('後台密碼須為 4～12 碼數字');
      return;
    }
    if (draftSettings.tier1MaxTables >= draftSettings.tier2MinTables) {
      setSaveError('「免顯示時間桌數上限」須小於「中段門檻（第 X 桌起）」');
      return;
    }
    if (draftSettings.tier2MinTables >= draftSettings.tier3MinTables) {
      setSaveError('「中段門檻（第 X 桌起）」須小於「滿輪詢問門檻（第 X 桌起）」');
      return;
    }
    if (draftStaffEmails.some((em) => !isValidEmailFormat(em))) {
      setSaveError('授權員工名單中包含格式不正確的 Email，請修正後再儲存');
      return;
    }
    const nextPrivate: StorePrivateConfig = {
      bossPin: draftPin,
      staffEmails: draftStaffEmails,
    };
    try {
      await bossUpdateSettings(draftSettings);
      await bossUpdatePrivateConfig(nextPrivate);

      syncedSettingsRef.current = draftSettings;
      setSyncedSettings(draftSettings);
      syncedPrivateRef.current = nextPrivate;
      setSyncedPrivate(nextPrivate);
      setExternalSettingsUpdated(false);
      setExternalPrivateUpdated(false);

      setSaveMessage('所有參數已同步儲存並即時生效');
      window.setTimeout(() => setSaveMessage(''), 3000);
    } catch {
      setActionError('操作失敗，請再試一次');
    }
  };

  const csvCell = (val: unknown): string => {
    const str = val === null || val === undefined ? '' : String(val);
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const triggerCsvDownload = (filename: string, header: string[], rows: unknown[][]) => {
    const csvContent =
      '\uFEFF' +
      [header.map(csvCell).join(','), ...rows.map((row) => row.map(csvCell).join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportTodayCsv = () => {
    const statusLabel: Record<string, string> = {
      waiting: '候位中',
      notified: '已通知',
      missed: '電話未接',
      seated: '已入座',
      cancelled: '已取消',
    };
    const header = [
      '日期',
      '號碼',
      '來源',
      '人數',
      '所需桌數',
      '兒童椅數',
      '抽號時前方桌數',
      '抽號時間',
      '通知時間',
      '結束時間',
      '實際等候分鐘',
      '最終狀態',
      '取消方',
      '客人稱呼',
      '電話',
      '備註',
    ];
    const rows = mergedTickets.map((t) => [
      t.dateStr,
      formatTicketNumber(t.queueNumber),
      t.source === 'guest' ? '掃碼抽號' : '現場代抽',
      t.partySize,
      t.tablesNeeded,
      t.childChairs,
      t.aheadTablesAtJoin,
      formatTimeHHMM(t.createdAt),
      formatTimeHHMM(t.notifiedAt),
      formatTimeHHMM(t.finishedAt),
      t.actualWaitMinutes ?? '',
      statusLabel[t.status] || t.status,
      t.cancelledBy === 'none' ? '' : t.cancelledBy,
      t.customerName || '',
      t.phone || '',
      t.notes || '',
    ]);
    triggerCsvDownload(`today-queue-wait-${todayStr}.csv`, header, rows);
  };

  const exportAnalyticsCsv = () => {
    const header = [
      '日期',
      '號碼',
      '人數',
      '桌數',
      '抽號時前方桌數',
      '抽號時間',
      '通知時間',
      '結束時間',
      '實際等候分鐘',
      '最終狀態',
    ];
    const rows = historyRows.map((r) => [
      r.dateStr,
      formatTicketNumber(r.queueNumber),
      r.partySize,
      r.tablesNeeded,
      r.aheadTablesAtJoin,
      formatTimeHHMM(r.createdAt),
      formatTimeHHMM(r.notifiedAt),
      formatTimeHHMM(r.finishedAt),
      r.actualWaitMinutes ?? '',
      r.status,
    ]);
    triggerCsvDownload(`queue-wait-analytics-${todayStr}.csv`, header, rows);
  };

  if (!unlocked) {
    return (
      <div className="mx-auto max-w-sm px-4 py-12">
        <form
          onSubmit={handlePinSubmit}
          className="rounded-3xl border border-[#E4E0D8] bg-white p-6 shadow-sm text-center"
        >
          <div className="mx-auto h-12 w-12 rounded-2xl bg-[#EFECE6] flex items-center justify-center text-[#1A1917]">
            <Lock className="w-6 h-6" />
          </div>
          <h2 className="mt-4 text-lg font-bold text-[#1A1917]">老闆遠端總後台</h2>
          <p className="mt-1 text-xs text-[#68645D]">輸入後台密碼即可自動記住登入狀態</p>

          <input
            type="password"
            inputMode="numeric"
            maxLength={12}
            placeholder="輸入密碼"
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            className="mt-5 w-full min-h-[52px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-4 text-center text-xl font-mono-num tracking-widest text-[#1A1917]"
          />
          {pinError && <p className="mt-2 text-xs font-semibold text-red-600">{pinError}</p>}

          <button
            type="submit"
            className="mt-4 w-full min-h-[50px] rounded-xl bg-[#24211E] text-white text-sm font-bold hover:bg-[#38332E]"
          >
            解鎖後台
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="pb-24">
      {/* Top Emergency Remote Control Zone (Zero Scroll) */}
      <div className="border-b border-[#E4E0D8] bg-white">
        <div className="mx-auto max-w-5xl px-4 py-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-[#68645D]">
              緊急遠端遙控 · 現場排隊 {waitingTablesTotal} 桌
            </span>
            <button
              type="button"
              onClick={handleLock}
              className="text-xs font-semibold text-[#68645D] hover:text-[#1A1917] inline-flex items-center gap-1"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>鎖定</span>
            </button>
          </div>

          {actionError && (
            <div
              role="alert"
              className="rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs sm:text-sm font-semibold text-red-700"
            >
              <span>{actionError}</span>
              <button
                type="button"
                onClick={() => setActionError('')}
                className="text-xs font-bold underline shrink-0"
              >
                關閉
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => handleQuickToggle({ queueOpen: !settings.queueOpen })}
              className={`min-h-[46px] rounded-xl px-3 text-sm font-bold flex items-center justify-between transition ${
                settings.queueOpen
                  ? 'bg-emerald-700 text-white'
                  : 'bg-red-700 text-white'
              }`}
            >
              <span>{settings.queueOpen ? '🟢 候位發號：開放' : '🔴 候位發號：暫停'}</span>
              <span className="text-xs opacity-85">切換</span>
            </button>

            <button
              type="button"
              onClick={() => handleQuickToggle({ reservationsOpen: !settings.reservationsOpen })}
              className={`min-h-[46px] rounded-xl px-3 text-sm font-bold flex items-center justify-between transition ${
                settings.reservationsOpen
                  ? 'bg-emerald-700 text-white'
                  : 'bg-red-700 text-white'
              }`}
            >
              <span>
                {settings.reservationsOpen ? '🟢 遠端訂位：開放' : '🔴 遠端訂位：關閉'}
              </span>
              <span className="text-xs opacity-85">切換</span>
            </button>

            <div className="min-h-[46px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3 flex items-center justify-between">
              <span className="text-xs font-bold text-[#1A1917]">候位桌數上限</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    handleQuickToggle({
                      maxQueueTables: Math.max(1, settings.maxQueueTables - 1),
                    })
                  }
                  className="min-h-[34px] min-w-[34px] rounded-lg bg-white border border-[#D6D1C7] font-bold"
                >
                  －
                </button>
                <span className="font-mono-num text-sm font-bold w-8 text-center">
                  {settings.maxQueueTables}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    handleQuickToggle({
                      maxQueueTables: Math.min(50, settings.maxQueueTables + 1),
                    })
                  }
                  className="min-h-[34px] min-w-[34px] rounded-lg bg-white border border-[#D6D1C7] font-bold"
                >
                  ＋
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Tab Content */}
      <div className="mx-auto max-w-5xl px-4 py-4">
        {tab === 'live' && (
          <div className="space-y-5 lg:grid lg:grid-cols-12 lg:gap-6 lg:space-y-0">
            <div className="lg:col-span-7 space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h3 className="text-base font-bold text-[#1A1917]">
                  現場候位戰情（{activeQueue.length} 組）
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={exportTodayCsv}
                    className="min-h-[40px] px-3 inline-flex items-center gap-1.5 rounded-xl border border-[#D6D1C7] bg-white text-xs font-bold text-[#1A1917] hover:bg-[#EFECE6]"
                  >
                    <Download className="w-3.5 h-3.5 text-[#C2410C]" />
                    <span>匯出今日 CSV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowResModal(true)}
                    className="min-h-[40px] px-3.5 inline-flex items-center gap-1.5 rounded-xl bg-[#C2410C] text-white text-xs font-bold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{settings.reservationsOpen ? '新增訂位' : '特例新增訂位'}</span>
                  </button>
                </div>
              </div>

              {activeQueue.length === 0 ? (
                <div className="rounded-2xl border border-[#E4E0D8] bg-white p-6 text-center text-sm text-[#68645D]">
                  目前無現場候位組別
                </div>
              ) : (
                activeQueue.map((t) => {
                  const waitMins = getElapsedMinutes(t.createdAt, nowMs);
                  return (
                    <div
                      key={t.id}
                      className="rounded-2xl border border-[#E4E0D8] bg-white p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-baseline gap-2.5">
                            <span className="font-mono-num text-3xl font-bold text-[#1A1917]">
                              {formatTicketNumber(t.queueNumber)}
                            </span>
                            <span className="text-sm font-bold text-[#1A1917]">
                              {t.partySize}位 · {t.tablesNeeded}桌
                            </span>
                            <span className="text-xs font-semibold text-[#68645D]">
                              {t.status === 'waiting'
                                ? '候位中'
                                : t.status === 'notified'
                                  ? '已通知'
                                  : '未接'}
                            </span>
                            {t.forceUnlocked && (
                              <span className="text-xs font-bold text-[#C2410C]">· 已強制解鎖</span>
                            )}
                          </div>
                          <div className="mt-1 text-xs text-[#68645D] font-mono-num">
                            {t.phone} {t.customerName ? `· ${t.customerName}` : ''} · 已等 {waitMins} 分鐘
                            {t.notifiedAt ? ` · 通知計時 ${formatElapsedMMSS(t.notifiedAt, nowMs)}` : ''}
                          </div>
                          {(t.childChairs > 0 || t.notes) && (
                            <p className="mt-1.5 text-xs font-semibold text-[#9A3412]">
                              {t.childChairs > 0 ? `兒童椅 ${t.childChairs} 張 ` : ''}
                              {t.notes ? `備註：${t.notes}` : ''}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => bossForceUnlockTicket(t.id, !t.forceUnlocked)}
                          className={`min-h-[40px] px-3 inline-flex items-center gap-1 rounded-xl border text-xs font-bold ${
                            t.forceUnlocked
                              ? 'border-[#C2410C] bg-orange-50 text-[#C2410C]'
                              : 'border-[#D6D1C7] bg-[#F8F7F4] text-[#1A1917]'
                          }`}
                        >
                          <Unlock className="w-3.5 h-3.5" />
                          <span>{t.forceUnlocked ? '取消強制解鎖' : '強制解鎖跳號'}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setNoteTarget(t);
                            setNoteInput(t.notes || '');
                          }}
                          className="min-h-[40px] px-3 rounded-xl border border-[#D6D1C7] bg-white text-xs font-bold text-[#1A1917]"
                        >
                          補備註
                        </button>

                        <button
                          type="button"
                          onClick={() => staffFinishTicket(t.id, 'seated', t.createdAt, 'none')}
                          className="min-h-[40px] px-3 rounded-xl bg-[#24211E] text-white text-xs font-bold"
                        >
                          直接入座
                        </button>

                        <button
                          type="button"
                          onClick={() => staffFinishTicket(t.id, 'cancelled', t.createdAt, 'boss')}
                          className="min-h-[40px] px-3 rounded-xl border border-red-200 text-red-700 text-xs font-bold"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  );
                })
              )}

              {/* Rescue Section for Seated/Cancelled Tickets */}
              {finishedTickets.length > 0 && (
                <section className="rounded-2xl border border-[#E4E0D8] bg-white p-4">
                  <h4 className="text-sm font-bold text-[#1A1917] mb-2.5">
                    今日已結單／取消紀錄（誤操作可救回）
                  </h4>
                  <div className="space-y-2">
                    {finishedTickets.slice(0, 12).map((t) => (
                      <div
                        key={t.id}
                        className="flex items-center justify-between gap-2 border-b border-[#EFECE6] pb-2 last:border-b-0 last:pb-0"
                      >
                        <div className="text-xs">
                          <span className="font-mono-num font-bold text-sm mr-2">
                            {formatTicketNumber(t.queueNumber)}
                          </span>
                          <span className="font-semibold text-[#1A1917]">{t.partySize}位</span>
                          <span className="text-[#68645D] ml-2">
                            {t.status === 'seated' ? '已入座' : `已取消 (${t.cancelledBy})`} · 等候{' '}
                            {t.actualWaitMinutes ?? 0} 分
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => bossRescueTicket(t.id)}
                          className="min-h-[36px] px-3 inline-flex items-center gap-1 rounded-lg border border-[#D6D1C7] bg-[#F8F7F4] text-xs font-bold text-[#1A1917] hover:bg-[#EFECE6]"
                        >
                          <RotateCcw className="w-3.5 h-3.5 text-[#C2410C]" />
                          <span>救回號碼</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              )}
            </div>

            <div className="lg:col-span-5">
              <section className="rounded-2xl border border-[#E4E0D8] bg-white p-4">
                <h3 className="text-base font-bold text-[#1A1917]">今日訂位清單</h3>
                <div className="mt-3 space-y-2.5">
                  {reservations
                    .filter((r) => r.dateStr === todayStr)
                    .map((r) => (
                      <div
                        key={r.id}
                        className="rounded-xl border border-[#E4E0D8] p-3 flex items-center justify-between gap-2"
                      >
                        <div>
                          <p className="text-sm font-bold text-[#1A1917]">
                            <span className="font-mono-num mr-2">{r.timeStr}</span>
                            {r.customerName ? `${r.customerName} · ` : ''}
                            {r.partySize}位（{r.tablesNeeded}桌）
                          </p>
                          <p className="text-xs text-[#68645D] mt-0.5">
                            <span className="font-mono-num">{r.phone}</span>
                            {r.isOverbooked ? ' · 超接單' : ''}
                            {r.isBossOverride ? ' · 老闆特例' : ''}
                            {r.notes ? ` · ${r.notes}` : ''}
                          </p>
                        </div>
                        <span className="text-xs font-semibold text-[#68645D] shrink-0">
                          {r.status === 'confirmed' ? '待到' : r.status === 'seated' ? '已入座' : '已取消'}
                        </span>
                      </div>
                    ))}
                  {reservations.filter((r) => r.dateStr === todayStr).length === 0 && (
                    <p className="py-5 text-center text-sm text-[#68645D]">今日尚無訂位</p>
                  )}
                </div>
              </section>
            </div>
          </div>
        )}

        {tab === 'calendar' && (
          <div className="space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-[#E4E0D8] bg-white p-4">
              <div className="flex items-center gap-2.5">
                <label className="text-sm font-bold text-[#1A1917]">選擇日期</label>
                <input
                  type="date"
                  value={calendarDate}
                  onChange={(e) => setCalendarDate(e.target.value)}
                  className="min-h-[44px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3 text-sm font-mono-num"
                />
              </div>
              <button
                type="button"
                onClick={() => setShowResModal(true)}
                className="min-h-[46px] px-4 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#C2410C] text-white text-sm font-bold"
              >
                <Plus className="w-4 h-4" />
                <span>{settings.reservationsOpen ? '新增訂位' : '特例新增訂位'}</span>
              </button>
            </div>

            <div className="space-y-2.5">
              {reservations
                .filter((r) => r.dateStr === calendarDate)
                .map((r) => (
                  <div
                    key={r.id}
                    className="rounded-2xl border border-[#E4E0D8] bg-white p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono-num text-base font-bold text-[#1A1917]">
                          {r.timeStr}
                        </span>
                        <span className="text-sm font-bold text-[#1A1917]">
                          {r.customerName || '訂位客人'}
                        </span>
                        <span className="text-xs font-semibold text-[#4A4640]">
                          {r.partySize}位 / {r.tablesNeeded}桌
                        </span>
                        {r.isOverbooked && (
                          <span className="text-xs font-bold text-red-700">· 超接單</span>
                        )}
                        {r.isBossOverride && (
                          <span className="text-xs font-bold text-[#C2410C]">· 老闆特例</span>
                        )}
                      </div>
                      <p className="text-xs text-[#68645D] mt-1 font-mono-num">
                        {r.phone}
                        {r.childChairs > 0 ? ` · 兒童椅 ${r.childChairs}` : ''}
                        {r.notes ? ` · ${r.notes}` : ''}
                      </p>
                    </div>

                    {r.status === 'confirmed' ? (
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => updateReservationStatus(r.id, 'seated')}
                          className="min-h-[42px] px-3.5 rounded-xl bg-[#24211E] text-white text-xs font-bold"
                        >
                          已入座
                        </button>
                        <button
                          type="button"
                          onClick={() => updateReservationStatus(r.id, 'cancelled')}
                          className="min-h-[42px] px-3.5 rounded-xl border border-red-200 text-red-700 text-xs font-bold"
                        >
                          取消訂位
                        </button>
                      </div>
                    ) : (
                      <span className="text-xs font-semibold text-[#68645D]">
                        {r.status === 'seated' ? '已入座' : '已取消'}
                      </span>
                    )}
                  </div>
                ))}

              {reservations.filter((r) => r.dateStr === calendarDate).length === 0 && (
                <div className="rounded-2xl border border-[#E4E0D8] bg-white p-8 text-center text-sm text-[#68645D]">
                  {calendarDate} 尚無訂位紀錄
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'settings' && (
          <form onSubmit={handleSaveSettings} className="space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-[#1A1917]">系統全參數設定（雙端即時同步）</h3>
              <button
                type="button"
                onClick={() => setShowStandee(true)}
                className="min-h-[42px] px-3.5 inline-flex items-center gap-1.5 rounded-xl border border-[#D6D1C7] bg-white text-xs font-bold text-[#1A1917]"
              >
                <QrCode className="w-4 h-4 text-[#C2410C]" />
                <span>立牌 QR Code</span>
              </button>
            </div>

            {(externalSettingsUpdated || externalPrivateUpdated) && (
              <div className="rounded-2xl border border-amber-400 bg-amber-50 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <p className="text-xs sm:text-sm font-semibold text-amber-950">
                  設定已被其他裝置更新；目前為您保留未儲存的草稿內容（按儲存將以您的草稿為準）。
                </p>
                <button
                  type="button"
                  onClick={handleDiscardAndReloadLatest}
                  className="min-h-[36px] px-3 rounded-lg bg-white border border-amber-400 text-xs font-bold text-amber-950 hover:bg-amber-100 whitespace-nowrap shrink-0"
                >
                  捨棄草稿並載入最新設定
                </button>
              </div>
            )}

            <section className="rounded-2xl border border-[#E4E0D8] bg-white p-4 space-y-2.5">
              <h4 className="text-sm font-bold text-[#1A1917]">三端專用網址（客人端不會顯示後台入口）</h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                {[
                  { label: '客人掃碼端', path: '?mode=guest' },
                  { label: '員工控台端', path: '?mode=staff' },
                  { label: '老闆後台端', path: '?mode=boss' },
                ].map((item) => {
                  const full = `${window.location.origin}${import.meta.env.BASE_URL}${item.path}`;
                  return (
                    <div
                      key={item.path}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[#EFECE6] bg-[#F8F7F4] px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-[#1A1917]">{item.label}</p>
                        <p className="font-mono-num text-[11px] text-[#68645D] truncate">{full}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(full);
                          setSaveMessage(`已複製${item.label}網址`);
                          window.setTimeout(() => setSaveMessage(''), 2000);
                        }}
                        className="min-h-[34px] px-2.5 rounded-lg bg-white border border-[#D6D1C7] font-semibold text-[#1A1917] shrink-0"
                      >
                        複製
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Queue Rules */}
              <section className="rounded-2xl border border-[#E4E0D8] bg-white p-5 space-y-3.5">
                <h4 className="text-sm font-bold text-[#1A1917]">候位發號與提示規則</h4>
                <NumberField
                  label="最大候位桌數上限（桌）"
                  value={draftSettings.maxQueueTables}
                  min={1}
                  max={50}
                  onChange={(v) => setDraftSettings({ ...draftSettings, maxQueueTables: v })}
                />
                <NumberField
                  label="單組掃碼人數上限（位）"
                  value={draftSettings.maxPartySizePerScan}
                  min={1}
                  max={20}
                  onChange={(v) => setDraftSettings({ ...draftSettings, maxPartySizePerScan: v })}
                />
                <NumberField
                  label="拆桌同意門檻（位起）"
                  value={draftSettings.splitTableThreshold}
                  min={2}
                  max={12}
                  onChange={(v) => setDraftSettings({ ...draftSettings, splitTableThreshold: v })}
                />
                <NumberField
                  label="免顯示時間桌數上限（前 X 桌）"
                  value={draftSettings.tier1MaxTables}
                  min={0}
                  max={20}
                  onChange={(v) => setDraftSettings({ ...draftSettings, tier1MaxTables: v })}
                />
                <div className="grid grid-cols-2 gap-3">
                  <NumberField
                    label="中段門檻（第 X 桌起）"
                    value={draftSettings.tier2MinTables}
                    min={1}
                    max={30}
                    onChange={(v) => setDraftSettings({ ...draftSettings, tier2MinTables: v })}
                  />
                  <NumberField
                    label="中段提示分鐘數"
                    value={draftSettings.tier2Minutes}
                    min={5}
                    max={180}
                    onChange={(v) => setDraftSettings({ ...draftSettings, tier2Minutes: v })}
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <NumberField
                    label="滿輪詢問門檻（第 X 桌起）"
                    value={draftSettings.tier3MinTables}
                    min={1}
                    max={40}
                    onChange={(v) => setDraftSettings({ ...draftSettings, tier3MinTables: v })}
                  />
                  <NumberField
                    label="滿輪提示分鐘數"
                    value={draftSettings.tier3Minutes}
                    min={5}
                    max={240}
                    onChange={(v) => setDraftSettings({ ...draftSettings, tier3Minutes: v })}
                  />
                </div>
                <p className="text-[11px] text-[#68645D] leading-relaxed">
                  三段門檻關係：前 {draftSettings.tier1MaxTables} 桌不顯示時間 → 第 {draftSettings.tier2MinTables} 桌起顯示 {draftSettings.tier2Minutes} 分鐘以上 → 第 {draftSettings.tier3MinTables} 桌起跳出 {draftSettings.tier3Minutes} 分鐘長等候確認。
                </p>
                <NumberField
                  label="叫號保留變紅分鐘數"
                  value={draftSettings.callHoldMinutes}
                  min={1}
                  max={30}
                  onChange={(v) => setDraftSettings({ ...draftSettings, callHoldMinutes: v })}
                />
                <div>
                  <label className="block text-xs font-semibold text-[#4A4640] mb-1">
                    快一點點餐連結
                  </label>
                  <input
                    type="url"
                    inputMode="url"
                    placeholder="https://..."
                    value={draftSettings.preOrderUrl ?? ''}
                    onChange={(e) =>
                      setDraftSettings({ ...draftSettings, preOrderUrl: e.target.value })
                    }
                    className="w-full min-h-[44px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3 text-sm"
                  />
                  <p className="mt-1 text-[11px] text-[#68645D] leading-relaxed">
                    貼上快一點點餐頁網址；留空時客人端不顯示點餐按鈕
                  </p>
                </div>
              </section>

              {/* Reservation & Security Rules */}
              <section className="rounded-2xl border border-[#E4E0D8] bg-white p-5 space-y-3.5">
                <h4 className="text-sm font-bold text-[#1A1917]">訂位額度、留桌與權限</h4>
                <div>
                  <label className="block text-xs font-semibold text-[#4A4640] mb-1">
                    訂位分界時間（預設 18:00）
                  </label>
                  <input
                    type="time"
                    value={draftSettings.cutoffTime}
                    onChange={(e) =>
                      setDraftSettings({ ...draftSettings, cutoffTime: e.target.value })
                    }
                    className="w-full min-h-[44px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3 text-sm font-mono-num"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <NumberField
                    label="分界前每小時上限（桌）"
                    value={draftSettings.beforeCutoffMaxTablesPerHour}
                    min={0}
                    max={20}
                    onChange={(v) =>
                      setDraftSettings({ ...draftSettings, beforeCutoffMaxTablesPerHour: v })
                    }
                  />
                  <NumberField
                    label="分界後每小時上限（桌）"
                    value={draftSettings.afterCutoffMaxTablesPerHour}
                    min={0}
                    max={20}
                    onChange={(v) =>
                      setDraftSettings({ ...draftSettings, afterCutoffMaxTablesPerHour: v })
                    }
                  />
                </div>
                <NumberField
                  label="提前留桌亮燈分鐘數"
                  value={draftSettings.holdAlertMinutes}
                  min={5}
                  max={120}
                  onChange={(v) => setDraftSettings({ ...draftSettings, holdAlertMinutes: v })}
                />
                <NumberField
                  label="訂位遲到變紅分鐘數"
                  value={draftSettings.reservationLateMinutes}
                  min={1}
                  max={60}
                  onChange={(v) =>
                    setDraftSettings({ ...draftSettings, reservationLateMinutes: v })
                  }
                />

                <div>
                  <label className="block text-xs font-semibold text-[#4A4640] mb-1">
                    老闆後台密碼
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={12}
                    value={draftPin}
                    onChange={(e) => setDraftPin(e.target.value.replace(/\D/g, ''))}
                    className="w-full min-h-[44px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3 text-sm font-mono-num"
                  />
                </div>

                {/* Staff Google Emails */}
                <div className="pt-2 border-t border-[#EFECE6]">
                  <label className="block text-xs font-semibold text-[#4A4640] mb-1.5">
                    授權員工 Google Email 名單
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="email"
                      placeholder="staff@gmail.com"
                      value={newStaffEmail}
                      onChange={(e) => setNewStaffEmail(e.target.value)}
                      className="flex-1 min-h-[42px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const email = newStaffEmail.trim().toLowerCase();
                        if (!email) return;
                        if (!isValidEmailFormat(email)) {
                          setSaveError('請輸入正確的 Google Email 格式（例如 staff@gmail.com）');
                          return;
                        }
                        if (draftStaffEmails.length >= 20) {
                          setSaveError('授權員工名單上限為 20 筆');
                          return;
                        }
                        setSaveError('');
                        if (!draftStaffEmails.includes(email)) {
                          setDraftStaffEmails([...draftStaffEmails, email]);
                        }
                        setNewStaffEmail('');
                      }}
                      className="min-h-[42px] px-3 rounded-xl bg-[#24211E] text-white text-xs font-bold"
                    >
                      新增
                    </button>
                  </div>
                  <div className="mt-2 space-y-1.5">
                    {draftStaffEmails.map((em) => (
                      <div
                        key={em}
                        className="flex items-center justify-between text-xs bg-[#F8F7F4] rounded-lg px-3 py-2"
                      >
                        <span className="font-mono-num truncate">{em}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setDraftStaffEmails(draftStaffEmails.filter((x) => x !== em))
                          }
                          className="text-red-600 font-semibold ml-2"
                        >
                          移除
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            </div>

            {saveError && (
              <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm font-semibold text-red-700">
                {saveError}
              </div>
            )}

            {saveMessage && (
              <div className="rounded-xl bg-emerald-50 border border-emerald-300 px-4 py-3 text-sm font-semibold text-emerald-800">
                {saveMessage}
              </div>
            )}

            <button
              type="submit"
              className="w-full sm:w-auto min-h-[50px] px-8 inline-flex items-center justify-center gap-2 rounded-xl bg-[#C2410C] text-white text-sm font-bold hover:bg-[#9A3412]"
            >
              <Save className="w-4 h-4" />
              <span>儲存並同步全站參數</span>
            </button>
          </form>
        )}

        {tab === 'analytics' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="text-base font-bold text-[#1A1917]">真實等候數據紀錄</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={exportTodayCsv}
                  className="min-h-[42px] px-3.5 inline-flex items-center gap-1.5 rounded-xl bg-[#24211E] text-white text-xs font-bold hover:bg-[#38332E]"
                >
                  <Download className="w-4 h-4" />
                  <span>匯出今日候位 CSV</span>
                </button>
                <button
                  type="button"
                  onClick={exportAnalyticsCsv}
                  className="min-h-[42px] px-3.5 inline-flex items-center gap-1.5 rounded-xl border border-[#D6D1C7] bg-white text-xs font-bold text-[#1A1917]"
                >
                  <Download className="w-4 h-4 text-[#C2410C]" />
                  <span>匯出歷史數據 CSV</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <MetricBox label="已統計入座組數" value={`${analyticsStats.totalSeated} 組`} />
              <MetricBox label="平均實際等候" value={`${analyticsStats.avgAll} 分鐘`} />
              <MetricBox label="1 桌（1～4人）均等" value={`${analyticsStats.avgSingle} 分鐘`} />
              <MetricBox label="2 桌以上（5人+）均等" value={`${analyticsStats.avgMulti} 分鐘`} />
            </div>

            <div className="rounded-2xl border border-[#E4E0D8] bg-white divide-y divide-[#EFECE6]">
              {loadingHistory ? (
                <p className="p-6 text-center text-sm text-[#68645D]">讀取雲端數據中...</p>
              ) : historyRows.length === 0 ? (
                <p className="p-6 text-center text-sm text-[#68645D]">尚無歷史等候紀錄</p>
              ) : (
                historyRows.map((row) => (
                  <div
                    key={row.id}
                    className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs"
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono-num text-[#68645D]">{row.dateStr}</span>
                      <span className="font-mono-num font-bold text-sm text-[#1A1917]">
                        #{formatTicketNumber(row.queueNumber)}
                      </span>
                      <span className="font-semibold text-[#1A1917]">
                        {row.partySize}位（{row.tablesNeeded}桌）
                      </span>
                      <span className="text-[#68645D]">
                        · 抽號時排第 {row.aheadTablesAtJoin} 桌
                      </span>
                    </div>
                    <div className="flex items-center gap-2 font-mono-num text-[#4A4640]">
                      <span>抽 {formatTimeHHMM(row.createdAt)}</span>
                      <span>→ 呼 {formatTimeHHMM(row.notifiedAt)}</span>
                      <span>→ 結 {formatTimeHHMM(row.finishedAt)}</span>
                      <span className="font-bold text-[#1A1917]">
                        · {row.actualWaitMinutes !== null ? `${row.actualWaitMinutes}分` : row.status}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Fixed 4 Tabs */}
      <nav className="fixed bottom-0 left-0 right-0 z-30 border-t border-[#E4E0D8] bg-white/95 backdrop-blur-md pb-safe">
        <div className="mx-auto max-w-5xl grid grid-cols-4 h-16">
          <TabButton
            active={tab === 'live'}
            onClick={() => setTab('live')}
            icon={<Activity className="w-5 h-5" />}
            label="即時現場"
          />
          <TabButton
            active={tab === 'calendar'}
            onClick={() => setTab('calendar')}
            icon={<Calendar className="w-5 h-5" />}
            label="訂位日曆"
          />
          <TabButton
            active={tab === 'settings'}
            onClick={() => setTab('settings')}
            icon={<Settings className="w-5 h-5" />}
            label="參數設定"
          />
          <TabButton
            active={tab === 'analytics'}
            onClick={() => setTab('analytics')}
            icon={<BarChart3 className="w-5 h-5" />}
            label="等候數據"
          />
        </div>
      </nav>

      {/* Modals */}
      <ReservationModal
        open={showResModal}
        onClose={() => setShowResModal(false)}
        defaultDateStr={tab === 'calendar' ? calendarDate : todayStr}
        settings={settings}
        reservations={reservations}
        isBossMode
      />

      <StandeeModal open={showStandee} onClose={() => setShowStandee(false)} />

      {noteTarget && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl border border-[#E4E0D8]">
            <h3 className="text-base font-bold text-[#1A1917]">
              老闆補備註 · {formatTicketNumber(noteTarget.queueNumber)}號
            </h3>
            <textarea
              rows={3}
              maxLength={200}
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              className="mt-3 w-full rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] p-3 text-sm"
            />
            <div className="mt-4 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setNoteTarget(null)}
                className="min-h-[46px] rounded-xl border border-[#D6D1C7] text-sm font-semibold"
              >
                取消
              </button>
              <button
                type="button"
                onClick={async () => {
                  await staffUpdateTicketNotes(noteTarget.id, noteInput);
                  setNoteTarget(null);
                }}
                className="min-h-[46px] rounded-xl bg-[#24211E] text-white text-sm font-bold"
              >
                儲存
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const TabButton: React.FC<{
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}> = ({ active, onClick, icon, label }) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex flex-col items-center justify-center gap-1 transition ${
      active ? 'text-[#C2410C] font-bold' : 'text-[#68645D] hover:text-[#1A1917]'
    }`}
  >
    {icon}
    <span className="text-[11px] whitespace-nowrap">{label}</span>
  </button>
);

const NumberField: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (val: number) => void;
}> = ({ label, value, min, max, onChange }) => (
  <div>
    <label className="block text-xs font-semibold text-[#4A4640] mb-1">{label}</label>
    <input
      type="number"
      min={min}
      max={max}
      value={value}
      onChange={(e) => {
        const parsed = Number(e.target.value);
        if (!Number.isNaN(parsed)) {
          onChange(Math.max(min, Math.min(max, parsed)));
        }
      }}
      className="w-full min-h-[44px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3 text-sm font-mono-num text-[#1A1917]"
    />
  </div>
);

const MetricBox: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div className="rounded-2xl border border-[#E4E0D8] bg-white p-4">
    <p className="text-xs text-[#68645D]">{label}</p>
    <p className="mt-1 font-mono-num text-xl font-bold text-[#1A1917]">{value}</p>
  </div>
);
