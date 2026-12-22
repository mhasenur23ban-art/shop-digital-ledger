# Security Specification: Multi-User Shop Ledger (দোকানের ডিজিটাল হিসাব খাতা)

## 1. Data Invariants
1. Every customer, transaction, and product document lives under `/shops/{shopId}` and can ONLY be read or written by a verified Google-authenticated user whose UID matches `ownerUid` or whose verified email matches `ownerEmail` or `recoveryEmail`.
2. Shop creation (`/shops/{shopId}`) is strictly bound to `shopId == request.auth.uid`, `ownerUid == request.auth.uid`, and `ownerEmail == request.auth.token.email.lower()`.
3. `shopId`, `ownerUid`, `ownerEmail`, and `createdAt` are strictly immutable after creation.
4. Only the primary owner (`ownerUid` / `ownerEmail`) can modify `recoveryEmail`; the recovery email user can read/write shop data and update `shopName` / `gasUrl` / `updatedAt` without hijacking ownership or changing `recoveryEmail`.
5. All `createdAt` and `updatedAt` timestamps must match `request.time`.
6. Every ID path variable (`shopId`, `customerId`, `transactionId`, `productId`) must match `^[a-zA-Z0-9_\-]+$` and be at most 128 chars.
7. Every string field is strictly bounded by `.size()` and every document enforces exact key allowlists (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly()` on update) to eliminate ghost/shadow fields.

## 2. Adversarial Test Payloads ("Dirty Dozen")
1. **Unauthenticated read/write**: Signed-out request to `/shops/uid1` -> `PERMISSION_DENIED`.
2. **Unverified email spoof**: `email_verified: false` matching `ownerEmail` -> `PERMISSION_DENIED`.
3. **Cross-tenant read (`get`)**: User B reading `/shops/uidA/customers/CUST-1001` -> `PERMISSION_DENIED`.
4. **Cross-tenant `list` query**: User B running `collection('shops')` without matching `ownerEmail`/`recoveryEmail`/`ownerUid` -> `PERMISSION_DENIED`.
5. **Shop ID hijacking on create**: User B creating `/shops/uidA` -> `PERMISSION_DENIED`.
6. **Owner UID spoofing on create**: User B creating `/shops/uidB` with `ownerUid: "uidA"` -> `PERMISSION_DENIED`.
7. **Shadow/Ghost field on create**: Creating customer with extra `{ isAdmin: true }` -> `PERMISSION_DENIED`.
8. **Shadow/Ghost field on update**: Updating customer with extra `{ extraField: "hack" }` -> `PERMISSION_DENIED`.
9. **Immutable field mutation**: Updating `ownerEmail` or `ownerUid` or `createdAt` on `/shops/{shopId}` -> `PERMISSION_DENIED`.
10. **Recovery tier escalation**: Recovery email user attempting to overwrite `recoveryEmail` -> `PERMISSION_DENIED`.
11. **ID poisoning**: Document ID containing spaces/slashes/1KB junk (`CUST/../x`) -> `PERMISSION_DENIED`.
12. **Client timestamp forgery / oversized signature**: Creating transaction with `createdAt: "2020-01-01"` or `signatureBase64` > 200,000 chars -> `PERMISSION_DENIED`.
