# Security Specification & Payload-First TDD

## 0. Admin Identity
`isAdmin()` means: signed in with a **verified** email that is one of the two highest-level administrators — `hongahome@gmail.com` or `chh306@gmail.com` (dual-admin, decided by Lin on 2026-12-21). This definition lives in `firestore.rules` (`isAdmin()`) and is mirrored in the app as `ADMIN_EMAILS` / `isAdminEmail()` in `src/utils/queueLogic.ts`; the two must stay in sync. Anyone else is at most store staff (via `store_private/config.staffEmails`), never admin.

## 1. Data Invariants
1. **PII Isolation**: Customer phone numbers, names, and internal staff notes exist exclusively in `queue_private` and `reservations`. Neither collection is readable by unauthenticated guests.
2. **Atomic Ticket Issuance**: Every `queue_public/{ticketId}` document MUST be created atomically alongside its corresponding `queue_private/{ticketId}` document and `daily_counters/{dateStr}` increment (`existsAfter`).
3. **Sequential Counter Integrity**: `daily_counters/{dateStr}.lastNumber` can only start at `1` on create and increment by `+1` on update.
4. **Duplicate Phone Prevention**: `phone_lookup/{lookupId}` cannot be overwritten by a guest while the referenced ticket is still active (`waiting`, `notified`, or `missed`).
5. **Authenticated Guest Self-Cancel**: Guests can only cancel their own ticket by presenting `cancelTokenUsed` whose SHA-256 digest matches `cancelSecretHash`, and can only transition `status` to `'cancelled'` with `cancelledBy == 'guest'`.
6. **Terminal State Protection**: Once a ticket reaches `'seated'` or `'cancelled'`, staff cannot mutate it; only the authenticated Admin (`isAdmin()`) can rescue or override.
7. **Server Timestamps**: All `createdAt` and `updatedAt` fields must equal `request.time`.

## 2. Dirty Dozen Payloads (Blocked as PERMISSION_DENIED)
1. Unauthenticated read/list on `queue_private` or `reservations`.
2. Unauthenticated list on `phone_lookup` (preventing phone hash enumeration).
3. Guest creating `queue_public` with `status: 'seated'` or `forceUnlocked: true`.
4. Guest creating `queue_public` with `source: 'staff'` or when `queueOpen == false`.
5. Guest creating `queue_public` without matching `queue_private` in the same batch (`existsAfter` fail).
6. Guest adding shadow/ghost field `isAdmin: true` to `queue_public` (`hasOnly` fail).
7. Guest cancelling another customer's ticket without valid `cancelTokenUsed` matching `cancelSecretHash`.
8. Overwriting `phone_lookup` for a phone number that currently has an active `waiting` ticket.
9. Updating `daily_counters` by jumping `+5` instead of `+1`.
10. Unauthenticated user updating `store/settings` or reading `store_private/config` (`bossPin`).
11. Staff member (non-admin) attempting to overwrite `bossPin` in `store_private/config` or `cutoffTime` in `store/settings`.
12. Creating any document with spoofed client-side `createdAt` timestamp (`!= request.time`) or oversized >128 char document ID.
