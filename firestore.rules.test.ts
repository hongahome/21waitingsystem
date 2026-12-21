/**
 * Payload-First Security TDD specification for Firestore Rules verification.
 * Verifies that all Dirty Dozen attack payloads are rejected with PERMISSION_DENIED.
 */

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

/**
 * Dual-admin positive cases (Lin, 2026-12-21): both highest-level administrators
 * must be ALLOWED, and a verified non-admin must still be DENIED admin-only access.
 * `auth` here describes the caller's verified email for the rules test harness.
 */
export const ADMIN_ACCESS_CASES = [
  { name: 'Admin #1 (hongahome@gmail.com) read store_private/config', path: 'store_private/config', op: 'get', auth: { email: 'hongahome@gmail.com', email_verified: true }, expected: 'ALLOW' },
  { name: 'Admin #2 (chh306@gmail.com) read store_private/config', path: 'store_private/config', op: 'get', auth: { email: 'chh306@gmail.com', email_verified: true }, expected: 'ALLOW' },
  { name: 'Unverified second admin read store_private/config', path: 'store_private/config', op: 'get', auth: { email: 'chh306@gmail.com', email_verified: false }, expected: 'PERMISSION_DENIED' },
  { name: 'Verified non-admin read store_private/config', path: 'store_private/config', op: 'get', auth: { email: 'someone-else@example.com', email_verified: true }, expected: 'PERMISSION_DENIED' },
] as const;
