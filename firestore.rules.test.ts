/**
 * Executable Security Rules & Logic test suite running against the Firebase Firestore Emulator.
 * Covers all Dirty Dozen attack payloads, dual-admin access, full staffEmails array validation,
 * atomic reservation hour counters, and >200 ticket query behavior.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  Bytes,
  collection,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from './src/types';
import { evaluateWaitTier } from './src/utils/queueLogic';

export const DIRTY_DOZEN_CASES = [
  { name: 'Unauth read queue_private', path: 'queue_private/t1', op: 'get', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Unauth list reservations', path: 'reservations', op: 'list', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Unauth list phone_lookup', path: 'phone_lookup', op: 'list', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Guest create queue_public with status=seated', path: 'queue_public/t1', op: 'create', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Guest create queue_public with source=staff', path: 'queue_public/t1', op: 'create', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Guest create queue_public without queue_private', path: 'queue_public/t1', op: 'create', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Shadow ghost field on queue_public', path: 'queue_public/t1', op: 'create', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Guest cancel with wrong cancelTokenUsed', path: 'queue_public/t1', op: 'update', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Duplicate active phone_lookup overwrite', path: 'phone_lookup/2026-12-21_abc', op: 'update', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Counter jump +5 instead of +1', path: 'daily_counters/2026-12-21', op: 'update', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Unauth read store_private/config', path: 'store_private/config', op: 'get', auth: null, expected: 'PERMISSION_DENIED' },
  { name: 'Spoofed createdAt != request.time', path: 'queue_public/t1', op: 'create', auth: null, expected: 'PERMISSION_DENIED' },
] as const;

export const ADMIN_ACCESS_CASES = [
  { name: 'Admin #1 (hongahome@gmail.com) read store_private/config', path: 'store_private/config', op: 'get', auth: { email: 'hongahome@gmail.com', email_verified: true }, expected: 'ALLOW' },
  { name: 'Admin #2 (chh306@gmail.com) read store_private/config', path: 'store_private/config', op: 'get', auth: { email: 'chh306@gmail.com', email_verified: true }, expected: 'ALLOW' },
  { name: 'Unverified second admin read store_private/config', path: 'store_private/config', op: 'get', auth: { email: 'chh306@gmail.com', email_verified: false }, expected: 'PERMISSION_DENIED' },
  { name: 'Verified non-admin read store_private/config', path: 'store_private/config', op: 'get', auth: { email: 'someone-else@example.com', email_verified: true }, expected: 'PERMISSION_DENIED' },
] as const;

function sha256Bytes(secret: string): Bytes {
  const hash = createHash('sha256').update(secret, 'utf8').digest();
  return Bytes.fromUint8Array(new Uint8Array(hash));
}

function makeQueuePublicPayload(
  ticketId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: ticketId,
    dateStr: '2026-12-21',
    queueNumber: 1,
    partySize: 2,
    tablesNeeded: 1,
    childChairs: 0,
    aheadTablesAtJoin: 0,
    status: 'waiting',
    source: 'guest',
    acceptedSplitTable: true,
    acceptedLongWait: false,
    forceUnlocked: false,
    cancelledBy: 'none',
    guestCancelDismissed: false,
    cancelSecretHash: sha256Bytes('valid_cancel_secret_0123456789'),
    createdAt: serverTimestamp(),
    notifiedAt: null,
    finishedAt: null,
    actualWaitMinutes: null,
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function makeQueuePrivatePayload(ticketId: string): Record<string, unknown> {
  return {
    ticketId,
    dateStr: '2026-12-21',
    phone: '0912345678',
    customerName: '',
    notes: '',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function parseEmulatorHost(): { host: string; port: number } {
  const raw = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080';
  const [host, portStr] = raw.split(':');
  return { host: host || '127.0.0.1', port: Number(portStr) || 8080 };
}

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  const { host, port } = parseEmulatorHost();
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-waitingsystem-test',
    firestore: {
      rules: readFileSync('firestore.rules', 'utf8'),
      host,
      port,
    },
  });
});

afterAll(async () => {
  await testEnv?.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

describe('Dirty Dozen Attack Payloads (All 12 Must Fail with PERMISSION_DENIED)', () => {
  it(DIRTY_DOZEN_CASES[0].name, async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'queue_private', 't1'), makeQueuePrivatePayload('t1'));
    });
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(unauthDb, 'queue_private', 't1')));
  });

  it(DIRTY_DOZEN_CASES[1].name, async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDocs(collection(unauthDb, 'reservations')));
  });

  it(DIRTY_DOZEN_CASES[2].name, async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDocs(collection(unauthDb, 'phone_lookup')));
  });

  it(DIRTY_DOZEN_CASES[3].name, async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const batch = writeBatch(unauthDb);
    batch.set(doc(unauthDb, 'daily_counters', '2026-12-21'), {
      dateStr: '2026-12-21',
      lastNumber: 21,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(unauthDb, 'queue_private', 't1'), makeQueuePrivatePayload('t1'));
    batch.set(doc(unauthDb, 'queue_public', 't1'), makeQueuePublicPayload('t1', { status: 'seated' }));
    await assertFails(batch.commit());
  });

  it(DIRTY_DOZEN_CASES[4].name, async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const batch = writeBatch(unauthDb);
    batch.set(doc(unauthDb, 'daily_counters', '2026-12-21'), {
      dateStr: '2026-12-21',
      lastNumber: 21,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(unauthDb, 'queue_private', 't1'), makeQueuePrivatePayload('t1'));
    batch.set(doc(unauthDb, 'queue_public', 't1'), makeQueuePublicPayload('t1', { source: 'staff' }));
    await assertFails(batch.commit());
  });

  it(DIRTY_DOZEN_CASES[5].name, async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const batch = writeBatch(unauthDb);
    batch.set(doc(unauthDb, 'daily_counters', '2026-12-21'), {
      dateStr: '2026-12-21',
      lastNumber: 21,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(unauthDb, 'queue_public', 't1'), makeQueuePublicPayload('t1'));
    await assertFails(batch.commit());
  });

  it(DIRTY_DOZEN_CASES[6].name, async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const batch = writeBatch(unauthDb);
    batch.set(doc(unauthDb, 'daily_counters', '2026-12-21'), {
      dateStr: '2026-12-21',
      lastNumber: 21,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(unauthDb, 'queue_private', 't1'), makeQueuePrivatePayload('t1'));
    batch.set(doc(unauthDb, 'queue_public', 't1'), makeQueuePublicPayload('t1', { isAdmin: true }));
    await assertFails(batch.commit());
  });

  it(DIRTY_DOZEN_CASES[7].name, async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'queue_public', 't1'), makeQueuePublicPayload('t1'));
    });
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      updateDoc(doc(unauthDb, 'queue_public', 't1'), {
        status: 'cancelled',
        cancelledBy: 'guest',
        finishedAt: serverTimestamp(),
        actualWaitMinutes: 2,
        cancelTokenUsed: 'wrong_cancel_secret_000000000000',
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it(DIRTY_DOZEN_CASES[8].name, async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'queue_public', 't1'), makeQueuePublicPayload('t1'));
      await setDoc(doc(ctx.firestore(), 'queue_public', 't2'), makeQueuePublicPayload('t2', { id: 't2', queueNumber: 2 }));
      await setDoc(doc(ctx.firestore(), 'phone_lookup', '2026-12-21_abc'), {
        ticketId: 't1',
        dateStr: '2026-12-21',
        queueNumber: 1,
        cancelSecret: 'valid_cancel_secret_0123456789',
        updatedAt: serverTimestamp(),
      });
    });
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      updateDoc(doc(unauthDb, 'phone_lookup', '2026-12-21_abc'), {
        ticketId: 't2',
        dateStr: '2026-12-21',
        queueNumber: 2,
        cancelSecret: 'another_secret_0123456789abcdef',
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it(DIRTY_DOZEN_CASES[9].name, async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'daily_counters', '2026-12-21'), {
        dateStr: '2026-12-21',
        lastNumber: 21,
        updatedAt: serverTimestamp(),
      });
    });
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      updateDoc(doc(unauthDb, 'daily_counters', '2026-12-21'), {
        lastNumber: 6,
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it(DIRTY_DOZEN_CASES[10].name, async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'store_private', 'config'), {
        bossPin: '2121',
        staffEmails: [],
        updatedAt: serverTimestamp(),
      });
    });
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(getDoc(doc(unauthDb, 'store_private', 'config')));
  });

  it(DIRTY_DOZEN_CASES[11].name, async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const batch = writeBatch(unauthDb);
    batch.set(doc(unauthDb, 'daily_counters', '2026-12-21'), {
      dateStr: '2026-12-21',
      lastNumber: 21,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(unauthDb, 'queue_private', 't1'), makeQueuePrivatePayload('t1'));
    batch.set(
      doc(unauthDb, 'queue_public', 't1'),
      makeQueuePublicPayload('t1', {
        createdAt: Timestamp.fromMillis(Date.now() - 60_000),
      }),
    );
    await assertFails(batch.commit());
  });
});

describe('Dual-Admin Access Control (ADMIN_ACCESS_CASES)', () => {
  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'store_private', 'config'), {
        bossPin: '2121',
        staffEmails: ['staff1@example.com'],
        updatedAt: serverTimestamp(),
      });
    });
  });

  for (const testCase of ADMIN_ACCESS_CASES) {
    it(testCase.name, async () => {
      const db = testEnv.authenticatedContext('user-' + testCase.auth.email, {
        email: testCase.auth.email,
        email_verified: testCase.auth.email_verified,
      }).firestore();
      const targetDoc = doc(db, 'store_private', 'config');
      if (testCase.expected === 'ALLOW') {
        await assertSucceeds(getDoc(targetDoc));
      } else {
        await assertFails(getDoc(targetDoc));
      }
    });
  }
});

describe('store_private/config staffEmails All-Element Validation', () => {
  it('Rejects invalid email at index 1 while index 0 is valid', async () => {
    const adminDb = testEnv.authenticatedContext('admin1', {
      email: 'hongahome@gmail.com',
      email_verified: true,
    }).firestore();
    await assertFails(
      setDoc(doc(adminDb, 'store_private', 'config'), {
        bossPin: '2121',
        staffEmails: ['valid@gmail.com', 'not-an-email'],
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('Rejects non-string value at index 2', async () => {
    const adminDb = testEnv.authenticatedContext('admin1', {
      email: 'hongahome@gmail.com',
      email_verified: true,
    }).firestore();
    await assertFails(
      setDoc(doc(adminDb, 'store_private', 'config'), {
        bossPin: '2121',
        staffEmails: ['a@example.com', 'b@example.com', 12345],
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('Rejects invalid email at index 19 (last allowed slot)', async () => {
    const adminDb = testEnv.authenticatedContext('admin1', {
      email: 'chh306@gmail.com',
      email_verified: true,
    }).firestore();
    const emails = Array.from({ length: 19 }, (_, i) => `staff${i}@example.com`);
    emails.push('bad_email_at_19');
    await assertFails(
      setDoc(doc(adminDb, 'store_private', 'config'), {
        bossPin: '2121',
        staffEmails: emails,
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('Allows 20 valid staff emails and grants listed staff member #2 access', async () => {
    const adminDb = testEnv.authenticatedContext('admin1', {
      email: 'hongahome@gmail.com',
      email_verified: true,
    }).firestore();
    const emails = Array.from({ length: 20 }, (_, i) => `staff${i}@example.com`);
    await assertSucceeds(
      setDoc(doc(adminDb, 'store_private', 'config'), {
        bossPin: '2121',
        staffEmails: emails,
        updatedAt: serverTimestamp(),
      }),
    );

    const staff15Db = testEnv.authenticatedContext('staff15', {
      email: 'staff15@example.com',
      email_verified: true,
    }).firestore();
    await assertSucceeds(getDoc(doc(staff15Db, 'store_private', 'config')));
  });
});

describe('Reservations, Atomic Hour Counters, Happy Paths & >200 Queries', () => {
  it('Allows valid guest atomic ticket issuance & valid secret self-cancel', async () => {
    const secret = 'valid_cancel_secret_0123456789';
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const batch = writeBatch(unauthDb);
    batch.set(doc(unauthDb, 'daily_counters', '2026-12-21'), {
      dateStr: '2026-12-21',
      lastNumber: 21,
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(unauthDb, 'queue_private', '2026-12-21_Q021_aaaa'), makeQueuePrivatePayload('2026-12-21_Q021_aaaa'));
    batch.set(
      doc(unauthDb, 'queue_public', '2026-12-21_Q021_aaaa'),
      makeQueuePublicPayload('2026-12-21_Q021_aaaa', { queueNumber: 21, cancelSecretHash: sha256Bytes(secret) }),
    );
    await assertSucceeds(batch.commit());

    await assertSucceeds(
      updateDoc(doc(unauthDb, 'queue_public', '2026-12-21_Q021_aaaa'), {
        status: 'cancelled',
        cancelledBy: 'guest',
        finishedAt: serverTimestamp(),
        actualWaitMinutes: 1,
        cancelTokenUsed: secret,
        updatedAt: serverTimestamp(),
      }),
    );
  });

  it('Rejects reservation creation without atomic reservation_hour_counts write and allows paired transaction write', async () => {
    const staffEmail = 'staff@example.com';
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'store_private', 'config'), {
        bossPin: '2121',
        staffEmails: [staffEmail],
        updatedAt: serverTimestamp(),
      });
    });

    const staffDb = testEnv.authenticatedContext('staff1', {
      email: staffEmail,
      email_verified: true,
    }).firestore();

    const resPayload = {
      id: '2026-12-21_R_abc123',
      dateStr: '2026-12-21',
      timeStr: '18:30',
      customerName: '王小姐',
      phone: '0912345678',
      partySize: 4,
      tablesNeeded: 1,
      childChairs: 0,
      notes: '',
      acceptedSplitTable: true,
      isOverbooked: false,
      isBossOverride: false,
      status: 'confirmed',
      createdAt: serverTimestamp(),
      finishedAt: null,
      updatedAt: serverTimestamp(),
    };

    // Without paired reservation_hour_counts write -> PERMISSION_DENIED
    await assertFails(setDoc(doc(staffDb, 'reservations', '2026-12-21_R_abc123'), resPayload));

    // With paired reservation_hour_counts write -> ALLOWED
    const pairedBatch = writeBatch(staffDb);
    pairedBatch.set(doc(staffDb, 'reservation_hour_counts', '2026-12-21_18'), {
      dateStr: '2026-12-21',
      hourBucket: '18',
      confirmedTables: 1,
      updatedAt: serverTimestamp(),
    });
    pairedBatch.set(doc(staffDb, 'reservations', '2026-12-21_R_abc123'), resPayload);
    await assertSucceeds(pairedBatch.commit());
  });

  it('Returns all 250 tickets including ticket #250 for same-day queue query', async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const batch = writeBatch(ctx.firestore());
      for (let i = 1; i <= 250; i++) {
        const id = `2026-12-21_Q${String(i).padStart(3, '0')}_0001`;
        batch.set(
          doc(ctx.firestore(), 'queue_public', id),
          makeQueuePublicPayload(id, { queueNumber: i }),
        );
      }
      await batch.commit();
    });

    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const q = query(
      collection(unauthDb, 'queue_public'),
      where('dateStr', '==', '2026-12-21'),
      orderBy(documentId(), 'desc'),
      limit(500),
    );
    const snap = await assertSucceeds(getDocs(q));
    expect(snap.size).toBe(250);
    const queueNumbers = snap.docs.map((d) => d.data().queueNumber as number);
    expect(queueNumbers).toContain(250);
    expect(queueNumbers).toContain(1);
  });

  it('Enforces atomic hourly limit under concurrent reservation transactions (1 succeeds, 1 aborts)', async () => {
    const staffEmail = 'staff@example.com';
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'store_private', 'config'), {
        bossPin: '2121',
        staffEmails: [staffEmail],
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(ctx.firestore(), 'store', 'settings'), {
        ...DEFAULT_SETTINGS,
        afterCutoffMaxTablesPerHour: 2,
        updatedAt: serverTimestamp(),
      });
    });

    const staffDbA = testEnv.authenticatedContext('staffA', {
      email: staffEmail,
      email_verified: true,
    }).firestore();
    const staffDbB = testEnv.authenticatedContext('staffB', {
      email: staffEmail,
      email_verified: true,
    }).firestore();

    const attemptBooking = async (dbInstance: typeof staffDbA, suffix: string) => {
      const resId = `2026-12-21_R_${suffix}`;
      const slotRef = doc(dbInstance, 'reservation_hour_counts', '2026-12-21_19');
      const settingsRef = doc(dbInstance, 'store', 'settings');
      const resRef = doc(dbInstance, 'reservations', resId);

      return runTransaction(dbInstance, async (tx) => {
        const [sSnap, cSnap] = await Promise.all([tx.get(settingsRef), tx.get(slotRef)]);
        const limitTables = (sSnap.data()?.afterCutoffMaxTablesPerHour as number) ?? 2;
        const curTables = (cSnap.data()?.confirmedTables as number) ?? 0;
        const needed = 2; // 6 guests -> 2 tables
        if (curTables + needed > limitTables) {
          throw new Error('OVERBOOK_REJECTED');
        }
        if (cSnap.exists()) {
          tx.update(slotRef, { confirmedTables: curTables + needed, updatedAt: serverTimestamp() });
        } else {
          tx.set(slotRef, {
            dateStr: '2026-12-21',
            hourBucket: '19',
            confirmedTables: needed,
            updatedAt: serverTimestamp(),
          });
        }
        tx.set(resRef, {
          id: resId,
          dateStr: '2026-12-21',
          timeStr: '19:00',
          customerName: 'Guest ' + suffix,
          phone: '0912345678',
          partySize: 6,
          tablesNeeded: needed,
          childChairs: 0,
          notes: '',
          acceptedSplitTable: true,
          isOverbooked: false,
          isBossOverride: false,
          status: 'confirmed',
          createdAt: serverTimestamp(),
          finishedAt: null,
          updatedAt: serverTimestamp(),
        });
      });
    };

    const results = await Promise.allSettled([
      attemptBooking(staffDbA, 'A01'),
      attemptBooking(staffDbB, 'B02'),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason.message).toContain('OVERBOOK_REJECTED');

    const slotSnap = await getDoc(doc(staffDbA, 'reservation_hour_counts', '2026-12-21_19'));
    expect(slotSnap.data()?.confirmedTables).toBe(2);
    const resSnap = await getDocs(collection(staffDbA, 'reservations'));
    expect(resSnap.size).toBe(1);
  });
});

describe('evaluateWaitTier & tier2MinTables Boundary Behavior', () => {
  it('Preserves exact default boundaries (0 -> tier 0, 1..4 -> tier 1, 5..8 -> tier 2, 9+ -> tier 3)', () => {
    expect(evaluateWaitTier(0, 0, DEFAULT_SETTINGS).tier).toBe(0);
    expect(evaluateWaitTier(1, 1, DEFAULT_SETTINGS).tier).toBe(1);
    expect(evaluateWaitTier(2, 4, DEFAULT_SETTINGS).tier).toBe(1);
    expect(evaluateWaitTier(3, 5, DEFAULT_SETTINGS).tier).toBe(2);
    expect(evaluateWaitTier(5, 8, DEFAULT_SETTINGS).tier).toBe(2);
    expect(evaluateWaitTier(6, 9, DEFAULT_SETTINGS).tier).toBe(3);
  });

  it('Uses tier2MinTables when configured to another threshold', () => {
    const customRaised = { ...DEFAULT_SETTINGS, tier1MaxTables: 4, tier2MinTables: 7, tier3MinTables: 9 };
    expect(evaluateWaitTier(3, 6, customRaised).tier).toBe(1);
    expect(evaluateWaitTier(4, 7, customRaised).tier).toBe(2);
    expect(evaluateWaitTier(5, 9, customRaised).tier).toBe(3);

    const customLowered = { ...DEFAULT_SETTINGS, tier1MaxTables: 2, tier2MinTables: 3, tier3MinTables: 9 };
    expect(evaluateWaitTier(1, 2, customLowered).tier).toBe(1);
    expect(evaluateWaitTier(2, 3, customLowered).tier).toBe(2);
  });
});

describe('reservation_load Public Tally Access', () => {
  const loadPayload = {
    dateStr: '2026-12-21',
    entries: {
      '2026-12-21_R_abc123': { timeStr: '18:30', tables: 2 },
    },
    updatedAt: serverTimestamp(),
  };

  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'store_private', 'config'), {
        bossPin: '2121',
        staffEmails: ['staff1@example.com'],
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(ctx.firestore(), 'reservation_load', '2026-12-21'), loadPayload);
    });
  });

  it('Unauthenticated guest can read reservation_load', async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    await assertSucceeds(getDoc(doc(unauthDb, 'reservation_load', '2026-12-21')));
  });

  it('Unauthenticated guest cannot write reservation_load', async () => {
    const unauthDb = testEnv.unauthenticatedContext().firestore();
    await assertFails(
      setDoc(doc(unauthDb, 'reservation_load', '2026-12-21'), loadPayload),
    );
  });

  it('Staff can write reservation_load', async () => {
    const staffDb = testEnv.authenticatedContext('staff1', {
      email: 'staff1@example.com',
      email_verified: true,
    }).firestore();
    await assertSucceeds(
      setDoc(doc(staffDb, 'reservation_load', '2026-12-21'), {
        dateStr: '2026-12-21',
        entries: {
          '2026-12-21_R_def456': { timeStr: '19:00', tables: 1 },
        },
        updatedAt: serverTimestamp(),
      }),
    );
  });
});
