# Security Specification — ClearFrame Studio Firestore Rules

## 1. Data Invariants
1. **Strict Ownership & PII Isolation**: A `/users/{userId}` document contains PII (`email`, `displayName`, `photoURL`) and may only be read, created, updated, or deleted by the authenticated, email-verified user whose `request.auth.uid == userId`. Collection listing on `/users` is completely forbidden.
2. **Master Gate & Identity Integrity**: Every `/users/{userId}/archives/{archiveId}` document requires the parent `/users/{userId}` document to exist on creation, must have `ownerId == request.auth.uid == userId`, and `id == archiveId` matching `^[a-zA-Z0-9_\\-]+$`.
3. **Immutable Ownership & Timestamps**: `uid`, `id`, `ownerId`, and `createdAt` can never be mutated after creation. `createdAt` and `updatedAt` must equal `request.time`.
4. **Bounded Payloads**: All strings have explicit `.size()` upper bounds, `watermarks` array is bounded to `<= 12` entries, and `crop` must contain valid numeric keys `['x', 'y', 'width', 'height']`.

## 2. "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated read**: `get(/users/userA/archives/item1)` with `auth == null`.
2. **Cross-user PII read**: `get(/users/userA)` signed in as `userB`.
3. **Users collection scrape**: `list(/users)` signed in as any user.
4. **Unverified email write**: `create(/users/userA)` with `email_verified: false`.
5. **Identity spoofing on profile**: `create(/users/userA)` with `{ uid: "userB", ... }` signed in as `userA`.
6. **Shadow/Ghost field injection on profile**: `create(/users/userA)` adding `{ isAdmin: true }`.
7. **ID poisoning (oversized or invalid chars)**: `create(/users/userA/archives/../../evil)` or 500-char ID.
8. **Orphaned archive write**: `create(/users/userA/archives/a1)` when `/users/userA` does not exist.
9. **Archive owner spoofing**: `create(/users/userA/archives/a1)` with `ownerId: "userB"` while signed in as `userA`.
10. **Client-forged timestamp**: `create(/users/userA/archives/a1)` with `createdAt` != `request.time`.
11. **Unbounded array / Denial of Wallet**: `create(/users/userA/archives/a1)` with 50 entries in `watermarks` or `thumbnailDataUrl` > 120,000 chars.
12. **Immutable field mutation on update**: `update(/users/userA/archives/a1)` attempting to change `ownerId` or `createdAt`, or injecting an unlisted field.
