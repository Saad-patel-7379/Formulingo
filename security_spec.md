# Formulingo Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Public Read / Admin Write on Canonical Formulas (`/formulas/{formulaId}`)**:
   - Anyone can read (`get`, `list`) canonical formulas so learners can practice without mandatory sign-in.
   - Only verified administrators (`isAdmin()`) can `create`, `update`, or `delete` documents in `/formulas/{formulaId}`.
   - `createdAt` is immutable on update and must equal `request.time` on create; `updatedAt` must equal `request.time` on both create and update.
   - `updatedBy` must equal `request.auth.uid`.
2. **Strict Owner Isolation on User Progress (`/users/{userId}/progress/{formulaId}`) & Profile (`/users/{userId}/profile/{docId}`)**:
   - Only the authenticated, email-verified user whose `request.auth.uid == userId` can read or write their own progress and profile documents.
   - `userId` in payload must match `request.auth.uid` and remain immutable on update.
3. **Immutable Admin Audit Logs (`/audit_logs/{logId}`)**:
   - Only `isAdmin()` can read or create audit logs.
   - Audit logs can NEVER be updated or deleted (`allow update, delete: if false;`).
   - `editorUid` must equal `request.auth.uid` and `createdAt == request.time`.
4. **Admin-Only Snapshots, Mappings, Batches, and Admin Registry**:
   - `/db_snapshots/{snapshotId}`, `/import_mappings/{mappingId}`, `/import_batches/{batchId}`, and `/admins/{adminUid}` are strictly restricted to `isAdmin()`.
   - Unverified email tokens (`email_verified == false`) are strictly rejected even if the email string matches the bootstrapped admin email.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated Formula Write**: `auth = null` attempting `create` on `/formulas/arihant-ch01-001` -> `PERMISSION_DENIED`.
2. **Non-Admin Formula Mutation**: Authenticated non-admin user (`uid: 'student_1'`) attempting `update` on `/formulas/arihant-ch01-001` -> `PERMISSION_DENIED`.
3. **Email Spoofing Attack (Unverified Admin Email)**: User with `email: 'psaad2009@gmail.com'` but `email_verified: false` attempting `create` on `/formulas/test-1` -> `PERMISSION_DENIED`.
4. **Shadow Field Injection on Formula Create**: Admin sending an undeclared field `isSuperSecret: true` to `/formulas/test-1` -> `PERMISSION_DENIED` via `.keys().hasOnly(...)`.
5. **Value Poisoning on Formula Update**: Admin updating `latex` with a 5000-character string (exceeding `maxLength: 2000`) -> `PERMISSION_DENIED`.
6. **ID Poisoning Attack**: Creating a formula with path ID containing spaces or special characters (`/formulas/bad id!@#`) -> `PERMISSION_DENIED` via `isValidId()`.
7. **Timestamp Forgery on Formula Create**: Admin setting `createdAt` to a past timestamp instead of `request.time` -> `PERMISSION_DENIED`.
8. **Immortal Field Tampering on Formula Update**: Admin changing `createdAt` or `id` during `update` -> `PERMISSION_DENIED`.
9. **Cross-User Progress Snooping / PII Leak**: Authenticated `user_A` attempting `get` or `list` on `/users/user_B/progress/arihant-ch01-001` -> `PERMISSION_DENIED`.
10. **Cross-User Progress Spoofing**: Authenticated `user_A` attempting to create `/users/user_A/progress/arihant-ch01-001` with `userId: 'user_B'` in payload -> `PERMISSION_DENIED`.
11. **Audit Log Tampering / Deletion**: Admin attempting `update` or `delete` on `/audit_logs/log_1` -> `PERMISSION_DENIED`.
12. **Self-Assigned Admin Privilege Escalation**: Non-admin user attempting `create` on `/admins/student_1` -> `PERMISSION_DENIED`.
