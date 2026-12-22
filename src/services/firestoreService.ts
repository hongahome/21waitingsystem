import {
  Bytes,
  Timestamp,
  collection,
  deleteField,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import {
  CancelledBy,
  DEFAULT_PRIVATE_CONFIG,
  DEFAULT_SETTINGS,
  QueueTicket,
  QueueTicketPrivate,
  QueueTicketPublic,
  Reservation,
  ReservationLoad,
  ReservationLoadEntry,
  StorePrivateConfig,
  StoreSettings,
  TicketStatus,
} from '../types';
import {
  addDaysDateStr,
  buildPhoneLookupId,
  calcTablesNeeded,
  DAILY_FIRST_QUEUE_NUMBER,
  generateRandomHex,
  isAdminEmail,
  normalizePhone,
  sha256Uint8,
} from '../utils/queueLogic';

export class DuplicateActiveTicketError extends Error {
  ticketId: string;
  queueNumber: number;
  cancelSecret: string;

  constructor(ticketId: string, queueNumber: number, cancelSecret: string) {
    super('DUPLICATE_ACTIVE_TICKET');
    this.ticketId = ticketId;
    this.queueNumber = queueNumber;
    this.cancelSecret = cancelSecret;
  }
}

export class ReservationOverbookError extends Error {
  currentHourTables: number;
  hourLimit: number;
  tablesNeeded: number;
  partyTooLarge: boolean;

  constructor(
    currentHourTables: number,
    hourLimit: number,
    tablesNeeded: number,
    partyTooLarge: boolean,
  ) {
    super(
      partyTooLarge
        ? `訂位人數需 ${tablesNeeded} 桌，已超過單組上限`
        : `此時段已訂 ${currentHourTables} 桌，加此筆共 ${currentHourTables + tablesNeeded} 桌（上限 ${hourLimit} 桌）`,
    );
    this.currentHourTables = currentHourTables;
    this.hourLimit = hourLimit;
    this.tablesNeeded = tablesNeeded;
    this.partyTooLarge = partyTooLarge;
  }
}

export function subscribeSettings(
  onData: (settings: StoreSettings, exists: boolean) => void,
  onError?: (err: unknown) => void,
) {
  const ref = doc(db, 'store', 'settings');
  return onSnapshot(
    ref,
    (snap) => {
      if (snap.exists()) {
        onData({ ...DEFAULT_SETTINGS, ...(snap.data() as Partial<StoreSettings>) }, true);
      } else {
        onData(DEFAULT_SETTINGS, false);
      }
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.GET, 'store/settings');
    },
  );
}

export function subscribePrivateConfig(
  enabled: boolean,
  onData: (config: StorePrivateConfig) => void,
  onError?: (err: unknown) => void,
) {
  if (!enabled) return () => {};
  const ref = doc(db, 'store_private', 'config');
  return onSnapshot(
    ref,
    (snap) => {
      if (snap.exists()) {
        onData({ ...DEFAULT_PRIVATE_CONFIG, ...(snap.data() as Partial<StorePrivateConfig>) });
      } else {
        onData(DEFAULT_PRIVATE_CONFIG);
      }
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.GET, 'store_private/config');
    },
  );
}

export async function ensureStoreDocsExist(): Promise<void> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified || !isAdminEmail(user.email)) return;

  try {
    const settingsRef = doc(db, 'store', 'settings');
    const settingsSnap = await getDoc(settingsRef);
    if (!settingsSnap.exists()) {
      await setDoc(settingsRef, {
        ...DEFAULT_SETTINGS,
        updatedAt: serverTimestamp(),
      });
    }

    const privateRef = doc(db, 'store_private', 'config');
    const privateSnap = await getDoc(privateRef);
    if (!privateSnap.exists()) {
      await setDoc(privateRef, {
        ...DEFAULT_PRIVATE_CONFIG,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'store/settings');
  }
}

export function subscribeDateQueuePublic(
  dateStr: string,
  onData: (tickets: QueueTicketPublic[]) => void,
) {
  const q = query(
    collection(db, 'queue_public'),
    where('dateStr', '==', dateStr),
    orderBy(documentId(), 'desc'),
    limit(500),
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => d.data() as QueueTicketPublic)
        .sort((a, b) => a.queueNumber - b.queueNumber);
      onData(items);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, 'queue_public');
    },
  );
}

export function subscribeSingleTicketPublic(
  ticketId: string | null,
  onData: (ticket: QueueTicketPublic | null) => void,
) {
  if (!ticketId) {
    onData(null);
    return () => {};
  }
  const ref = doc(db, 'queue_public', ticketId);
  return onSnapshot(
    ref,
    (snap) => {
      onData(snap.exists() ? (snap.data() as QueueTicketPublic) : null);
    },
    (err) => {
      handleFirestoreError(err, OperationType.GET, `queue_public/${ticketId}`);
    },
  );
}

export function subscribeDateQueuePrivate(
  enabled: boolean,
  dateStr: string,
  onData: (map: Record<string, QueueTicketPrivate>) => void,
) {
  if (!enabled) {
    onData({});
    return () => {};
  }
  const q = query(
    collection(db, 'queue_private'),
    where('dateStr', '==', dateStr),
    orderBy(documentId(), 'desc'),
    limit(500),
  );
  return onSnapshot(
    q,
    (snap) => {
      const map: Record<string, QueueTicketPrivate> = {};
      for (const d of snap.docs) {
        const val = d.data() as QueueTicketPrivate;
        map[val.ticketId] = val;
      }
      onData(map);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, 'queue_private');
    },
  );
}

export function subscribeReservations(
  enabled: boolean,
  fromDateStr: string,
  onData: (items: Reservation[]) => void,
) {
  if (!enabled) {
    onData([]);
    return () => {};
  }
  const q = query(
    collection(db, 'reservations'),
    where('dateStr', '>=', fromDateStr),
    orderBy('dateStr', 'asc'),
    limit(500),
  );
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => d.data() as Reservation);
      list.sort((a, b) => {
        if (a.dateStr !== b.dateStr) return a.dateStr.localeCompare(b.dateStr);
        return a.timeStr.localeCompare(b.timeStr);
      });
      onData(list);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, 'reservations');
    },
  );
}

// Public numbers-only tally of today's still-confirmed reservations.
// Guests subscribe to this (never to /reservations itself, which holds PII).
export function subscribeReservationLoad(
  dateStr: string,
  onData: (load: ReservationLoad | null) => void,
  onError?: (err: unknown) => void,
) {
  const ref = doc(db, 'reservation_load', dateStr);
  return onSnapshot(
    ref,
    (snap) => {
      if (snap.exists()) {
        onData(snap.data() as ReservationLoad);
      } else {
        onData(null);
      }
    },
    (err) => {
      if (onError) onError(err);
      else handleFirestoreError(err, OperationType.GET, `reservation_load/${dateStr}`);
    },
  );
}

export async function fetchAnalyticsHistory(limitCount = 300): Promise<QueueTicket[]> {
  try {
    const q = query(
      collection(db, 'queue_public'),
      where('dateStr', '>=', '2020-01-01'),
      orderBy('dateStr', 'desc'),
      limit(limitCount),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as QueueTicketPublic);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'queue_public');
  }
}

export interface IssueTicketInput {
  dateStr: string;
  partySize: number;
  childChairs: number;
  phone: string;
  customerName?: string;
  notes?: string;
  aheadTablesAtJoin: number;
  source: 'guest' | 'staff';
  acceptedSplitTable: boolean;
  acceptedLongWait: boolean;
}

export async function issueQueueTicket(input: IssueTicketInput): Promise<{
  ticketId: string;
  queueNumber: number;
  cancelSecret: string;
}> {
  const cleanPhone = normalizePhone(input.phone);
  const lookupId = await buildPhoneLookupId(input.dateStr, cleanPhone);
  const cancelSecret = generateRandomHex(16);
  const cancelHashBytes = Bytes.fromUint8Array(await sha256Uint8(cancelSecret));
  const tablesNeeded = calcTablesNeeded(input.partySize);

  try {
    const result = await runTransaction(db, async (tx) => {
      const counterRef = doc(db, 'daily_counters', input.dateStr);
      const lookupRef = doc(db, 'phone_lookup', lookupId);

      const [counterSnap, lookupSnap] = await Promise.all([
        tx.get(counterRef),
        tx.get(lookupRef),
      ]);

      if (lookupSnap.exists()) {
        const prev = lookupSnap.data() as { ticketId: string; queueNumber: number; cancelSecret: string };
        const prevPublicRef = doc(db, 'queue_public', prev.ticketId);
        const prevPublicSnap = await tx.get(prevPublicRef);
        if (prevPublicSnap.exists()) {
          const prevData = prevPublicSnap.data() as QueueTicketPublic;
          if (prevData.status === 'waiting' || prevData.status === 'notified' || prevData.status === 'missed') {
            throw new DuplicateActiveTicketError(prev.ticketId, prevData.queueNumber, prev.cancelSecret);
          }
        }
      }

      const nextNumber = counterSnap.exists()
        ? ((counterSnap.data() as { lastNumber: number }).lastNumber || 0) + 1
        : DAILY_FIRST_QUEUE_NUMBER;

      const ticketId = `${input.dateStr}_Q${String(nextNumber).padStart(3, '0')}_${generateRandomHex(4)}`;
      const publicRef = doc(db, 'queue_public', ticketId);
      const privateRef = doc(db, 'queue_private', ticketId);

      if (counterSnap.exists()) {
        tx.update(counterRef, {
          lastNumber: nextNumber,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(counterRef, {
          dateStr: input.dateStr,
          lastNumber: nextNumber,
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(publicRef, {
        id: ticketId,
        dateStr: input.dateStr,
        queueNumber: nextNumber,
        partySize: input.partySize,
        tablesNeeded,
        childChairs: input.childChairs,
        aheadTablesAtJoin: Math.min(200, Math.max(0, input.aheadTablesAtJoin)),
        status: 'waiting',
        source: input.source,
        acceptedSplitTable: input.acceptedSplitTable,
        acceptedLongWait: input.acceptedLongWait,
        forceUnlocked: false,
        cancelledBy: 'none',
        guestCancelDismissed: false,
        cancelSecretHash: cancelHashBytes,
        createdAt: serverTimestamp(),
        notifiedAt: null,
        finishedAt: null,
        actualWaitMinutes: null,
        updatedAt: serverTimestamp(),
      });

      tx.set(privateRef, {
        ticketId,
        dateStr: input.dateStr,
        phone: cleanPhone,
        customerName: (input.customerName || '').slice(0, 40),
        notes: (input.notes || '').slice(0, 200),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.set(lookupRef, {
        ticketId,
        dateStr: input.dateStr,
        queueNumber: nextNumber,
        cancelSecret,
        updatedAt: serverTimestamp(),
      });

      return { ticketId, queueNumber: nextNumber, cancelSecret };
    });

    return result;
  } catch (err) {
    if (err instanceof DuplicateActiveTicketError) throw err;
    handleFirestoreError(err, OperationType.WRITE, 'queue_public');
  }
}

export async function lookupTicketByPhone(
  dateStr: string,
  phone: string,
): Promise<{
  ticket: QueueTicketPublic | null;
  cancelSecret: string;
} | null> {
  const lookupId = await buildPhoneLookupId(dateStr, phone);
  try {
    const lookupSnap = await getDoc(doc(db, 'phone_lookup', lookupId));
    if (!lookupSnap.exists()) return null;
    const { ticketId, cancelSecret } = lookupSnap.data() as {
      ticketId: string;
      cancelSecret: string;
    };
    const ticketSnap = await getDoc(doc(db, 'queue_public', ticketId));
    if (!ticketSnap.exists()) return null;
    return {
      ticket: ticketSnap.data() as QueueTicketPublic,
      cancelSecret,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `phone_lookup/${lookupId}`);
  }
}

function calcActualWaitMinutes(createdAt: Timestamp | null): number {
  if (!createdAt) return 0;
  return Math.min(1440, Math.max(0, Math.round((Date.now() - createdAt.toMillis()) / 60000)));
}

export async function guestCancelTicket(
  ticketId: string,
  cancelSecret: string,
  createdAt: Timestamp | null,
): Promise<void> {
  try {
    await updateDoc(doc(db, 'queue_public', ticketId), {
      status: 'cancelled',
      cancelledBy: 'guest',
      finishedAt: serverTimestamp(),
      actualWaitMinutes: calcActualWaitMinutes(createdAt),
      cancelTokenUsed: cancelSecret,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `queue_public/${ticketId}`);
  }
}

export async function guestSetPreOrdered(
  ticketId: string,
  cancelSecret: string,
  marked: boolean,
): Promise<void> {
  try {
    await updateDoc(doc(db, 'queue_public', ticketId), {
      preOrderedAt: marked ? serverTimestamp() : null,
      preOrderedBy: marked ? 'guest' : null,
      cancelTokenUsed: cancelSecret,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `queue_public/${ticketId}`);
  }
}

export async function staffNotifyTicket(
  ticketId: string,
  status: 'notified' | 'missed',
): Promise<void> {
  try {
    await updateDoc(doc(db, 'queue_public', ticketId), {
      status,
      notifiedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `queue_public/${ticketId}`);
  }
}

export async function staffFinishTicket(
  ticketId: string,
  status: 'seated' | 'cancelled',
  createdAt: Timestamp | null,
  cancelledBy: CancelledBy = 'staff',
): Promise<void> {
  try {
    await updateDoc(doc(db, 'queue_public', ticketId), {
      status,
      finishedAt: serverTimestamp(),
      actualWaitMinutes: calcActualWaitMinutes(createdAt),
      cancelledBy: status === 'cancelled' ? cancelledBy : 'none',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `queue_public/${ticketId}`);
  }
}

// Day-end housekeeping (Lin 2026-12-22): staff sometimes forget to finish
// the last group, leaving previous-day tickets open forever. Whenever staff
// or boss open the system, close every previous-day queue ticket that is
// still open (waiting / notified / missed). Uses the exact same write shape
// as a manual staff cancel, so no rules change is needed. Today's tickets
// are never touched, and reservations are never touched.
//
// The queue_public list rule only allows queries constrained by dateStr
// (every other list query in this app filters by dateStr), so a status-only
// query across all dates is denied by the rules. Look back day by day over
// the last LOOKBACK_DAYS days instead — staff open the system daily, so a
// stale ticket is never older than a day or two in practice.
const AUTO_CLOSE_LOOKBACK_DAYS = 14;

export async function autoCloseStaleTickets(todayStr: string): Promise<number> {
  const openStatuses: TicketStatus[] = ['waiting', 'notified', 'missed'];
  let closed = 0;
  for (let back = 1; back <= AUTO_CLOSE_LOOKBACK_DAYS; back++) {
    const dayStr = addDaysDateStr(todayStr, -back);
    let snap;
    try {
      snap = await getDocs(
        query(collection(db, 'queue_public'), where('dateStr', '==', dayStr)),
      );
    } catch (err) {
      console.warn('[autoCloseStaleTickets] query failed for', dayStr, err);
      continue;
    }
    for (const ticketDoc of snap.docs) {
      const t = ticketDoc.data() as QueueTicketPublic;
      if (!openStatuses.includes(t.status)) continue;
      try {
        await staffFinishTicket(ticketDoc.id, 'cancelled', t.createdAt ?? null, 'staff');
        closed++;
      } catch (err) {
        // One bad ticket must not stop the rest of the sweep.
        console.warn('[autoCloseStaleTickets] close failed for', ticketDoc.id, err);
      }
    }
  }
  return closed;
}

export async function staffDismissGuestCancel(ticketId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'queue_public', ticketId), {
      guestCancelDismissed: true,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `queue_public/${ticketId}`);
  }
}

export async function staffSetPreOrdered(ticketId: string, marked: boolean): Promise<void> {
  try {
    await updateDoc(doc(db, 'queue_public', ticketId), {
      preOrderedAt: marked ? serverTimestamp() : null,
      preOrderedBy: marked ? 'staff' : null,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `queue_public/${ticketId}`);
  }
}

export async function staffUpdateTicketNotes(
  ticketId: string,
  notes: string,
  customerName?: string,
): Promise<void> {
  try {
    const payload: Record<string, unknown> = {
      notes: notes.slice(0, 200),
      updatedAt: serverTimestamp(),
    };
    if (customerName !== undefined) {
      payload.customerName = customerName.slice(0, 40);
    }
    await updateDoc(doc(db, 'queue_private', ticketId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `queue_private/${ticketId}`);
  }
}

export async function staffAdjustSettings(partial: {
  queueOpen?: boolean;
  maxQueueTables?: number;
}): Promise<void> {
  try {
    await updateDoc(doc(db, 'store', 'settings'), {
      ...partial,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'store/settings');
  }
}

export async function bossUpdateSettings(next: StoreSettings): Promise<void> {
  try {
    const { updatedAt: _ignore, ...clean } = next;
    await setDoc(doc(db, 'store', 'settings'), {
      ...clean,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'store/settings');
  }
}

export async function bossUpdatePrivateConfig(next: StorePrivateConfig): Promise<void> {
  try {
    const { updatedAt: _ignore, ...clean } = next;
    await setDoc(doc(db, 'store_private', 'config'), {
      ...clean,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'store_private/config');
  }
}

export async function bossForceUnlockTicket(
  ticketId: string,
  forceUnlocked: boolean,
): Promise<void> {
  try {
    await updateDoc(doc(db, 'queue_public', ticketId), {
      forceUnlocked,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `queue_public/${ticketId}`);
  }
}

export async function bossRescueTicket(ticketId: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'queue_public', ticketId), {
      status: 'waiting',
      cancelledBy: 'none',
      guestCancelDismissed: false,
      notifiedAt: null,
      finishedAt: null,
      actualWaitMinutes: null,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `queue_public/${ticketId}`);
  }
}

export interface CreateReservationInput {
  dateStr: string;
  timeStr: string;
  customerName: string;
  phone: string;
  partySize: number;
  childChairs: number;
  notes: string;
  acceptedSplitTable: boolean;
  isOverbooked: boolean;
  isBossOverride: boolean;
}

export async function createReservation(input: CreateReservationInput): Promise<string> {
  const resId = `${input.dateStr}_R_${generateRandomHex(6)}`;
  const tablesNeeded = calcTablesNeeded(input.partySize);
  const hourBucket = input.timeStr.slice(0, 2);
  const slotId = `${input.dateStr}_${hourBucket}`;
  const settingsRef = doc(db, 'store', 'settings');
  const hourCountRef = doc(db, 'reservation_hour_counts', slotId);
  const resRef = doc(db, 'reservations', resId);
  const loadRef = doc(db, 'reservation_load', input.dateStr);

  try {
    // Seed initial hourly count from existing reservations only if the counter doc doesn't exist yet
    let seedConfirmedTables = 0;
    const preCheckHourSnap = await getDoc(hourCountRef);
    if (!preCheckHourSnap.exists()) {
      const sameDateSnap = await getDocs(
        query(collection(db, 'reservations'), where('dateStr', '==', input.dateStr)),
      );
      for (const d of sameDateSnap.docs) {
        const r = d.data() as Reservation;
        if (r.status === 'confirmed' && r.timeStr.slice(0, 2) === hourBucket) {
          seedConfirmedTables += r.tablesNeeded || 0;
        }
      }
    }

    await runTransaction(db, async (tx) => {
      const [settingsSnap, hourCountSnap] = await Promise.all([
        tx.get(settingsRef),
        tx.get(hourCountRef),
      ]);

      const liveSettings: StoreSettings = settingsSnap.exists()
        ? { ...DEFAULT_SETTINGS, ...(settingsSnap.data() as Partial<StoreSettings>) }
        : DEFAULT_SETTINGS;

      if (!liveSettings.reservationsOpen && !input.isBossOverride) {
        throw new Error('目前遠端已關閉訂位，無法新增訂位');
      }

      const currentHourTables = hourCountSnap.exists()
        ? (hourCountSnap.data() as { confirmedTables?: number }).confirmedTables || 0
        : seedConfirmedTables;

      const hourLimit =
        input.timeStr < liveSettings.cutoffTime
          ? liveSettings.beforeCutoffMaxTablesPerHour
          : liveSettings.afterCutoffMaxTablesPerHour;

      const partyTooLarge = input.partySize > liveSettings.maxPartySizePerScan;
      const exceedsHourLimit = currentHourTables + tablesNeeded > hourLimit;

      if ((exceedsHourLimit || partyTooLarge) && !input.isOverbooked) {
        throw new ReservationOverbookError(
          currentHourTables,
          hourLimit,
          tablesNeeded,
          partyTooLarge,
        );
      }

      const nextConfirmedTables = Math.min(100, currentHourTables + tablesNeeded);
      if (hourCountSnap.exists()) {
        tx.update(hourCountRef, {
          confirmedTables: nextConfirmedTables,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(hourCountRef, {
          dateStr: input.dateStr,
          hourBucket,
          confirmedTables: nextConfirmedTables,
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(resRef, {
        id: resId,
        dateStr: input.dateStr,
        timeStr: input.timeStr,
        customerName: input.customerName.trim().slice(0, 40),
        phone: normalizePhone(input.phone).slice(0, 20),
        partySize: input.partySize,
        tablesNeeded,
        childChairs: input.childChairs,
        notes: input.notes.trim().slice(0, 200),
        acceptedSplitTable: input.acceptedSplitTable,
        isOverbooked: input.isOverbooked,
        isBossOverride: input.isBossOverride,
        status: 'confirmed',
        createdAt: serverTimestamp(),
        finishedAt: null,
        updatedAt: serverTimestamp(),
      });

      // Keep the public tally in step: a new confirmed reservation counts
      // toward the wait guests see once it is due soon.
      tx.set(
        loadRef,
        {
          dateStr: input.dateStr,
          entries: {
            [resId]: { timeStr: input.timeStr, tables: tablesNeeded },
          },
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      );
    });

    return resId;
  } catch (err) {
    if (
      err instanceof ReservationOverbookError ||
      (err instanceof Error && err.message.includes('目前遠端已關閉訂位'))
    ) {
      throw err;
    }
    handleFirestoreError(err, OperationType.CREATE, `reservations/${resId}`);
  }
}

export async function updateReservationStatus(
  resId: string,
  status: 'seated' | 'cancelled',
): Promise<void> {
  const resRef = doc(db, 'reservations', resId);
  try {
    await runTransaction(db, async (tx) => {
      const resSnap = await tx.get(resRef);
      if (!resSnap.exists()) return;

      const resData = resSnap.data() as Reservation;
      const hourBucket = resData.timeStr.slice(0, 2);
      const hourCountRef = doc(db, 'reservation_hour_counts', `${resData.dateStr}_${hourBucket}`);
      const loadRef = doc(db, 'reservation_load', resData.dateStr);
      const [hourCountSnap, loadSnap] = await Promise.all([
        tx.get(hourCountRef),
        tx.get(loadRef),
      ]);

      tx.update(resRef, {
        status,
        finishedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (resData.status === 'confirmed' && hourCountSnap.exists()) {
        const cur = (hourCountSnap.data() as { confirmedTables?: number }).confirmedTables || 0;
        tx.update(hourCountRef, {
          confirmedTables: Math.max(0, cur - (resData.tablesNeeded || 0)),
          updatedAt: serverTimestamp(),
        });
      }

      // Terminal states leave the public tally so the table stops counting
      // toward the wait guests see.
      if (resData.status === 'confirmed' && loadSnap.exists()) {
        const entries = (loadSnap.data() as ReservationLoad).entries || {};
        if (resId in entries) {
          tx.update(loadRef, {
            [`entries.${resId}`]: deleteField(),
            updatedAt: serverTimestamp(),
          });
        }
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `reservations/${resId}`);
  }
}

export async function updateReservationNotes(resId: string, notes: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'reservations', resId), {
      notes: notes.slice(0, 200),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `reservations/${resId}`);
  }
}

// Self-heal for reservation_load/{dateStr}: rebuild the entries map from the
// day's confirmed reservations and write only when it actually differs.
// Covers reservations created before the tally existed and any missed update.
export async function syncReservationLoad(
  dateStr: string,
  reservations: Reservation[],
): Promise<void> {
  const entries: Record<string, ReservationLoadEntry> = {};
  for (const r of reservations) {
    if (r.dateStr === dateStr && r.status === 'confirmed') {
      entries[r.id] = { timeStr: r.timeStr, tables: r.tablesNeeded || 0 };
    }
  }

  const canonical = (m: Record<string, ReservationLoadEntry>) =>
    JSON.stringify(
      Object.keys(m)
        .sort()
        .map((k) => [k, m[k].timeStr, m[k].tables]),
    );

  try {
    const ref = doc(db, 'reservation_load', dateStr);
    const snap = await getDoc(ref);
    const current = snap.exists() ? (snap.data() as ReservationLoad).entries || {} : {};
    if (canonical(current) === canonical(entries)) return;
    await setDoc(ref, {
      dateStr,
      entries,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `reservation_load/${dateStr}`);
  }
}
