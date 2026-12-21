import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Clock, X } from 'lucide-react';
import { createReservation, ReservationOverbookError } from '../services/firestoreService';
import { Reservation, StoreSettings } from '../types';
import { calcTablesNeeded, get15MinSlots, getTodayDateStr, normalizePhone } from '../utils/queueLogic';

export interface CreatedReservationSummary {
  dateStr: string;
  timeStr: string;
  partySize: number;
  tablesNeeded: number;
  phone: string;
  customerName: string;
}

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated?: (summary: CreatedReservationSummary) => void;
  defaultDateStr?: string;
  settings: StoreSettings;
  reservations: Reservation[];
  isBossMode?: boolean;
}

export const ReservationModal: React.FC<Props> = ({
  open,
  onClose,
  onCreated,
  defaultDateStr,
  settings,
  reservations,
  isBossMode = false,
}) => {
  const [dateStr, setDateStr] = useState(defaultDateStr || getTodayDateStr());
  const [timeStr, setTimeStr] = useState('18:00');
  const [customerName, setCustomerName] = useState('');
  const [phone, setPhone] = useState('');
  const [partySize, setPartySize] = useState(2);
  const [childChairs, setChildChairs] = useState(0);
  const [notes, setNotes] = useState('');
  const [acceptedSplitTable, setAcceptedSplitTable] = useState(false);
  const [showOverbookWarning, setShowOverbookWarning] = useState(false);
  const [serverOverbookInfo, setServerOverbookInfo] = useState<{
    currentHourTables: number;
    hourLimit: number;
    partyTooLarge: boolean;
  } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (open) {
      setDateStr(defaultDateStr || getTodayDateStr());
      setErrorMsg('');
      setShowOverbookWarning(false);
      setServerOverbookInfo(null);
    }
  }, [open, defaultDateStr]);

  const slots = useMemo(() => get15MinSlots(), []);
  const tablesNeeded = calcTablesNeeded(partySize);
  const needsSplitConsent = partySize >= settings.splitTableThreshold;

  const hourBucket = timeStr.slice(0, 2);
  const hourLimit =
    timeStr < settings.cutoffTime
      ? settings.beforeCutoffMaxTablesPerHour
      : settings.afterCutoffMaxTablesPerHour;

  const currentHourTables = useMemo(() => {
    return reservations
      .filter(
        (r) =>
          r.dateStr === dateStr &&
          r.status === 'confirmed' &&
          r.timeStr.slice(0, 2) === hourBucket,
      )
      .reduce((acc, r) => acc + r.tablesNeeded, 0);
  }, [reservations, dateStr, hourBucket]);

  const exceedsHourLimit = currentHourTables + tablesNeeded > hourLimit;
  const isLargeParty = partySize > settings.maxPartySizePerScan;
  const triggersGuard = exceedsHourLimit || isLargeParty;

  if (!open) return null;

  const handleSubmit = async (confirmOverbook: boolean) => {
    setErrorMsg('');
    if (dateStr < getTodayDateStr()) {
      setErrorMsg('訂位日期不能選過去的日期');
      return;
    }
    const cleanPhone = normalizePhone(phone);
    if (cleanPhone.length < 6) {
      setErrorMsg('請填寫正確聯絡電話（至少 6 碼）');
      return;
    }
    if (needsSplitConsent && !acceptedSplitTable) {
      setErrorMsg(`達 ${settings.splitTableThreshold} 位以上須先勾選已告知可能會分桌坐`);
      return;
    }

    if (triggersGuard && !confirmOverbook) {
      setShowOverbookWarning(true);
      return;
    }

    setSubmitting(true);
    try {
      const trimmedName = customerName.trim();
      await createReservation({
        dateStr,
        timeStr,
        customerName: trimmedName,
        phone: cleanPhone,
        partySize,
        childChairs,
        notes,
        acceptedSplitTable: needsSplitConsent ? acceptedSplitTable : true,
        isOverbooked: (triggersGuard || serverOverbookInfo !== null) && confirmOverbook,
        isBossOverride: isBossMode && !settings.reservationsOpen,
      });

      const summary: CreatedReservationSummary = {
        dateStr,
        timeStr,
        partySize,
        tablesNeeded,
        phone: cleanPhone,
        customerName: trimmedName,
      };

      setCustomerName('');
      setPhone('');
      setPartySize(2);
      setChildChairs(0);
      setNotes('');
      setAcceptedSplitTable(false);
      setShowOverbookWarning(false);
      setServerOverbookInfo(null);
      onClose();
      if (onCreated) onCreated(summary);
    } catch (err) {
      if (err instanceof ReservationOverbookError) {
        setServerOverbookInfo({
          currentHourTables: err.currentHourTables,
          hourLimit: err.hourLimit,
          partyTooLarge: err.partyTooLarge,
        });
        setShowOverbookWarning(true);
        setErrorMsg(`另一裝置剛登記同時段訂位，目前累積已訂 ${err.currentHourTables} 桌（上限 ${err.hourLimit} 桌），請重新確認是否超接。`);
      } else {
        setErrorMsg(err instanceof Error ? err.message : '儲存訂位失敗，請確認已登入授權帳號');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4">
      <div className="w-full max-w-lg max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl bg-white p-5 sm:p-6 shadow-2xl border border-[#E4E0D8]">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-bold text-[#1A1917]">
              {isBossMode && !settings.reservationsOpen ? '老闆特例新增訂位' : '新增內部訂位'}
            </h3>
            <p className="text-xs text-[#68645D] mt-0.5">
              該小時已訂 {currentHourTables} / {hourLimit} 桌（分界 {settings.cutoffTime}）
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#68645D] hover:bg-[#EFECE6]"
            aria-label="關閉"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          {/* Primary Focus: Date + Time */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-[#1A1917] mb-1">訂位日期 *</label>
              <input
                type="date"
                min={getTodayDateStr()}
                value={dateStr}
                onChange={(e) => setDateStr(e.target.value)}
                className="w-full min-h-[46px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3 text-sm font-medium text-[#1A1917]"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-[#1A1917] mb-1">時間（每15分）*</label>
              <select
                value={timeStr}
                onChange={(e) => setTimeStr(e.target.value)}
                className="w-full min-h-[46px] rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] px-3 text-sm font-medium text-[#1A1917] font-mono-num"
              >
                {slots.map((slot) => (
                  <option key={slot} value={slot}>
                    {slot}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Primary Focus: Party Size + Phone */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-[#1A1917] mb-1">
                總人數（含孩童）*
              </label>
              <div className="flex items-center justify-between rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] p-1">
                <button
                  type="button"
                  onClick={() => setPartySize((v) => Math.max(1, v - 1))}
                  className="min-h-[40px] min-w-[44px] rounded-lg bg-white text-lg font-bold text-[#1A1917] border border-[#E4E0D8]"
                >
                  －
                </button>
                <span className="text-sm font-bold text-[#1A1917] font-mono-num">
                  {partySize} 位 · {tablesNeeded} 桌
                </span>
                <button
                  type="button"
                  onClick={() => setPartySize((v) => Math.min(20, v + 1))}
                  className="min-h-[40px] min-w-[44px] rounded-lg bg-white text-lg font-bold text-[#1A1917] border border-[#E4E0D8]"
                >
                  ＋
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-[#1A1917] mb-1">電話號碼 *</label>
              <input
                type="tel"
                inputMode="tel"
                maxLength={20}
                placeholder="0912345678"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full min-h-[48px] rounded-xl border border-[#D6D1C7] bg-white px-3 text-sm text-[#1A1917] font-mono-num"
              />
            </div>
          </div>

          {/* Optional Name + Child Chairs */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#4A4640] mb-1">
                客人稱呼（選填）
              </label>
              <input
                type="text"
                maxLength={40}
                placeholder="選填（例：陳小姐）"
                value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}
                className="w-full min-h-[46px] rounded-xl border border-[#D6D1C7] bg-white px-3 text-sm text-[#1A1917]"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#4A4640] mb-1">兒童椅數量</label>
              <div className="flex items-center justify-between rounded-xl border border-[#D6D1C7] bg-[#F8F7F4] p-1">
                <button
                  type="button"
                  onClick={() => setChildChairs((v) => Math.max(0, v - 1))}
                  className="min-h-[40px] min-w-[44px] rounded-lg bg-white text-lg font-bold text-[#1A1917] border border-[#E4E0D8]"
                >
                  －
                </button>
                <span className="text-sm font-bold text-[#1A1917] font-mono-num">{childChairs} 張</span>
                <button
                  type="button"
                  onClick={() => setChildChairs((v) => Math.min(10, v + 1))}
                  className="min-h-[40px] min-w-[44px] rounded-lg bg-white text-lg font-bold text-[#1A1917] border border-[#E4E0D8]"
                >
                  ＋
                </button>
              </div>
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
              <span className="text-sm font-medium text-amber-950">
                已明確告知客人：店內最大為 4 人桌，需安排 {tablesNeeded} 桌且可能會分開坐
              </span>
            </label>
          )}

          <div>
            <label className="block text-xs font-semibold text-[#4A4640] mb-1">備註（選填）</label>
            <div className="flex flex-wrap gap-2 mb-2">
              {['嬰兒推車', '行動不便', '長輩', '慶生'].map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() =>
                    setNotes((prev) => (prev.includes(tag) ? prev : prev ? `${prev}、${tag}` : tag))
                  }
                  className="min-h-[36px] rounded-lg border border-[#D6D1C7] bg-[#F8F7F4] px-3 text-xs font-medium text-[#1A1917] hover:bg-[#EFECE6]"
                >
                  + {tag}
                </button>
              ))}
            </div>
            <input
              type="text"
              maxLength={200}
              placeholder="輸入其他備註（選填）"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full min-h-[46px] rounded-xl border border-[#D6D1C7] bg-white px-3 text-sm text-[#1A1917]"
            />
          </div>

          {/* 10-Min Hold Reminder */}
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 flex items-center gap-2 text-xs font-bold text-amber-950">
            <Clock className="w-4 h-4 text-[#C2410C] shrink-0" />
            <span>請提醒客人：訂位座位保留 {settings.reservationLateMinutes} 分鐘，請準時到場。</span>
          </div>

          {errorMsg && (
            <p className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-sm font-medium text-red-700">
              {errorMsg}
            </p>
          )}

          {showOverbookWarning ? (
            <div className="rounded-2xl border-2 border-red-600 bg-red-50 p-4 space-y-3">
              <div className="flex items-start gap-2.5 text-red-800">
                <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold">
                    ⚠️ 此時段已達訂位防呆上限！請先確認現場散客與空桌狀況
                  </p>
                  <p className="text-xs text-red-700 mt-1">
                    {serverOverbookInfo?.partyTooLarge || isLargeParty
                      ? `訂位人數 ${partySize} 位超過單組掃碼上限（${settings.maxPartySizePerScan} 位）。`
                      : `${hourBucket}:00 時段已訂 ${serverOverbookInfo?.currentHourTables ?? currentHourTables} 桌，加此筆共 ${(serverOverbookInfo?.currentHourTables ?? currentHourTables) + tablesNeeded} 桌（上限 ${serverOverbookInfo?.hourLimit ?? hourLimit} 桌）。`}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setShowOverbookWarning(false);
                    onClose();
                  }}
                  className="min-h-[48px] rounded-xl border border-red-300 bg-white text-sm font-semibold text-red-700"
                >
                  取消不接
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => handleSubmit(true)}
                  className="min-h-[48px] rounded-xl bg-red-600 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                >
                  {submitting ? '寫入中...' : '現場空桌充足，確認超接'}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex gap-3 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[48px] px-5 rounded-xl border border-[#D6D1C7] text-sm font-semibold text-[#1A1917]"
              >
                取消
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => handleSubmit(false)}
                className="flex-1 min-h-[48px] rounded-xl bg-[#C2410C] text-white text-sm font-semibold hover:bg-[#9A3412] disabled:opacity-50"
              >
                {submitting ? '儲存中...' : '確認登記訂位'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
