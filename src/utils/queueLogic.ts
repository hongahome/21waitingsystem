import { Timestamp } from 'firebase/firestore';
import { StoreSettings } from '../types';

// Highest-level administrators (Lin, 2026-12-21: two admins side by side).
// Keep in sync with isAdmin() in firestore.rules / DRAFT_firestore.rules.
export const ADMIN_EMAILS: readonly string[] = [
  'hongahome@gmail.com',
  'chh306@gmail.com',
];

export function isAdminEmail(email: string | null | undefined): boolean {
  return !!email && ADMIN_EMAILS.includes(email.toLowerCase());
}

// Backwards-compatible alias: the first bootstrapped admin email.
export const BOOTSTRAPPED_ADMIN_EMAIL = ADMIN_EMAILS[0];
export const TOTAL_PHYSICAL_TABLES = 9; // 2-top x3, 4-top x6

// Queue numbers restart every day from this number (brand "21", Lin 2026-12-21).
// The daily counter is seeded at DAILY_FIRST_QUEUE_NUMBER - 1 on first use.
export const DAILY_FIRST_QUEUE_NUMBER = 21;

export function getTodayDateStr(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysDateStr(baseDateStr: string, offsetDays: number): string {
  const [y, m, d] = baseDateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d + offsetDays);
  return getTodayDateStr(dt);
}

export function formatTicketNumber(num: number): string {
  return String(num).padStart(2, '0');
}

export function calcTablesNeeded(partySize: number): number {
  return Math.max(1, Math.ceil(partySize / 4));
}

export function normalizePhone(raw: string): string {
  return raw.replace(/[\s\-()]/g, '').trim();
}

export function isValidGuestPhone(raw: string): boolean {
  const clean = normalizePhone(raw);
  return /^[0-9+]{8,15}$/.test(clean);
}

export function formatTimeHHMM(ts: Timestamp | null | undefined): string {
  if (!ts) return '--:--';
  const d = ts.toDate();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatElapsedMMSS(from: Timestamp | null | undefined, nowMs: number): string {
  if (!from) return '00:00';
  const diffSec = Math.max(0, Math.floor((nowMs - from.toMillis()) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function getElapsedMinutes(from: Timestamp | null | undefined, nowMs: number): number {
  if (!from) return 0;
  return Math.max(0, Math.floor((nowMs - from.toMillis()) / 60000));
}

export function get15MinSlots(): string[] {
  const slots: string[] = [];
  for (let h = 11; h <= 21; h++) {
    for (let m = 0; m < 60; m += 15) {
      slots.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
    }
  }
  return slots;
}

export function parseTimeToMinutes(timeStr: string): number {
  const [h, m] = timeStr.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
}

export function getCurrentMinutesOfDay(now = new Date()): number {
  return now.getHours() * 60 + now.getMinutes();
}

export interface WaitTierResult {
  tier: 0 | 1 | 2 | 3;
  guestMessage: string;
  staffBarText: string;
  requiresLongWaitConfirm: boolean;
}

export function evaluateWaitTier(
  aheadGroupsCount: number,
  cumulativeTables: number,
  settings: StoreSettings,
): WaitTierResult {
  if (cumulativeTables <= 0 || aheadGroupsCount === 0) {
    return {
      tier: 0,
      guestMessage: '目前無須排隊，可直接入場由現場人員安排座位',
      staffBarText: '目前排 0 組（可直接帶位入座）',
      requiresLongWaitConfirm: false,
    };
  }

  if (cumulativeTables >= settings.tier3MinTables) {
    return {
      tier: 3,
      guestMessage: `前面還有 ${aheadGroupsCount} 組｜因店內無用餐時間限制，預計需等候 ${settings.tier3Minutes} 分鐘以上`,
      staffBarText: `目前排 ${aheadGroupsCount} 組｜無用餐限時，預計 ${settings.tier3Minutes} 分鐘以上`,
      requiresLongWaitConfirm: true,
    };
  }

  const effectiveTier2Min = Math.max(1, settings.tier2MinTables);
  if (cumulativeTables >= effectiveTier2Min) {
    return {
      tier: 2,
      guestMessage: `前面還有 ${aheadGroupsCount} 組｜因店內無用餐時間限制，預計需等候 ${settings.tier2Minutes} 分鐘以上`,
      staffBarText: `目前排 ${aheadGroupsCount} 組｜無用餐限時，預計 ${settings.tier2Minutes} 分鐘以上`,
      requiresLongWaitConfirm: false,
    };
  }

  return {
    tier: 1,
    guestMessage: `前面還有 ${aheadGroupsCount} 組（依現場翻桌順序電話通知）`,
    staffBarText: `目前排 ${aheadGroupsCount} 組（依現場翻桌速度）`,
    requiresLongWaitConfirm: false,
  };
}

// Reservations and the walk-in queue share one timeline (Lin, 2026-12-21):
// a reservation due within the next RES_DUE_SOON_AHEAD_MIN minutes will take a
// table while current guests are still waiting, so it counts as groups/tables
// ahead of them. A reservation whose time has just passed keeps counting for
// RES_DUE_SOON_GRACE_MIN minutes (the party is late, but its table is held).
export const RES_DUE_SOON_AHEAD_MIN = 60;
export const RES_DUE_SOON_GRACE_MIN = 30;

export function summarizeReservationsDueSoon(
  items: { timeStr: string; tablesNeeded: number }[],
  now: Date,
): { groups: number; tables: number } {
  const nowMin = getCurrentMinutesOfDay(now);
  let groups = 0;
  let tables = 0;
  for (const item of items) {
    const diff = parseTimeToMinutes(item.timeStr) - nowMin;
    if (diff >= -RES_DUE_SOON_GRACE_MIN && diff <= RES_DUE_SOON_AHEAD_MIN) {
      groups += 1;
      tables += item.tablesNeeded || 0;
    }
  }
  return { groups, tables };
}

export async function sha256Uint8(text: string): Promise<Uint8Array> {
  const encoded = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return new Uint8Array(digest);
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = await sha256Uint8(text);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateRandomHex(bytesLength = 16): string {
  const arr = new Uint8Array(bytesLength);
  crypto.getRandomValues(arr);
  return Array.from(arr)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function buildPhoneLookupId(dateStr: string, phone: string): Promise<string> {
  const norm = normalizePhone(phone);
  const digest = await sha256Hex(`${dateStr}:${norm}`);
  return `${dateStr}_${digest.slice(0, 32)}`;
}

export function playHoldAlertChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const playTone = (freq: number, start: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, start + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + duration);
    };

    playTone(659.25, now, 0.22); // E5
    playTone(880.0, now + 0.18, 0.35); // A5
  } catch {
    // Ignore autoplay blocks until first user gesture
  }
}
