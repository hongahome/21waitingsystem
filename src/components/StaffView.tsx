import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Calendar,
  Check,
  Lock,
  MessageSquarePlus,
  Phone,
  PhoneOff,
  Plus,
  QrCode,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  DuplicateActiveTicketError,
  issueQueueTicket,
  staffAdjustSettings,
  staffDismissGuestCancel,
  staffFinishTicket,
  staffNotifyTicket,
  staffSetPreOrdered,
  staffUpdateTicketNotes,
  autoCloseStaleTickets,
  syncReservationLoad,
  updateReservationStatus,
} from '../services/firestoreService';
import {
  QueueTicket,
  QueueTicketPrivate,
  QueueTicketPublic,
  Reservation,
  StoreSettings,
} from '../types';
import {
  calcTablesNeeded,
  evaluateWaitTier,
  formatElapsedMMSS,
  formatTicketNumber,
  formatTimeHHMM,
  getCurrentMinutesOfDay,
  getElapsedMinutes,
  isValidGuestPhone,
  normalizePhone,
  parseTimeToMinutes,
  playHoldAlertChime,
  summarizeReservationsDueSoon,
} from '../utils/queueLogic';
import { CreatedReservationSummary, ReservationModal } from './ReservationModal';
import { StandeeModal } from './StandeeModal';

interface Props {
  todayStr: string;
  nowMs: number;
  settings: StoreSettings;
  todayPublic: QueueTicketPublic[];
  todayPrivateMap: Record<string, QueueTicketPrivate>;
  reservations: Reservation[];
}

export const StaffView: React.FC<Props> = ({
  todayStr,
  nowMs,
  settings,
  todayPublic,
  todayPrivateMap,
  reservations,
}) => {
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [showWalkInModal, setShowWalkInModal] = useState(false);
  const [showResModal, setShowResModal] = useState(false);
  const [showFutureCalendar, setShowFutureCalendar] = useState(false);
  const [showStandee, setShowStandee] = useState(false);

  const [noteModalTicket, setNoteModalTicket] = useState<QueueTicket | null>(null);
  const [noteText, setNoteText] = useState('');

  const [cancelConfirmTicket, setCancelConfirmTicket] = useState<QueueTicket | null>(null);
  const [seatConfirmTicket, setSeatConfirmTicket] = useState<QueueTicket | null>(null);
  const [holdGuardAction, setHoldGuardAction] = useState<{
    ticket: QueueTicket;
    action: 'notify' | 'missed' | 'seat';
  } | null>(null);

  const [selectedCalendarDate, setSelectedCalendarDate] = useState(todayStr);
  const [issuedTicketNotice, setIssuedTicketNotice] = useState<{
    queueNumber: number;
    partySize: number;
    tablesNeeded: number;
    phone: string;
  } | null>(null);
  const [createdResNotice, setCreatedResNotice] = useState<CreatedReservationSummary | null>(null);
  const [actionError, setActionError] = useState('');

  // Merge public + private
  const mergedTickets: QueueTicket[] = useMemo(() => {
    return todayPublic.map((pub) => {
      const priv = todayPrivateMap[pub.id];
      return {
        ...pub,
        phone: priv?.phone || '',
        customerName: priv?.customerName || '',
        notes: priv?.notes || '',
      };
    });
  }, [todayPublic, todayPrivateMap]);

  const activeQueue = useMemo(() => {
    return mergedTickets.filter(
      (t) => t.status === 'waiting' || t.status === 'notified' || t.status === 'missed',
    );
  }, [mergedTickets]);

  const waitingTablesTotal = useMemo(
    () => activeQueue.reduce((acc, t) => acc + t.tablesNeeded, 0),
    [activeQueue],
  );

  const guestCancelAlerts = useMemo(() => {
    return mergedTickets.filter(
      (t) => t.status === 'cancelled' && t.cancelledBy === 'guest' && !t.guestCancelDismissed,
    );
  }, [mergedTickets]);

  const waitTier = useMemo(
    () => evaluateWaitTier(activeQueue.length, waitingTablesTotal, settings),
    [activeQueue.length, waitingTablesTotal, settings],
  );

  // Today reservations & pre-arrival hold window check
  const todayReservations = useMemo(() => {
    return reservations.filter((r) => r.dateStr === todayStr);
  }, [reservations, todayStr]);

  const nowMinutes = getCurrentMinutesOfDay(new Date(nowMs));

  // Reservations due soon, shown separately from the walk-in queue (staff see
  // the split; guests only see the merged number).
  const resDueSoon = useMemo(
    () =>
      summarizeReservationsDueSoon(
        todayReservations
          .filter((r) => r.status === 'confirmed')
          .map((r) => ({ timeStr: r.timeStr, tablesNeeded: r.tablesNeeded })),
        new Date(nowMs),
      ),
    [todayReservations, nowMs],
  );

  // Self-heal the public reservation_load tally whenever today's confirmed
  // reservations change (covers reservations created before the tally existed).
  const loadSyncSigRef = useRef('');
  useEffect(() => {
    const sig = JSON.stringify(
      todayReservations
        .filter((r) => r.status === 'confirmed')
        .map((r) => [r.id, r.timeStr, r.tablesNeeded])
        .sort(),
    );
    if (sig === loadSyncSigRef.current) return;
    loadSyncSigRef.current = sig;
    void syncReservationLoad(todayStr, todayReservations).catch(() => {
      // Background self-heal only; failures surface via the guest estimate
      // falling back to queue-only numbers, never block staff work.
    });
  }, [todayReservations, todayStr]);

  // Day-end housekeeping (Lin 2026-12-22): once per open, auto-close any
  // previous-day queue ticket still waiting/notified/missed. Reservations
  // are never touched. Background only; never blocks staff work.
  const staleSweepDoneRef = useRef(false);
  useEffect(() => {
    if (staleSweepDoneRef.current) return;
    staleSweepDoneRef.current = true;
    void autoCloseStaleTickets(todayStr).catch(() => {});
  }, [todayStr]);

  const holdingReservations = useMemo(() => {
    return todayReservations.filter((r) => {
      if (r.status !== 'confirmed') return false;
      const resMin = parseTimeToMinutes(r.timeStr);
      const diffUntil = resMin - nowMinutes;
      // Within holdAlertMinutes before arrival OR overdue
      return diffUntil <= settings.holdAlertMinutes;
    });
  }, [todayReservations, nowMinutes, settings.holdAlertMinutes]);

  // Chime once per newly entering hold reservation
  const chimedIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!soundEnabled) return;
    let shouldRing = false;
    for (const r of holdingReservations) {
      if (!chimedIdsRef.current.has(r.id)) {
        chimedIdsRef.current.add(r.id);
        shouldRing = true;
      }
    }
    if (shouldRing) {
      playHoldAlertChime();
    }
  }, [holdingReservations, soundEnabled]);

  const runAction = async (fn: () => Promise<void>) => {
    try {
      await fn();
      setActionError('');
    } catch {
      setActionError('操作失敗，請再試一次');
    }
  };

  const handleQueueAction = async (
    ticket: QueueTicket,
    action: 'notify' | 'missed' | 'seat',
    bypassHoldGuard = false,
    bypassPreOrderConfirm = false,
  ) => {
    if (!bypassHoldGuard && holdingReservations.length > 0 && (action === 'notify' || action === 'seat')) {
      setHoldGuardAction({ ticket, action });
      return;
    }

    if (action === 'seat' && ticket.preOrderedAt && !bypassPreOrderConfirm) {
      setSeatConfirmTicket(ticket);
      return;
    }

    try {
      if (action === 'notify') {
        await staffNotifyTicket(ticket.id, 'notified');
      } else if (action === 'missed') {
        await staffNotifyTicket(ticket.id, 'missed');
      } else if (action === 'seat') {
        await staffFinishTicket(ticket.id, 'seated', ticket.createdAt, 'none');
      }
      setActionError('');
    } catch {
      setActionError('操作失敗，請再試一次');
    }
  };

  const primaryHold = holdingReservations[0];

  return (
    <div className="pb-28">
      {/* Top Frozen Alert & Status Zone */}
      <div className="sticky top-[53px] z-30 border-b border-[#E4E0D8] bg-[#F8F7F4]/95 backdrop-blur-md">
        <div className="mx-auto max-w-5xl">
          {/* Action failure banner */}
          {actionError && (
            <div className="bg-red-700 text-white px-4 py-2 text-xs sm:text-sm font-bold leading-snug">
              ⚠️ {actionError}
            </div>
          )}

          {/* 1. Remote Reservation Closed Red Banner */}
          {!settings.reservationsOpen && (
            <div className="bg-red-700 text-white px-4 py-2 text-xs sm:text-sm font-bold leading-snug">
              🚫 目前關閉訂位｜請告知客人：目前不接受訂位，一律以現場候位為主
            </div>
          )}

          {/* 2. 30-Min Pre-Arrival Table Hold Alert Banner */}
          {primaryHold && (
            <div className="bg-amber-100 border-b-2 border-amber-500 px-4 py-2.5 flex items-center justify-between gap-2">
              <p className="text-xs sm:text-sm font-bold text-amber-950 leading-snug">
                🪑 留桌中！{primaryHold.timeStr} 訂位即將抵達（{primaryHold.partySize}位／需留{' '}
                {primaryHold.tablesNeeded} 桌／兒童椅 {primaryHold.childChairs}）👉 散客進門請先算好空桌！
              </p>
              <button
                type="button"
                onClick={() => setSoundEnabled((v) => !v)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-amber-200/80 text-amber-950 shrink-0"
                aria-label={soundEnabled ? '靜音留桌提醒' : '開啟留桌提醒音效'}
              >
                {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
            </div>
          )}

          {/* 3. 1-Second Answer Bar + Capacity Row */}
          <div className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div
              className={`flex items-center gap-2 rounded-xl px-3 py-2 text-sm sm:text-base font-bold ${
                waitTier.tier === 0
                  ? 'bg-emerald-600 text-white'
                  : waitTier.tier === 1
                    ? 'bg-amber-400 text-[#1A1917]'
                    : waitTier.tier === 2
                      ? 'bg-orange-500 text-white'
                      : 'bg-red-600 text-white'
              }`}
            >
              <span className="text-inherit">應對速讀：</span>
              <span>{waitTier.staffBarText}</span>
            </div>

            <div className="flex items-center justify-between sm:justify-end gap-2">
              <div className="flex items-center gap-1.5 text-xs sm:text-sm font-bold text-[#1A1917]">
                <span className="font-mono-num">
                  目前排隊：{waitingTablesTotal} / {settings.maxQueueTables} 桌
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void runAction(() =>
                      staffAdjustSettings({
                        maxQueueTables: Math.max(1, settings.maxQueueTables - 1),
                      }),
                    )
                  }
                  className="min-h-[36px] min-w-[36px] rounded-lg border border-[#D6D1C7] bg-white font-bold text-[#1A1917] hover:bg-[#EFECE6]"
                >
                  －
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void runAction(() =>
                      staffAdjustSettings({
                        maxQueueTables: Math.min(50, settings.maxQueueTables + 1),
                      }),
                    )
                  }
                  className="min-h-[36px] min-w-[36px] rounded-lg border border-[#D6D1C7] bg-white font-bold text-[#1A1917] hover:bg-[#EFECE6]"
                >
                  ＋
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  void runAction(() => staffAdjustSettings({ queueOpen: !settings.queueOpen }))
                }
                className={`min-h-[36px] px-3 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 ${
                  settings.queueOpen
                    ? 'bg-emerald-700 text-white'
                    : 'bg-red-700 text-white'
                }`}
              >
                {settings.queueOpen ? '開放發號中' : '已暫停發號'}
              </button>

              <button
                type="button"
                onClick={() => setShowStandee(true)}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-[#D6D1C7] bg-white text-[#1A1917]"
                aria-label="顯示立牌 QR Code"
              >
                <QrCode className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 4. Queue vs Reservations-Due-Soon Split Counts (staff only) */}
          <div className="px-4 pb-2.5 flex gap-2">
            <div className="flex-1 rounded-xl border border-[#E4E0D8] bg-white px-3 py-2 text-center">
              <div className="text-[11px] font-bold text-[#68645D]">現場候位</div>
              <div className="font-mono-num text-sm sm:text-base font-bold text-[#1A1917]">
                {activeQueue.length} 組 · {waitingTablesTotal} 桌
              </div>
            </div>
            <div className="flex-1 rounded-xl border border-blue-300 bg-blue-50 px-3 py-2 text-center">
              <div className="text-[11px] font-bold text-blue-700">訂位（60 分內）</div>
              <div className="font-mono-num text-sm sm:text-base font-bold text-blue-900">
                {resDueSoon.groups} 組 · {resDueSoon.tables} 桌
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <div className="mx-auto max-w-5xl px-4 py-4 space-y-5 lg:grid lg:grid-cols-12 lg:gap-6 lg:space-y-0">
        {/* Left/Top Column: Guest Cancel Alerts + Queue List */}
        <div className="lg:col-span-7 space-y-4">
          {/* Guest Self-Cancel Alert Cards */}
          {guestCancelAlerts.map((t) => (
            <div
              key={t.id}
              onClick={() => staffDismissGuestCancel(t.id)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === 'Enter' && staffDismissGuestCancel(t.id)}
              className="w-full cursor-pointer rounded-2xl border-2 border-[#C2410C] bg-orange-50 px-4 py-3 flex items-center justify-between gap-3 shadow-sm"
            >
              <div className="flex items-center gap-2.5 text-sm font-bold text-[#9A3412]">
                <Bell className="w-5 h-5 shrink-0" />
                <span>
                  🔔 {formatTicketNumber(t.queueNumber)}號（{t.partySize}位）客人已自行取消候位
                </span>
              </div>
              <span className="text-xs font-semibold text-[#C2410C] shrink-0">點擊關閉</span>
            </div>
          ))}

          {/* Active Queue Section */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-[#1A1917]">
                現場候位順序（{activeQueue.length} 組）
              </h2>
              <span className="text-xs text-[#68645D]">已通知後自動解鎖下一組</span>
            </div>

            {activeQueue.length === 0 ? (
              <div className="rounded-2xl border border-[#E4E0D8] bg-white p-8 text-center">
                <p className="text-base font-semibold text-[#1A1917]">目前現場無候位</p>
                <p className="mt-1 text-xs text-[#68645D]">
                  點選下方「＋ 現場代抽」可協助門口客人抽號
                </p>
              </div>
            ) : (
              activeQueue.map((ticket, index) => {
                const isFirst = index === 0;
                const priorAllNotifiedOrMissed = activeQueue
                  .slice(0, index)
                  .every((prev) => prev.status === 'notified' || prev.status === 'missed');
                const isUnlocked =
                  ticket.forceUnlocked ||
                  ticket.status === 'notified' ||
                  ticket.status === 'missed' ||
                  priorAllNotifiedOrMissed;

                const isNotifiedOrMissed =
                  ticket.status === 'notified' || ticket.status === 'missed';
                const notifiedMins = getElapsedMinutes(ticket.notifiedAt, nowMs);
                const isCallOverdue = isNotifiedOrMissed && notifiedMins >= settings.callHoldMinutes;

                return (
                  <article
                    key={ticket.id}
                    className={`rounded-2xl border bg-white transition ${
                      isFirst ? 'p-5 shadow-sm' : 'p-4'
                    } ${
                      ticket.preOrderedAt
                        ? 'border-orange-300'
                        : isFirst
                          ? 'border-[#24211E]'
                          : 'border-[#E4E0D8]'
                    } ${isCallOverdue ? 'ring-2 ring-red-500' : ''}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-baseline gap-3">
                        <span
                          className={`font-mono-num font-bold text-[#1A1917] ${
                            isFirst ? 'text-5xl' : 'text-3xl'
                          }`}
                        >
                          {formatTicketNumber(ticket.queueNumber)}
                        </span>
                        {ticket.preOrderedAt && (
                          <span className="self-center whitespace-nowrap rounded-full bg-orange-600 px-2.5 py-1 text-[11px] font-bold text-white">
                            🍽️ 已點餐
                          </span>
                        )}
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-base font-bold text-[#1A1917]">
                              {ticket.partySize} 位
                            </span>
                            <span className="text-xs text-[#68645D]">·</span>
                            <span className="text-xs font-semibold text-[#4A4640]">
                              需 {ticket.tablesNeeded} 桌
                            </span>
                            {ticket.customerName && (
                              <>
                                <span className="text-xs text-[#68645D]">·</span>
                                <span className="text-xs font-semibold text-[#1A1917]">
                                  {ticket.customerName}
                                </span>
                              </>
                            )}
                          </div>

                          {ticket.preOrderedAt && (
                            <p className="mt-1 text-xs font-semibold text-orange-700">
                              {ticket.preOrderedBy === 'guest' ? '客人自行標記' : '員工標記'}{' '}
                              <span className="font-mono-num">
                                {formatTimeHHMM(ticket.preOrderedAt)}
                              </span>
                            </p>
                          )}

                          <div className="mt-1 flex items-center gap-2 text-xs text-[#68645D] font-mono-num">
                            <span>已等 {formatElapsedMMSS(ticket.createdAt, nowMs)}</span>
                            {isNotifiedOrMissed && (
                              <span
                                className={`font-bold ${
                                  isCallOverdue ? 'text-red-600' : 'text-emerald-700'
                                }`}
                              >
                                · {ticket.status === 'missed' ? '未接' : '已通知'}{' '}
                                {formatElapsedMMSS(ticket.notifiedAt, nowMs)}
                                {isCallOverdue ? `（逾${settings.callHoldMinutes}分）` : ''}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* 1-tap Dial + Always-enabled Note button */}
                      <div className="flex items-center gap-2 shrink-0">
                        {ticket.phone && (
                          <a
                            href={`tel:${ticket.phone}`}
                            className={`min-h-[44px] px-3 inline-flex items-center gap-1.5 rounded-xl font-mono-num text-xs font-bold border ${
                              isFirst
                                ? 'bg-[#24211E] text-white border-[#24211E]'
                                : 'bg-[#F8F7F4] text-[#1A1917] border-[#D6D1C7]'
                            }`}
                          >
                            <Phone className="w-3.5 h-3.5" />
                            <span>{ticket.phone}</span>
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setNoteModalTicket(ticket);
                            setNoteText(ticket.notes || '');
                          }}
                          className="min-h-[44px] px-3 inline-flex items-center gap-1 rounded-xl border border-[#D6D1C7] bg-white text-xs font-semibold text-[#1A1917] hover:bg-[#EFECE6]"
                        >
                          <MessageSquarePlus className="w-3.5 h-3.5 text-[#C2410C]" />
                          <span>備註</span>
                        </button>
                      </div>
                    </div>

                    {/* Multi-table / Child Chair / Notes Alerts */}
                    {ticket.tablesNeeded >= 2 && (
                      <div className="mt-3 rounded-xl bg-amber-100 border border-amber-300 px-3 py-2 text-xs sm:text-sm font-bold text-amber-950">
                        需空出 {ticket.tablesNeeded} 張桌再同時帶位
                      </div>
                    )}

                    {(ticket.childChairs > 0 || ticket.notes) && (
                      <div className="mt-2.5 rounded-xl bg-orange-50 border border-orange-200 px-3 py-2 space-y-1">
                        {ticket.childChairs > 0 && (
                          <p className="text-xs sm:text-sm font-bold text-[#9A3412]">
                            🪑 請先幫忙準備 {ticket.childChairs} 張兒童椅！
                          </p>
                        )}
                        {ticket.notes && (
                          <p className="text-xs sm:text-sm font-medium text-[#1A1917]">
                            📝 {ticket.notes}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Action Buttons (Locked unless #1 or chain-unlocked) */}
                    <div className="mt-3.5 grid grid-cols-4 gap-2">
                      <button
                        type="button"
                        disabled={!isUnlocked}
                        onClick={() => handleQueueAction(ticket, 'notify')}
                        className={`min-h-[46px] rounded-xl text-xs font-bold flex items-center justify-center gap-1 transition ${
                          !isUnlocked
                            ? 'bg-stone-100 text-stone-400 cursor-not-allowed'
                            : ticket.status === 'notified'
                              ? 'bg-emerald-700 text-white'
                              : 'bg-emerald-50 border border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                        }`}
                      >
                        <Phone className="w-3.5 h-3.5 shrink-0" />
                        <span>已通知</span>
                      </button>

                      <button
                        type="button"
                        disabled={!isUnlocked}
                        onClick={() => handleQueueAction(ticket, 'missed')}
                        className={`min-h-[46px] rounded-xl text-xs font-bold flex items-center justify-center gap-1 transition ${
                          !isUnlocked
                            ? 'bg-stone-100 text-stone-400 cursor-not-allowed'
                            : ticket.status === 'missed'
                              ? 'bg-amber-600 text-white'
                              : 'bg-amber-50 border border-amber-300 text-amber-800 hover:bg-amber-100'
                        }`}
                      >
                        <PhoneOff className="w-3.5 h-3.5 shrink-0" />
                        <span>未接</span>
                      </button>

                      <button
                        type="button"
                        disabled={!isUnlocked}
                        onClick={() => handleQueueAction(ticket, 'seat')}
                        className={`min-h-[46px] rounded-xl text-xs font-bold flex items-center justify-center gap-1 transition ${
                          !isUnlocked
                            ? 'bg-stone-100 text-stone-400 cursor-not-allowed'
                            : 'bg-[#24211E] text-white hover:bg-[#38332E]'
                        }`}
                      >
                        <Check className="w-3.5 h-3.5 shrink-0" />
                        <span>入座</span>
                      </button>

                      <button
                        type="button"
                        disabled={!isUnlocked}
                        onClick={() => setCancelConfirmTicket(ticket)}
                        className={`min-h-[46px] rounded-xl text-xs font-bold flex items-center justify-center gap-1 transition ${
                          !isUnlocked
                            ? 'bg-stone-100 text-stone-400 cursor-not-allowed'
                            : 'bg-red-50 border border-red-200 text-red-700 hover:bg-red-100'
                        }`}
                      >
                        <X className="w-3.5 h-3.5 shrink-0" />
                        <span>取消</span>
                      </button>
                    </div>

                    {/* Pre-order (快一點) mark toggle */}
                    <button
                      type="button"
                      onClick={() =>
                        void runAction(() =>
                          staffSetPreOrdered(ticket.id, !ticket.preOrderedAt),
                        )
                      }
                      className={`mt-2 w-full min-h-[40px] rounded-xl text-xs font-bold transition ${
                        ticket.preOrderedAt
                          ? 'border border-orange-300 bg-orange-50 text-orange-800 hover:bg-orange-100'
                          : 'border border-dashed border-[#D6D1C7] bg-white text-[#68645D] hover:bg-[#EFECE6]'
                      }`}
                    >
                      {ticket.preOrderedAt ? '取消已點餐標記' : '＋ 標記已點餐'}
                    </button>
                  </article>
                );
              })
            )}
          </section>
        </div>

        {/* Right/Bottom Column: Always-Visible Today Reservations */}
        <div className="lg:col-span-5 space-y-3">
          <section className="rounded-3xl border border-[#E4E0D8] bg-white p-4 sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-[#1A1917]">
                今日訂位清單（{todayReservations.filter((r) => r.status === 'confirmed').length} 組待到）
              </h2>
              <button
                type="button"
                onClick={() => setShowFutureCalendar(true)}
                className="min-h-[40px] px-3 inline-flex items-center gap-1.5 rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] text-xs font-semibold text-[#1A1917] hover:bg-[#EFECE6] whitespace-nowrap"
              >
                <Calendar className="w-3.5 h-3.5 text-[#C2410C]" />
                <span>登記／查看未來訂位</span>
              </button>
            </div>

            <div className="mt-3 space-y-2.5">
              {todayReservations.length === 0 ? (
                <p className="py-6 text-center text-sm text-[#68645D]">今日尚無訂位紀錄</p>
              ) : (
                todayReservations.map((res) => {
                  const resMin = parseTimeToMinutes(res.timeStr);
                  const isLate =
                    res.status === 'confirmed' &&
                    nowMinutes - resMin >= settings.reservationLateMinutes;
                  const isHoldWindow =
                    res.status === 'confirmed' &&
                    resMin - nowMinutes <= settings.holdAlertMinutes &&
                    !isLate;

                  return (
                    <div
                      key={res.id}
                      className={`rounded-2xl border p-3.5 ${
                        res.status !== 'confirmed'
                          ? 'border-[#EFECE6] bg-[#F8F7F4] opacity-65'
                          : isLate
                            ? 'border-red-500 bg-red-50'
                            : isHoldWindow
                              ? 'border-amber-400 bg-amber-50'
                              : 'border-[#E4E0D8] bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono-num text-base font-bold text-[#1A1917]">
                              {res.timeStr}
                            </span>
                            <span className="text-sm font-bold text-[#1A1917]">
                              {res.customerName || '訂位客人'}
                            </span>
                            <span className="text-xs font-semibold text-[#4A4640]">
                              {res.partySize}位（{res.tablesNeeded}桌）
                            </span>
                            {res.isOverbooked && (
                              <span className="text-xs font-bold text-red-700">· 超接單</span>
                            )}
                          </div>
                          <div className="mt-1 flex items-center gap-2 text-xs text-[#68645D]">
                            <a href={`tel:${res.phone}`} className="font-mono-num underline">
                              {res.phone}
                            </a>
                            {res.childChairs > 0 && <span>· 兒童椅 {res.childChairs}</span>}
                            {res.notes && <span>· {res.notes}</span>}
                          </div>
                          {isLate && (
                            <p className="mt-1.5 text-xs font-bold text-red-700">
                              ⚠️ 逾時超過 {settings.reservationLateMinutes} 分鐘，請致電確認！
                            </p>
                          )}
                        </div>

                        {res.status === 'confirmed' ? (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                void runAction(() => updateReservationStatus(res.id, 'seated'))
                              }
                              className="min-h-[40px] px-3 rounded-xl bg-[#24211E] text-white text-xs font-bold"
                            >
                              入座
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void runAction(() => updateReservationStatus(res.id, 'cancelled'))
                              }
                              className="min-h-[40px] px-2.5 rounded-xl border border-red-200 bg-white text-red-700 text-xs font-bold"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs font-semibold text-[#68645D]">
                            {res.status === 'seated' ? '已入座' : '已取消'}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </div>

      {/* Bottom Sticky Thumb Shortcut Bar */}
      <div className="fixed bottom-0 left-0 right-0 z-30 border-t border-[#E4E0D8] bg-white/95 backdrop-blur-md px-4 py-2.5 pb-safe">
        <div className="mx-auto max-w-5xl grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setShowWalkInModal(true)}
            className="min-h-[50px] inline-flex items-center justify-center gap-1.5 rounded-2xl bg-[#C2410C] text-white text-sm font-bold shadow-sm hover:bg-[#9A3412]"
          >
            <Plus className="w-4 h-4" />
            <span>現場代抽</span>
          </button>

          <button
            type="button"
            disabled={!settings.reservationsOpen}
            onClick={() => setShowResModal(true)}
            className={`min-h-[50px] inline-flex items-center justify-center gap-1.5 rounded-2xl text-sm font-bold transition ${
              settings.reservationsOpen
                ? 'bg-[#24211E] text-white hover:bg-[#38332E]'
                : 'bg-stone-200 text-stone-500 cursor-not-allowed'
            }`}
          >
            {settings.reservationsOpen ? (
              <>
                <Plus className="w-4 h-4" />
                <span>新增訂位</span>
              </>
            ) : (
              <>
                <Lock className="w-4 h-4" />
                <span>訂位已關閉</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Staff Walk-In Ticket Modal */}
      {showWalkInModal && (
        <StaffWalkInModal
          todayStr={todayStr}
          settings={settings}
          waitingTablesTotal={waitingTablesTotal}
          onIssued={(info) => setIssuedTicketNotice(info)}
          onClose={() => setShowWalkInModal(false)}
        />
      )}

      {/* New Reservation Modal */}
      <ReservationModal
        open={showResModal}
        onClose={() => setShowResModal(false)}
        onCreated={(summary) => setCreatedResNotice(summary)}
        defaultDateStr={todayStr}
        settings={settings}
        reservations={reservations}
      />

      {/* Future Reservations Drawer/Modal */}
      {showFutureCalendar && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4">
          <div className="w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl bg-white p-5 sm:p-6 shadow-2xl border border-[#E4E0D8]">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#1A1917]">登記／查看未來訂位</h3>
              <button
                type="button"
                onClick={() => setShowFutureCalendar(false)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#68645D]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="mt-4 flex items-center gap-2">
              <input
                type="date"
                value={selectedCalendarDate}
                onChange={(e) => setSelectedCalendarDate(e.target.value)}
                className="flex-1 min-h-[46px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3 text-sm font-mono-num"
              />
              {settings.reservationsOpen && (
                <button
                  type="button"
                  onClick={() => {
                    setShowFutureCalendar(false);
                    setShowResModal(true);
                  }}
                  className="min-h-[46px] px-4 rounded-xl bg-[#C2410C] text-white text-sm font-bold"
                >
                  ＋ 登記
                </button>
              )}
            </div>

            <div className="mt-4 space-y-2.5">
              {reservations
                .filter((r) => r.dateStr === selectedCalendarDate)
                .map((r) => (
                  <div
                    key={r.id}
                    className="rounded-xl border border-[#E4E0D8] p-3 flex items-center justify-between gap-2"
                  >
                    <div>
                      <p className="text-sm font-bold text-[#1A1917]">
                        <span className="font-mono-num mr-2">{r.timeStr}</span>
                        {r.customerName ? `${r.customerName} ` : ''}（{r.partySize}位/{r.tablesNeeded}桌）
                      </p>
                      <p className="text-xs text-[#68645D] font-mono-num mt-0.5">
                        {r.phone} {r.notes ? `· ${r.notes}` : ''}
                      </p>
                    </div>
                    <span className="text-xs font-semibold text-[#68645D]">
                      {r.status === 'confirmed' ? '已確認' : r.status === 'seated' ? '已入座' : '已取消'}
                    </span>
                  </div>
                ))}
              {reservations.filter((r) => r.dateStr === selectedCalendarDate).length === 0 && (
                <p className="py-6 text-center text-sm text-[#68645D]">該日期尚無訂位</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Note Editor Modal (always accessible) */}
      {noteModalTicket && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl border border-[#E4E0D8]">
            <h3 className="text-base font-bold text-[#1A1917]">
              編輯備註 · {formatTicketNumber(noteModalTicket.queueNumber)}號
            </h3>
            <div className="mt-3 flex flex-wrap gap-2">
              {['嬰兒推車', '行動不便', '長輩'].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() =>
                    setNoteText((prev) =>
                      prev.includes(tag) ? prev : prev ? `${prev}、${tag}` : tag,
                    )
                  }
                  className="min-h-[40px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3.5 text-xs font-semibold text-[#1A1917]"
                >
                  + {tag}
                </button>
              ))}
            </div>
            <textarea
              rows={3}
              maxLength={200}
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="輸入座位需求或客人備註..."
              className="mt-3 w-full rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] p-3 text-sm text-[#1A1917]"
            />
            <div className="mt-4 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setNoteModalTicket(null)}
                className="min-h-[46px] rounded-xl border border-[#D6D1C7] text-sm font-semibold"
              >
                取消
              </button>
              <button
                type="button"
                onClick={async () => {
                  await staffUpdateTicketNotes(noteModalTicket.id, noteText);
                  setNoteModalTicket(null);
                }}
                className="min-h-[46px] rounded-xl bg-[#24211E] text-white text-sm font-bold"
              >
                儲存備註
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel Ticket Confirmation Modal */}
      {cancelConfirmTicket && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-[#E4E0D8]">
            <h3 className="text-lg font-bold text-[#1A1917]">
              確定取消 {formatTicketNumber(cancelConfirmTicket.queueNumber)} 號？
            </h3>
            <p className="mt-2 text-sm text-[#68645D]">
              取消後將釋出 {cancelConfirmTicket.tablesNeeded} 桌名額，若為誤刪可由老闆後台救回。
            </p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setCancelConfirmTicket(null)}
                className="min-h-[48px] rounded-xl border border-[#D6D1C7] text-sm font-semibold"
              >
                返回
              </button>
              <button
                type="button"
                onClick={async () => {
                  await staffFinishTicket(
                    cancelConfirmTicket.id,
                    'cancelled',
                    cancelConfirmTicket.createdAt,
                    'staff',
                  );
                  setCancelConfirmTicket(null);
                }}
                className="min-h-[48px] rounded-xl bg-red-600 text-white text-sm font-bold"
              >
                確認取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pre-Ordered Seat Confirmation Modal */}
      {seatConfirmTicket && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-[#E4E0D8]">
            <h3 className="text-lg font-bold text-[#1A1917]">
              {formatTicketNumber(seatConfirmTicket.queueNumber)} 號 · 入座確認
            </h3>
            <div className="mt-3 rounded-xl bg-orange-50 border border-orange-300 px-3.5 py-3">
              <p className="text-sm font-bold text-[#9A3412]">🍽️ 這組已先點餐，請確認已接單。</p>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setSeatConfirmTicket(null)}
                className="min-h-[48px] rounded-xl border border-[#D6D1C7] text-sm font-semibold"
              >
                先不要
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = seatConfirmTicket;
                  setSeatConfirmTicket(null);
                  await handleQueueAction(target, 'seat', true, true);
                }}
                className="min-h-[48px] rounded-xl bg-[#C2410C] text-white text-sm font-bold"
              >
                確認入座
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hold-Table Guard Confirmation Modal */}
      {holdGuardAction && primaryHold && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border-2 border-amber-500">
            <div className="flex items-center gap-2 text-amber-800">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <h3 className="text-base font-bold">留桌時段二次確認</h3>
            </div>
            <p className="mt-3 text-sm text-[#1A1917] leading-relaxed">
              目前為訂位留桌時段（<span className="font-mono-num font-bold">{primaryHold.timeStr}</span>{' '}
              {primaryHold.customerName} 需留 {primaryHold.tablesNeeded} 桌），請確認場內尚有多餘空桌再通知／帶位！
            </p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setHoldGuardAction(null)}
                className="min-h-[48px] rounded-xl border border-[#D6D1C7] text-sm font-semibold"
              >
                返回確認
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = holdGuardAction;
                  setHoldGuardAction(null);
                  await handleQueueAction(target.ticket, target.action, true);
                }}
                className="min-h-[48px] rounded-xl bg-[#C2410C] text-white text-sm font-bold"
              >
                空桌充足，繼續
              </button>
            </div>
          </div>
        </div>
      )}

      <StandeeModal open={showStandee} onClose={() => setShowStandee(false)} />

      {/* Staff Walk-In Handover Ticket Reminder Modal */}
      {issuedTicketNotice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl border-2 border-[#C2410C] text-center">
            <p className="text-xs font-bold text-[#C2410C]">現場代抽成功</p>
            <div className="mt-2 font-mono-num text-7xl font-bold text-[#1A1917]">
              {formatTicketNumber(issuedTicketNotice.queueNumber)}
            </div>
            <p className="mt-2 text-sm font-bold text-[#1A1917]">
              {issuedTicketNotice.partySize} 位 · 需 {issuedTicketNotice.tablesNeeded} 桌 ·{' '}
              <span className="font-mono-num">{issuedTicketNotice.phone}</span>
            </p>
            <div className="mt-4 rounded-2xl bg-orange-50 border border-orange-300 p-3.5">
              <p className="text-base font-bold text-[#9A3412]">
                ✏️ 請寫上號碼「{formatTicketNumber(issuedTicketNotice.queueNumber)}」交給客人！
              </p>
              <p className="mt-1 text-xs text-[#9A3412]">
                並提醒電話通知後保留 {settings.callHoldMinutes} 分鐘
              </p>
            </div>
            <button
              type="button"
              onClick={() => setIssuedTicketNotice(null)}
              className="mt-5 w-full min-h-[50px] rounded-xl bg-[#24211E] text-white text-sm font-bold hover:bg-[#38332E]"
            >
              已寫上號碼交給客人
            </button>
          </div>
        </div>
      )}

      {/* Reservation Created Confirmation + 10-Min Hold Reminder Modal */}
      {createdResNotice && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl border-2 border-emerald-600 text-center">
            <p className="text-xs font-bold text-emerald-700">訂位登記完成</p>
            <h3 className="mt-2 text-xl font-bold text-[#1A1917] font-mono-num">
              {createdResNotice.dateStr} {createdResNotice.timeStr}
            </h3>
            <p className="mt-1 text-sm font-bold text-[#1A1917]">
              {createdResNotice.partySize} 位（{createdResNotice.tablesNeeded} 桌）·{' '}
              <span className="font-mono-num">{createdResNotice.phone}</span>
              {createdResNotice.customerName ? ` · ${createdResNotice.customerName}` : ''}
            </p>
            <div className="mt-4 rounded-2xl bg-amber-50 border border-amber-300 p-3.5">
              <p className="text-sm font-bold text-amber-950">
                📢 請提醒客人：座位保留 {settings.reservationLateMinutes} 分鐘！
              </p>
              {createdResNotice.dateStr !== todayStr && (
                <p className="mt-1 text-xs text-amber-900">
                  此為未來日期訂位，可於「登記／查看未來訂位」查看。
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setCreatedResNotice(null)}
              className="mt-5 w-full min-h-[50px] rounded-xl bg-[#24211E] text-white text-sm font-bold hover:bg-[#38332E]"
            >
              確認知道了
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

const StaffWalkInModal: React.FC<{
  todayStr: string;
  settings: StoreSettings;
  waitingTablesTotal: number;
  onIssued: (info: {
    queueNumber: number;
    partySize: number;
    tablesNeeded: number;
    phone: string;
  }) => void;
  onClose: () => void;
}> = ({ todayStr, settings, waitingTablesTotal, onIssued, onClose }) => {
  const [partySize, setPartySize] = useState(2);
  const [phone, setPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [childChairs, setChildChairs] = useState(0);
  const [notes, setNotes] = useState('');
  const [acceptedSplit, setAcceptedSplit] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  const tablesNeeded = calcTablesNeeded(partySize);
  const needsSplit = partySize >= settings.splitTableThreshold;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrMsg('');
    const cleanPhone = normalizePhone(phone);
    if (!isValidGuestPhone(cleanPhone)) {
      setErrMsg('請填寫正確的手機號碼（8～15 碼數字）');
      return;
    }
    if (needsSplit && !acceptedSplit) {
      setErrMsg('請確認已告知客人可能會拆桌入座');
      return;
    }
    setSubmitting(true);
    try {
      const result = await issueQueueTicket({
        dateStr: todayStr,
        partySize,
        childChairs,
        phone: cleanPhone,
        customerName,
        notes,
        aheadTablesAtJoin: waitingTablesTotal,
        source: 'staff',
        acceptedSplitTable: needsSplit ? acceptedSplit : true,
        acceptedLongWait: true,
      });
      onClose();
      onIssued({
        queueNumber: result.queueNumber,
        partySize,
        tablesNeeded,
        phone: cleanPhone,
      });
    } catch (err) {
      if (err instanceof DuplicateActiveTicketError) {
        setErrMsg(`此手機今日已在候位中（號碼 ${formatTicketNumber(err.queueNumber)}）`);
      } else {
        setErrMsg(err instanceof Error ? err.message : '代抽失敗');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-md max-h-[90vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl bg-white p-5 sm:p-6 shadow-2xl border border-[#E4E0D8] space-y-4"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold text-[#1A1917]">現場代抽候位</h3>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#68645D]"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#4A4640] mb-1">總人數（含孩童）</label>
            <div className="flex items-center justify-between rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] p-1">
              <button
                type="button"
                onClick={() => setPartySize((v) => Math.max(1, v - 1))}
                className="min-h-[40px] min-w-[40px] rounded-lg bg-white font-bold border border-[#E4E0D8]"
              >
                －
              </button>
              <span className="text-sm font-bold font-mono-num">
                {partySize}位/{tablesNeeded}桌
              </span>
              <button
                type="button"
                onClick={() => setPartySize((v) => Math.min(20, v + 1))}
                className="min-h-[40px] min-w-[40px] rounded-lg bg-white font-bold border border-[#E4E0D8]"
              >
                ＋
              </button>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#4A4640] mb-1">兒童椅數量</label>
            <div className="flex items-center justify-between rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] p-1">
              <button
                type="button"
                onClick={() => setChildChairs((v) => Math.max(0, v - 1))}
                className="min-h-[40px] min-w-[40px] rounded-lg bg-white font-bold border border-[#E4E0D8]"
              >
                －
              </button>
              <span className="text-sm font-bold font-mono-num">{childChairs}張</span>
              <button
                type="button"
                onClick={() => setChildChairs((v) => Math.min(10, v + 1))}
                className="min-h-[40px] min-w-[40px] rounded-lg bg-white font-bold border border-[#E4E0D8]"
              >
                ＋
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#4A4640] mb-1">手機號碼</label>
            <input
              type="tel"
              inputMode="tel"
              required
              placeholder="0912345678"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full min-h-[46px] rounded-xl border border-[#D6D1C7] bg-white px-3 text-sm font-mono-num"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#4A4640] mb-1">稱呼（選填）</label>
            <input
              type="text"
              maxLength={40}
              placeholder="例如：林先生"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              className="w-full min-h-[46px] rounded-xl border border-[#D6D1C7] bg-white px-3 text-sm"
            />
          </div>
        </div>

        {needsSplit && (
          <label className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 cursor-pointer">
            <input
              type="checkbox"
              checked={acceptedSplit}
              onChange={(e) => setAcceptedSplit(e.target.checked)}
              className="mt-0.5 h-5 w-5 accent-[#C2410C]"
            />
            <span className="text-xs font-semibold text-amber-950">
              已告知客人：店內最大 4 人桌，需 {tablesNeeded} 桌且可能分開坐
            </span>
          </label>
        )}

        <div>
          <label className="block text-xs font-semibold text-[#4A4640] mb-1">備註（選填）</label>
          <input
            type="text"
            maxLength={200}
            placeholder="嬰兒推車、行動不便、長輩..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full min-h-[46px] rounded-xl border border-[#D6D1C7] bg-white px-3 text-sm"
          />
        </div>

        {errMsg && <p className="text-xs font-medium text-red-600">{errMsg}</p>}

        <button
          type="submit"
          disabled={submitting}
          className="w-full min-h-[50px] rounded-xl bg-[#C2410C] text-white text-sm font-bold disabled:opacity-50"
        >
          {submitting ? '取號中...' : '確認代抽'}
        </button>
      </form>
    </div>
  );
};
