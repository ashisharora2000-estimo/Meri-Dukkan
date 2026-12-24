# Hamari Dukkan — Firestore Security Spec

## 1. Data Invariants
1. **Tenant Ownership**: Every `/shops/{shopId}` document belongs strictly to a single verified Firebase user (`ownerUid == request.auth.uid && request.auth.token.email_verified == true`).
2. **Master Gate**: Every subcollection document (`items`, `invoices`, `reconciliations`) verifies ownership against the parent `/shops/{shopId}` document via `get()` on create/update/delete/get and validates `resource.data.ownerUid == request.auth.uid` on `list`.
3. **Immutable Identity**: `ownerUid`, `shopId`, and `createdAt` can never be mutated after creation.
4. **MPIN Privacy**: Plaintext MPIN (`0000` or custom) is never stored; only a 64-char lowercase hex SHA-256 hash (`mpinHash`) is stored.
5. **Terminal Invoice State**: Once an invoice reaches `status == 'reconciled'`, it cannot be edited or reverted by client writes.
6. **Terminal Filing State**: Once a reconciliation period reaches `filingStatus == 'filed'`, it cannot be edited by client writes.
7. **Temporal Integrity**: `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
8. **Strict Key & Size Discipline**: Every string has explicit `.size()` bounds, IDs match `^[a-zA-Z0-9_\\-]+$`, line item arrays are capped at `50`, and no shadow/unknown keys are allowed.

## 2. The "Dirty Dozen" Attack Payloads
1. **Unauthenticated read of `/shops/s1`** → Denied (`request.auth == null`).
2. **Cross-tenant read of another owner's `/shops/other/invoices/inv1`** → Denied (`ownerUid != request.auth.uid`).
3. **Unverified email write to `/shops/s1`** → Denied (`email_verified == false`).
4. **Identity spoofing (`ownerUid: "victim_uid"`) on shop create** → Denied (`ownerUid != request.auth.uid`).
5. **Shadow field injection (`isAdmin: true`) on shop update** → Denied (`affectedKeys().hasOnly(...)`).
6. **Resource poisoning (`shopId` length 1500 chars)** → Denied (`isValidId(shopId)`).
7. **Unbounded array (`lineItems` length 51)** → Denied (`lineItems.size() <= 50`).
8. **Invalid GST rate (`gstRate: 99`) on inventory item** → Denied (`gstRate in [0, 5, 12, 18, 28]`).
9. **Client-forged timestamp (`createdAt: "2020-01-01"`)** → Denied (`createdAt == request.time`).
10. **Mutating a reconciled invoice (`status: "reconciled"` → `"draft"`)** → Denied (terminal state lock).
11. **Mutating `ownerUid` or `shopId` on item update** → Denied (immutability + `affectedKeys`).
12. **Blanket list query on `/shops` without `ownerUid` filter** → Denied (`resource.data.ownerUid == request.auth.uid`).
