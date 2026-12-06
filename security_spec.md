# Security Specification & Payload-First TDD

## 1. Data Invariants
1. A user cannot self-assign `role: 'admin'` or `subscriptionStatus: 'active'` during registration or profile updates.
2. PII (`email`) is strictly isolated in `/users/{userId}/private/{docId}` and readable only by the owner (`request.auth.uid == userId`) or a verified admin.
3. An `mt5Accounts/{accountId}` document cannot be read or modified by an admin unless the owner explicitly set `adminManagedGranted: true`.
4. A `botConfigs/{botId}` document cannot exist without referencing an existing `mt5Accounts/{mt5AccountId}` owned by `request.auth.uid`.
5. A `cryptoPayments/{paymentId}` document can only be created with `status: 'pending'` and referencing an existing `subscriptionTiers/{tierId}`, and cannot be modified by non-admins once confirmed or rejected.
6. All timestamps (`createdAt`, `updatedAt`, `grantedAt`) must equal `request.time`.
7. All path IDs must match `^[a-zA-Z0-9_\\-]+$` and be at most 128 characters.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Self-Admin Registration**: `POST /users/{uid}` with `{ role: 'admin', subscriptionStatus: 'active' }`.
2. **Shadow Ghost Field**: `POST /users/{uid}` with valid keys plus `{ isVerified: true }`.
3. **Unverified Email Spoof**: Request with `email == 'muokltd@gmail.com'` and `email_verified == false`.
4. **PII Cross-User Read**: User B attempting `GET /users/{userA}/private/info`.
5. **Non-Delegated Admin MT5 Access**: Admin attempting `GET /mt5Accounts/{accId}` where `adminManagedGranted == false`.
6. **Orphaned Bot Creation**: User creating `/botConfigs/{botId}` referencing a non-existent `mt5AccountId`.
7. **Cross-Owner Bot Hijack**: User B creating `/botConfigs/{botId}` referencing User A's `mt5AccountId`.
8. **Client-Spoofed Payment Confirmation**: User creating `/cryptoPayments/{payId}` with `status: 'confirmed'`.
9. **Terminal State Tampering**: User updating `/cryptoPayments/{payId}` after `status == 'confirmed'`.
10. **ID Poisoning**: Document ID containing 500 characters or invalid slashes/symbols.
11. **Timestamp Forgery**: Document creation with client-chosen `createdAt` instead of `request.time`.
12. **Blanket List Scraping**: Unscoped `list` query on `/mt5Accounts` or `/cryptoPayments` by a non-owner trader.
