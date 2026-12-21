import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Phone,
  Search,
  Users,
  XCircle,
} from 'lucide-react';
import {
  DuplicateActiveTicketError,
  guestCancelTicket,
  guestSetPreOrdered,
  issueQueueTicket,
  lookupTicketByPhone,
  subscribeReservationLoad,
  subscribeSingleTicketPublic,
} from '../services/firestoreService';
import {
  LocalGuestSession,
  QueueTicketPublic,
  ReservationLoad,
  StoreSettings,
} from '../types';
import {
  calcTablesNeeded,
  evaluateWaitTier,
  formatElapsedMMSS,
  formatTicketNumber,
  isValidGuestPhone,
  normalizePhone,
  summarizeReservationsDueSoon,
} from '../utils/queueLogic';

const LS_GUEST_SESSION = 'queue_active_guest_session_v1';
const LS_LAST_PHONE = 'queue_last_guest_phone_v1';

interface Props {
  todayStr: string;
  nowMs: number;
  settings: StoreSettings;
  todayTickets: QueueTicketPublic[];
}

export const GuestView: React.FC<Props> = ({
  todayStr,
  nowMs,
  settings,
  todayTickets,
}) => {
  const [session, setSession] = useState<LocalGuestSession | null>(() => {
    try {
      const raw = localStorage.getItem(LS_GUEST_SESSION);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as LocalGuestSession;
      return parsed.dateStr === todayStr ? parsed : null;
    } catch {
      return null;
    }
  });

  const [lastPhone, setLastPhone] = useState<string>(() => {
    try {
      return localStorage.getItem(LS_LAST_PHONE) || '';
    } catch {
      return '';
    }
  });

  const [partySize, setPartySize] = useState(2);
  const [phoneInput, setPhoneInput] = useState(lastPhone);
  const [childChairs, setChildChairs] = useState(0);
  const [acceptedSplitTable, setAcceptedSplitTable] = useState(false);

  const [lookupPhone, setLookupPhone] = useState('');
  const [lookupError, setLookupError] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [showLookupBox, setShowLookupBox] = useState(false);

  const [activeTicket, setActiveTicket] = useState<QueueTicketPublic | null>(null);
  const [showLongWaitModal, setShowLongWaitModal] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [statusNotice, setStatusNotice] = useState('');
  const [preOrderBusy, setPreOrderBusy] = useState(false);
  const [preOrderError, setPreOrderError] = useState('');

  // Cross-day reset & localStorage sync
  useEffect(() => {
    if (session && session.dateStr !== todayStr) {
      localStorage.removeItem(LS_GUEST_SESSION);
      setSession(null);
      setActiveTicket(null);
    }
  }, [todayStr, session]);

  // Subscribe to the guest's active ticket
  useEffect(() => {
    if (!session) {
      setActiveTicket(null);
      return;
    }
    return subscribeSingleTicketPublic(session.ticketId, (ticket) => {
      if (!ticket || ticket.dateStr !== todayStr) {
        localStorage.removeItem(LS_GUEST_SESSION);
        setSession(null);
        setActiveTicket(null);
        return;
      }
      if (ticket.status === 'seated' || ticket.status === 'cancelled') {
        // Finished or cancelled -> automatically invalidate old ticket and return to new form with remembered phone
        localStorage.removeItem(LS_GUEST_SESSION);
        setSession(null);
        setActiveTicket(null);
        setStatusNotice(
          ticket.status === 'seated'
            ? `號碼 ${formatTicketNumber(ticket.queueNumber)} 已入座，歡迎下次再度光臨。`
            : `號碼 ${formatTicketNumber(ticket.queueNumber)} 已取消，如需候位可重新抽號。`,
        );
        return;
      }
      setActiveTicket(ticket);
    });
  }, [session, todayStr]);

  const activeQueue = useMemo(() => {
    return todayTickets.filter(
      (t) => t.status === 'waiting' || t.status === 'notified' || t.status === 'missed',
    );
  }, [todayTickets]);

  const waitingTablesTotal = useMemo(
    () => activeQueue.reduce((acc, t) => acc + t.tablesNeeded, 0),
    [activeQueue],
  );

  // Public numbers-only tally: reservations due soon share the same timeline
  // as the queue, so they are merged into every wait figure below (no extra
  // explanation is shown to guests).
  const [reservationLoad, setReservationLoad] = useState<ReservationLoad | null>(null);
  useEffect(() => {
    return subscribeReservationLoad(todayStr, setReservationLoad, () => {});
  }, [todayStr]);

  const resDueSoon = useMemo(
    () =>
      summarizeReservationsDueSoon(
        Object.values(reservationLoad?.entries ?? {}).map((e) => ({
          timeStr: e.timeStr,
          tablesNeeded: e.tables,
        })),
        new Date(nowMs),
      ),
    [reservationLoad, nowMs],
  );

  const isQueueFull = waitingTablesTotal >= settings.maxQueueTables;
  const canTakeTicket = settings.queueOpen && !isQueueFull;

  // Top progress banner for prospective guests
  const topBannerWait = useMemo(() => {
    const nextGroupTables = activeQueue.length === 0 ? 0 : waitingTablesTotal + 1;
    return evaluateWaitTier(
      activeQueue.length + resDueSoon.groups,
      nextGroupTables + resDueSoon.tables,
      settings,
    );
  }, [activeQueue.length, waitingTablesTotal, settings, resDueSoon]);

  // Live position for active ticket
  const myTicketStats = useMemo(() => {
    if (!activeTicket) return null;
    const aheadList = activeQueue.filter((t) => t.queueNumber < activeTicket.queueNumber);
    const aheadTables = aheadList.reduce((acc, t) => acc + t.tablesNeeded, 0);
    const rawWaitInfo = evaluateWaitTier(
      aheadList.length + resDueSoon.groups,
      aheadTables + resDueSoon.tables + activeTicket.tablesNeeded,
      settings,
    );
    // A ticket holder who is first in line is still waiting for a table to
    // free up, so the tier-0 "no need to queue" copy (meant for the pre-join
    // banner) is replaced with first-in-line wording here.
    const waitInfo =
      rawWaitInfo.tier === 0
        ? { ...rawWaitInfo, guestMessage: '您是目前第一組，桌位一空出就會通知您' }
        : rawWaitInfo;
    return {
      aheadGroups: aheadList.length + resDueSoon.groups,
      aheadTables,
      waitInfo,
    };
  }, [activeTicket, activeQueue, settings, resDueSoon]);

  const tablesNeeded = calcTablesNeeded(partySize);
  const needsSplitConsent = partySize >= settings.splitTableThreshold;
  const cumulativeTablesForSubmission = waitingTablesTotal + resDueSoon.tables + tablesNeeded;
  const needsLongWaitModal = cumulativeTablesForSubmission >= settings.tier3MinTables;

  const saveSession = (next: LocalGuestSession) => {
    localStorage.setItem(LS_GUEST_SESSION, JSON.stringify(next));
    localStorage.setItem(LS_LAST_PHONE, next.phone);
    setLastPhone(next.phone);
    setPhoneInput(next.phone);
    setSession(next);
  };

  const handleJoinSubmit = async (confirmedLongWait: boolean) => {
    setFormError('');
    setStatusNotice('');

    if (!canTakeTicket) {
      setFormError('目前暫停發號或候位已滿，請洽現場人員');
      return;
    }

    const cleanPhone = normalizePhone(phoneInput);
    if (!isValidGuestPhone(cleanPhone)) {
      setFormError('請輸入正確的手機號碼（8～15 碼數字）');
      return;
    }

    if (needsSplitConsent && !acceptedSplitTable) {
      setFormError(`${settings.splitTableThreshold} 位以上請先勾選同意可能會分開坐`);
      return;
    }

    if (needsLongWaitModal && !confirmedLongWait) {
      setShowLongWaitModal(true);
      return;
    }

    setSubmitting(true);
    try {
      const res = await issueQueueTicket({
        dateStr: todayStr,
        partySize,
        childChairs,
        phone: cleanPhone,
        aheadTablesAtJoin: waitingTablesTotal,
        source: 'guest',
        acceptedSplitTable: needsSplitConsent ? acceptedSplitTable : true,
        acceptedLongWait: confirmedLongWait,
      });
      saveSession({
        ticketId: res.ticketId,
        dateStr: todayStr,
        queueNumber: res.queueNumber,
        cancelSecret: res.cancelSecret,
        phone: cleanPhone,
      });
      setShowLongWaitModal(false);
    } catch (err) {
      if (err instanceof DuplicateActiveTicketError) {
        saveSession({
          ticketId: err.ticketId,
          dateStr: todayStr,
          queueNumber: err.queueNumber,
          cancelSecret: err.cancelSecret,
          phone: cleanPhone,
        });
        setShowLongWaitModal(false);
        setStatusNotice(`此手機今日已有候位號碼 ${formatTicketNumber(err.queueNumber)}，已為您自動接回！`);
      } else {
        setFormError(err instanceof Error ? err.message : '抽號失敗，請稍後再試');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handlePhoneLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError('');
    const clean = normalizePhone(lookupPhone);
    if (!isValidGuestPhone(clean)) {
      setLookupError('請輸入有效的手機號碼');
      return;
    }
    setLookupBusy(true);
    try {
      const found = await lookupTicketByPhone(todayStr, clean);
      if (!found || !found.ticket) {
        setLookupError('今日查無此手機號碼的候位紀錄');
        return;
      }
      if (found.ticket.status === 'seated' || found.ticket.status === 'cancelled') {
        setLookupError(
          found.ticket.status === 'seated'
            ? `號碼 ${formatTicketNumber(found.ticket.queueNumber)} 已入座`
            : `號碼 ${formatTicketNumber(found.ticket.queueNumber)} 已取消`,
        );
        return;
      }
      saveSession({
        ticketId: found.ticket.id,
        dateStr: todayStr,
        queueNumber: found.ticket.queueNumber,
        cancelSecret: found.cancelSecret,
        phone: clean,
      });
      setShowLookupBox(false);
      setLookupPhone('');
    } catch {
      setLookupError('查詢發生錯誤，請稍後再試');
    } finally {
      setLookupBusy(false);
    }
  };

  const handleGuestCancel = async () => {
    if (!session || !activeTicket) return;
    setSubmitting(true);
    try {
      await guestCancelTicket(session.ticketId, session.cancelSecret, activeTicket.createdAt);
      setShowCancelConfirm(false);
      localStorage.removeItem(LS_GUEST_SESSION);
      setSession(null);
      setActiveTicket(null);
      setStatusNotice(`已為您取消號碼 ${formatTicketNumber(session.queueNumber)}，期待下次見面。`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '取消失敗，請洽現場人員');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetPreOrdered = async (marked: boolean) => {
    if (!session) return;
    setPreOrderBusy(true);
    setPreOrderError('');
    try {
      await guestSetPreOrdered(session.ticketId, session.cancelSecret, marked);
    } catch (err) {
      setPreOrderError(err instanceof Error ? err.message : '操作失敗，請稍後再試');
    } finally {
      setPreOrderBusy(false);
    }
  };

  // RENDER: Digital Ticket Card when active
  if (session && activeTicket && myTicketStats) {
    const isNotified = activeTicket.status === 'notified';
    const isMissed = activeTicket.status === 'missed';

    return (
      <div className="mx-auto w-full max-w-5xl px-4 py-5 pb-24 lg:grid lg:grid-cols-12 lg:gap-6 lg:items-start">
        <div className="lg:col-span-7 space-y-4">
          <div
            className={`rounded-3xl border p-6 shadow-sm transition-colors ${
              isNotified
                ? 'border-emerald-500 bg-emerald-50'
                : isMissed
                  ? 'border-red-500 bg-red-50'
                  : 'border-[#E4E0D8] bg-white'
            }`}
          >
            <div className="flex items-center justify-between text-xs font-semibold text-[#68645D]">
              <span>今日電子號碼牌 · {todayStr}</span>
              <span className="font-mono-num">{session.phone}</span>
            </div>

            <div className="mt-5 text-center">
              <div className="font-mono-num text-7xl font-bold tracking-tight text-[#1A1917]">
                {formatTicketNumber(activeTicket.queueNumber)}
              </div>
              <p className="mt-2 text-base font-bold text-[#1A1917]">
                {activeTicket.partySize} 位 · 需 {activeTicket.tablesNeeded} 桌
                {activeTicket.childChairs > 0 ? ` · 兒童椅 ${activeTicket.childChairs} 張` : ''}
              </p>
            </div>

            <div className="mt-5 rounded-2xl bg-white/90 border border-[#E4E0D8] p-4 text-center">
              {isNotified ? (
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-base font-bold text-emerald-700">
                    <CheckCircle2 className="w-5 h-5" />
                    <span>輪到您了！已電話通知，請於 {settings.callHoldMinutes} 分鐘內至現場</span>
                  </div>
                  <p className="text-sm font-mono-num font-semibold text-emerald-800">
                    已通知計時 {formatElapsedMMSS(activeTicket.notifiedAt, nowMs)} /{' '}
                    {String(settings.callHoldMinutes).padStart(2, '0')}:00
                  </p>
                </div>
              ) : isMissed ? (
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 text-base font-bold text-red-700">
                    <AlertCircle className="w-5 h-5" />
                    <span>剛剛電話未接，請儘速聯繫或至現場報到</span>
                  </div>
                  <p className="text-xs text-red-700">
                      保留 {settings.callHoldMinutes} 分鐘，逾時將由現場人員取消資格
                    </p>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <p className="text-lg font-bold text-[#C2410C]">
                    前面還有 <span className="font-mono-num text-2xl">{myTicketStats.aheadGroups}</span> 組
                  </p>
                  <p className="text-sm text-[#4A4640]">{myTicketStats.waitInfo.guestMessage}</p>
                </div>
              )}
            </div>

            <div className="mt-5 flex items-center justify-between text-xs text-[#68645D] px-1">
              <span>即時雲端同步中（切換程式回來會自動更新）</span>
              <span className="font-mono-num">已等 {formatElapsedMMSS(activeTicket.createdAt, nowMs)}</span>
            </div>

            <button
              type="button"
              onClick={() => setShowCancelConfirm(true)}
              className="mt-5 w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-red-300 bg-white text-sm font-semibold text-red-700 hover:bg-red-50 transition"
            >
              <XCircle className="w-4 h-4" />
              <span>取消候位</span>
            </button>
          </div>

          {settings.preOrderUrl ? (
            <PreOrderCard
              queueNumber={activeTicket.queueNumber}
              preOrderUrl={settings.preOrderUrl}
              preOrdered={Boolean(activeTicket.preOrderedAt)}
              busy={preOrderBusy}
              error={preOrderError}
              onMark={() => void handleSetPreOrdered(true)}
              onUnmark={() => void handleSetPreOrdered(false)}
            />
          ) : null}
        </div>

        <div className="lg:col-span-5 mt-4 lg:mt-0">
          <StoreRulesCard callHoldMinutes={settings.callHoldMinutes} />
        </div>

        {showCancelConfirm && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-4">
            <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-[#E4E0D8]">
              <h3 className="text-lg font-bold text-[#1A1917]">確定要取消候位嗎？</h3>
              <p className="mt-2 text-sm text-[#68645D]">
                取消後號碼 {formatTicketNumber(activeTicket.queueNumber)} 將立即失效釋出名額，若要用餐須重新抽號。
              </p>
              <div className="mt-5 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setShowCancelConfirm(false)}
                  className="min-h-[48px] rounded-xl border border-[#D6D1C7] text-sm font-semibold text-[#1A1917]"
                >
                  繼續等候
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleGuestCancel}
                  className="min-h-[48px] rounded-xl bg-red-600 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {submitting ? '取消中...' : '確認取消'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // RENDER: First Screen (See progress -> Decide & Fill Form)
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-5 pb-24 lg:grid lg:grid-cols-12 lg:gap-6 lg:items-start">
      <div className="lg:col-span-7 space-y-4">
        {/* Top Real-time Progress Card */}
        <section className="rounded-3xl bg-[#24211E] text-white p-5 sm:p-6 shadow-sm">
          <div className="flex items-center justify-between text-xs text-stone-300">
            <span>現場即時候位進度 · {todayStr}</span>
            <span className="font-mono-num">
              候位 {waitingTablesTotal} / {settings.maxQueueTables} 桌
            </span>
          </div>

          <div className="mt-3 flex items-baseline gap-3">
            <span className="font-mono-num text-4xl font-bold text-white">
              {activeQueue.length}
            </span>
            <span className="text-base font-semibold text-stone-200">組等候中</span>
          </div>

          <p className="mt-2 text-sm text-stone-200 leading-relaxed">{topBannerWait.guestMessage}</p>

          {!settings.reservationsOpen && (
            <p className="mt-3 rounded-xl bg-white/10 px-3.5 py-2.5 text-xs text-amber-200 leading-relaxed">
              目前時段暫不開放電話訂位，一律依現場掃碼候位順序安排
            </p>
          )}
        </section>

        {statusNotice && (
          <div className="rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
            {statusNotice}
          </div>
        )}

        {/* Phone Lookup Entry (Cross-browser recovery) */}
        <section className="rounded-2xl border border-[#E4E0D8] bg-white p-4">
          <button
            type="button"
            onClick={() => setShowLookupBox((v) => !v)}
            className="w-full min-h-[44px] flex items-center justify-between text-sm font-semibold text-[#1A1917]"
          >
            <span className="inline-flex items-center gap-2">
              <Search className="w-4 h-4 text-[#C2410C]" />
              <span>已抽號？輸入手機號碼查進度</span>
            </span>
            <span className="text-xs text-[#68645D]">{showLookupBox ? '收起' : '展開'}</span>
          </button>

          {showLookupBox && (
            <form onSubmit={handlePhoneLookup} className="mt-3 pt-3 border-t border-[#EFECE6] space-y-2.5">
              <div className="flex gap-2">
                <input
                  type="tel"
                  inputMode="tel"
                  placeholder="輸入抽號時的手機號碼"
                  value={lookupPhone}
                  onChange={(e) => setLookupPhone(e.target.value)}
                  className="flex-1 min-h-[46px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3.5 text-sm font-mono-num text-[#1A1917]"
                />
                <button
                  type="submit"
                  disabled={lookupBusy}
                  className="min-h-[46px] px-4 rounded-xl bg-[#24211E] text-white text-sm font-semibold shrink-0 disabled:opacity-50"
                >
                  {lookupBusy ? '查詢中' : '查詢'}
                </button>
              </div>
              {lookupError && <p className="text-xs font-medium text-red-600">{lookupError}</p>}
            </form>
          )}
        </section>

        {/* Queue Registration Form */}
        <section className="rounded-3xl border border-[#E4E0D8] bg-white p-5 sm:p-6 shadow-sm">
          <h2 className="text-lg font-bold text-[#1A1917]">現場掃碼取號</h2>

          {!canTakeTicket ? (
            <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-5 text-center space-y-2">
              <p className="text-base font-bold text-red-800">
                {!settings.queueOpen ? '目前暫停現場取號' : '目前候位已額滿'}
              </p>
              <p className="text-sm text-red-700">
                {!settings.queueOpen
                  ? '現場人員目前暫停開放取號，請直接洽詢現場人員。'
                  : `已達現場候位上限（${settings.maxQueueTables} 桌），待組別入座或取消後將自動開放。`}
              </p>
            </div>
          ) : (
            <div className="mt-4 space-y-5">
              {/* 1. Party Size */}
              <div>
                <div className="flex items-baseline justify-between mb-2">
                  <label className="text-sm font-bold text-[#1A1917] inline-flex items-center gap-1.5">
                    <Users className="w-4 h-4 text-[#C2410C]" />
                    <span>總人數</span>
                  </label>
                  <span className="text-xs text-[#68645D]">大人與孩童（含兒童椅）皆須計入</span>
                </div>

                <div className="grid grid-cols-4 gap-2">
                  {Array.from({ length: settings.maxPartySizePerScan }, (_, i) => i + 1).map((num) => (
                    <button
                      key={num}
                      type="button"
                      onClick={() => {
                        setPartySize(num);
                        if (num < settings.splitTableThreshold) setAcceptedSplitTable(false);
                      }}
                      className={`min-h-[48px] rounded-xl font-mono-num text-base font-bold border transition ${
                        partySize === num
                          ? 'bg-[#C2410C] border-[#C2410C] text-white shadow-sm'
                          : 'bg-[#F8F7F4] border-[#E4E0D8] text-[#1A1917] hover:bg-[#EFECE6]'
                      }`}
                    >
                      {num} 位
                    </button>
                  ))}
                </div>
                <div className="mt-2 flex items-center justify-between text-xs text-[#68645D]">
                  <span>本組需安排 {tablesNeeded} 桌（單桌上限 4 人）</span>
                  <span>超過 {settings.maxPartySizePerScan} 位請洽現場人員</span>
                </div>
              </div>

              {needsSplitConsent && (
                <label className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={acceptedSplitTable}
                    onChange={(e) => setAcceptedSplitTable(e.target.checked)}
                    className="mt-0.5 h-5 w-5 accent-[#C2410C]"
                  />
                  <span className="text-sm font-semibold text-amber-950">
                    店內最大為 4 人桌，同意可能會分開坐
                  </span>
                </label>
              )}

              {/* 2. Phone Number */}
              <div>
                <div className="flex items-baseline justify-between mb-1.5">
                  <label className="text-sm font-bold text-[#1A1917] inline-flex items-center gap-1.5">
                    <Phone className="w-4 h-4 text-[#C2410C]" />
                    <span>手機號碼</span>
                  </label>
                  {lastPhone && (
                    <span className="text-xs text-[#68645D]">已自動帶入上次號碼，點擊可修改</span>
                  )}
                </div>
                <input
                  type="tel"
                  inputMode="tel"
                  maxLength={15}
                  placeholder="請輸入手機號碼（例：0912345678）"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  className="w-full min-h-[50px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-4 text-base font-mono-num text-[#1A1917] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C2410C]"
                />
              </div>

              {/* 3. Child Chairs */}
              <div>
                <label className="block text-sm font-bold text-[#1A1917] mb-1.5">兒童座椅數量</label>
                <div className="flex items-center justify-between rounded-xl border border-[#E4E0D8] bg-[#F8F7F4] p-1.5">
                  <button
                    type="button"
                    onClick={() => setChildChairs((v) => Math.max(0, v - 1))}
                    className="min-h-[44px] min-w-[56px] rounded-lg bg-white border border-[#E4E0D8] text-lg font-bold text-[#1A1917]"
                  >
                    －
                  </button>
                  <span className="text-base font-bold font-mono-num text-[#1A1917]">
                    {childChairs} 張
                  </span>
                  <button
                    type="button"
                    onClick={() => setChildChairs((v) => Math.min(6, v + 1))}
                    className="min-h-[44px] min-w-[56px] rounded-lg bg-white border border-[#E4E0D8] text-lg font-bold text-[#1A1917]"
                  >
                    ＋
                  </button>
                </div>
              </div>

              {formError && (
                <p className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-700">
                  {formError}
                </p>
              )}

              <button
                type="button"
                disabled={submitting}
                onClick={() => handleJoinSubmit(false)}
                className="w-full min-h-[54px] rounded-2xl bg-[#C2410C] text-white text-base font-bold shadow-sm hover:bg-[#9A3412] active:scale-[0.99] transition disabled:opacity-50"
              >
                {submitting ? '取號中...' : '確認送出抽號'}
              </button>
            </div>
          )}
        </section>
      </div>

      {/* Store Rules Card */}
      <div className="lg:col-span-5 mt-4 lg:mt-0">
        <StoreRulesCard callHoldMinutes={settings.callHoldMinutes} />
      </div>

      {/* Tier 3 Long Wait Forced Confirmation Modal */}
      {showLongWaitModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl border border-[#E4E0D8]">
            <div className="flex items-center gap-2 text-amber-700">
              <Clock className="w-5 h-5 shrink-0" />
              <h3 className="text-base font-bold">候位時間較長確認</h3>
            </div>
            <p className="mt-3 text-sm text-[#1A1917] leading-relaxed">
              因店內無用餐時間限制，目前累計等候達{' '}
              <span className="font-mono-num font-bold">{cumulativeTablesForSubmission}</span> 桌，預計需等候{' '}
              <span className="font-mono-num font-bold">{settings.tier3Minutes}</span> 分鐘以上，是否願意等候？
            </p>
            <div className="mt-5 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setShowLongWaitModal(false)}
                className="min-h-[48px] rounded-xl border border-[#D6D1C7] text-sm font-semibold text-[#1A1917]"
              >
                暫不候位
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleJoinSubmit(true)}
                className="min-h-[48px] rounded-xl bg-[#C2410C] text-sm font-semibold text-white hover:bg-[#9A3412] disabled:opacity-50"
              >
                {submitting ? '取號中...' : '願意等候，抽號'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const PreOrderCard: React.FC<{
  queueNumber: number;
  preOrderUrl: string;
  preOrdered: boolean;
  busy: boolean;
  error: string;
  onMark: () => void;
  onUnmark: () => void;
}> = ({ queueNumber, preOrderUrl, preOrdered, busy, error, onMark, onUnmark }) => {
  if (preOrdered) {
    return (
      <div className="rounded-3xl border border-emerald-300 bg-emerald-50 p-5 sm:p-6 shadow-sm">
        <h3 className="text-base font-bold text-emerald-900">✅ 已點餐</h3>
        <p className="mt-1.5 text-sm text-emerald-800 leading-relaxed">
          已通知店家，入座時會確認廚房接單。
        </p>
        {error && (
          <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-700">
            {error}
          </p>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={onUnmark}
          className="mt-4 w-full min-h-[48px] rounded-xl border border-emerald-300 bg-white text-sm font-semibold text-emerald-800 hover:bg-emerald-100 transition disabled:opacity-50"
        >
          {busy ? '處理中...' : '取消「已點餐」'}
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-3xl border border-[#FDBA74] bg-[#FFF7ED] p-5 sm:p-6 shadow-sm">
      <h3 className="text-base font-bold text-[#9A3412]">🍽️ 等的時候，先點餐</h3>
      <p className="mt-1.5 text-sm text-[#7C2D12] leading-relaxed">
        先點好，入座後餐點更快上桌。點餐備註請填候位號碼「{formatTicketNumber(queueNumber)}」。
      </p>
      <div className="mt-4 space-y-2.5">
        <a
          href={preOrderUrl}
          target="_blank"
          rel="noreferrer"
          className="w-full min-h-[50px] inline-flex items-center justify-center rounded-xl bg-[#C2410C] text-white text-sm font-bold shadow-sm hover:bg-[#9A3412] transition"
        >
          去點餐 →
        </a>
        <button
          type="button"
          disabled={busy}
          onClick={onMark}
          className="w-full min-h-[50px] inline-flex items-center justify-center rounded-xl border-[1.5px] border-[#C2410C] bg-white text-sm font-bold text-[#C2410C] hover:bg-orange-100 transition disabled:opacity-50"
        >
          {busy ? '處理中...' : '我點好餐了'}
        </button>
      </div>
      {error && (
        <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm font-medium text-red-700">
          {error}
        </p>
      )}
    </div>
  );
};

const StoreRulesCard: React.FC<{ callHoldMinutes: number }> = ({ callHoldMinutes }) => (
  <section className="rounded-3xl border border-[#E4E0D8] bg-white p-5 sm:p-6">
    <h3 className="text-sm font-bold text-[#1A1917]">候位須知與店內規範</h3>
    <ol className="mt-3 space-y-2.5 text-sm text-[#4A4640] leading-relaxed">
      <li>1. 電話通知後保留 {callHoldMinutes} 分鐘，需人數到齊才帶位。</li>
      <li>2. 若現場實際人數增加導致超過單桌上限（4人），需重新依現場桌況安排或重新抽號。</li>
      <li>
        3. 座位依現場順序安排，恕無法指定；如有推車、行動不便等特殊座位需求，請直接告知現場人員。
      </li>
    </ol>
  </section>
);
