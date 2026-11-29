# Attendance call teams

Managers open an attendance session and expand **צוות מתקשרים למפגש** to select responsible students. Each student signs in with the account linked to their student card and opens **אזור השיחות שלי → שיחות למפגשים**. Managers can also enter the queue. No caller is assigned automatically when this feature is deployed.

A caller receives one invitee per session, exclusively for five minutes. Reopening the queue (including another account linked to the same caller student) reuses the lease without extending it. An expired token cannot save changes. The queue derives eligible invitees from the session's current roster, not the legacy graduate assignments.

- **טופל** records the call and removes the invitee from that session's queue. An optional attendance status updates the session's attendance record.
- **דחה** releases immediately and retries after five minutes.
- **לא ענה** releases immediately and stays eligible for another attempt at the back of the queue, without a waiting period. Invitees with fewer prior call attempts are selected first, so first contact takes precedence even when a new invitee joins after retries already exist. It does not change attendance.
- All three actions request the next available invitee. If none are available, the caller can retry later.
- Removing a caller releases their lease. Locked sessions and unapproved accounts cannot operate the queue.

The manager panel shows completion counts and the latest 100 call attempts. The assigned caller sees only the current invitee's name, class, phone, attendance status and last five call attempts. Both the signed-in desk and the public חפ״ק can search by name or phone and list all meeting students with attendance and call outcomes. The directory does not expose full student cards or contact fields; phones for calling remain on the exclusively allocated lead. Selecting a student preserves the same exclusive lease rules. Calls are made by the user's telephone application via a `tel:` link; no automatic dialing or messages are sent.

Three additive tables are initialized on first use. Schema setup uses a transaction-scoped advisory lock. Queue mutations use a single Neon HTTP transaction, lock the session row, and run subsequent statements at READ COMMITTED. A partial unique index also enforces one active lease per caller per session. Completion, attendance update and contact log are atomic and lease-token retries are idempotent.

## Regression tests

Run `npm install --prefix tests/attendance-calls`, then `npm test --prefix tests/attendance-calls`.

These tests execute the production SQL in PGlite (embedded PostgreSQL) with isolated synthetic users and rosters. They cover concurrent requests, lease reuse/expiry, caller identity, authorization, team removal, session locks, roster removal, status validation, retry delays, idempotency and rollback. PGlite serializes transactions; multi-connection lock scheduling on hosted Neon is not a load test in this suite.

## Manual lookup and student information

Responsible users already listed on a session also have access while it is unlocked. The caller can search only the current session's invitees by name or telephone and claim a specific student, including a previously completed/deferred lead. A live lease held by someone else cannot be overridden. A successful manual switch releases the caller's previous lease; a failed switch retains it.

The **עדכון פרטי תלמיד** panel uses the system's FIELD_SECTIONS and enum definitions. It loads values only for the current lease, accepts only known fields, and writes the student payload plus its search/index columns atomically with a contact audit entry. An exact database revision prevents overwriting a card changed since opening it. Expiry, locking or loss of membership prevents saving. The TEAM class value controls staff access and may only be assigned or changed by a manager.
