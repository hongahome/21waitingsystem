import {
  Bytes,
  Timestamp,
  collection,
  doc,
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
  StorePrivateConfig,
  StoreSettings,
} from '../types';
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  buildPhoneLookupId,
  calcTablesNeeded,
  generateRandomHex,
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
  if (!user || !user.emailVerified || user.email !== BOOTSTRAPPED_ADMIN_EMAIL) return;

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
    orderBy('queueNumber', 'asc'),
    limit(200),
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => d.data() as QueueTicketPublic);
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
    limit(200),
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
    limit(200),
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
        : 1;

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
          lastNumber: 1,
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
  try {
    await setDoc(doc(db, 'reservations', resId), {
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
    return resId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `reservations/${resId}`);
  }
}

export async function updateReservationStatus(
  resId: string,
  status: 'seated' | 'cancelled',
): Promise<void> {
  try {
    await updateDoc(doc(db, 'reservations', resId), {
      status,
      finishedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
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
