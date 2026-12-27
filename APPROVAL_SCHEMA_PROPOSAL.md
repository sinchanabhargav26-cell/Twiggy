# Persistent Agent Approval — Final Review Proposal

Status: design only. **No migration has been created or applied.** This document is awaiting schema review.

## Existing checkout facts

The existing `User` model owns `UserProfile`, `AuthToken`, `Cart[]`, and `Order[]`; it does not yet own agent approvals. `POST /api/checkout/preview` creates a short-lived HS256 JWT containing the authenticated user, cart ID/version, cart digest, and delivery address. Its lifetime is `CONFIRMATION_TTL_SECONDS` (default 600 seconds). `POST /api/checkout/confirm` verifies the signature, expiry, user subject, cart identity/version, digest, current prices, dietary restrictions, and restaurant availability before atomically checking out the cart and creating the order.

Commerce remains the final authority. This proposal does not replace or weaken that validation.

## Proposed Prisma model

```prisma
enum AgentApprovalStatus {
  PENDING
  APPROVED
  PROCESSING
  CONSUMED
  CANCELLED
  EXPIRED
  FAILED
  RECONCILIATION_REQUIRED
}

model User {
  // existing fields...
  agentApprovals AgentApproval[]
}

model AgentApproval {
  id                         String              @id @default(uuid())
  userId                     String
  conversationId             String
  confirmationTokenHash      String
  confirmationTokenEnc       Bytes?              // AES-256-GCM ciphertext
  confirmationTokenIv        Bytes?              // unique 96-bit IV per encryption
  confirmationTokenTag       Bytes?              // GCM authentication tag
  confirmationTokenKeyVersion Int
  quotedTotal                Int                 // integer paise
  expiresAt                  DateTime
  status                     AgentApprovalStatus @default(PENDING)
  approvedAt                 DateTime?
  processingAt               DateTime?
  processingLeaseExpiresAt   DateTime?
  consumedAt                 DateTime?
  cancelledAt                DateTime?
  failedAt                   DateTime?
  reconciliationRequiredAt   DateTime?
  createdAt                  DateTime            @default(now())
  updatedAt                  DateTime            @updatedAt
  user                       User                @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([userId, conversationId, status])
  @@index([userId, expiresAt, status])
  @@index([status, processingLeaseExpiresAt])
  @@index([confirmationTokenHash])
}
```

There is intentionally no unique constraint on `(userId, conversationId, status)`. Multiple previews and historical approvals must be retained. The token hash is an HMAC-SHA-256 value using a dedicated server secret and is used for lookup/correlation; raw confirmation tokens are never logged.

## Confirmation-token encryption

The real confirmation token is persisted only because the agent must later forward the exact token to the existing `place_order` MCP tool. It must be encrypted with AES-256-GCM using a server-held key, never a database-stored key.

- Generate a cryptographically unique 96-bit IV for every encryption operation; never reuse an IV with the same key.
- Store the ciphertext, IV, authentication tag, and `confirmationTokenKeyVersion`.
- Bind authenticated additional data (AAD) to a canonical value containing both `approvalId` and `userId`, for example `twiggy-agent-approval:v1:<approvalId>:<userId>`.
- On decryption, verify the GCM authentication tag and AAD before accepting the token. Authentication failure is a hard failure; do not attempt alternate plaintext interpretations.
- Maintain versioned active/retired encryption keys outside the database. New records use the active key version; old versions remain available for decryption during a defined rotation window.
- Rotate keys by changing the active version and re-encrypting live pending records under a transaction/controlled job. Never log plaintext tokens during rotation.
- Retire old keys only after all records encrypted with that version are expired, consumed, cancelled, failed, or safely re-encrypted.

## Approval state machine

```text
PENDING --authenticated user approval--> APPROVED
APPROVED --atomic claim--> PROCESSING
PROCESSING --confirmed Commerce success--> CONSUMED

PENDING/APPROVED --expiry--> EXPIRED
PENDING/APPROVED --user cancellation--> CANCELLED
APPROVED/PROCESSING --known remote failure--> FAILED
PROCESSING --lease expires with unknown result--> RECONCILIATION_REQUIRED
```

### PENDING → APPROVED

Only an explicit authenticated frontend action may perform this transition. The request must verify ownership, `PENDING` status, expiry, displayed preview identity, and that the current backend-calculated checkout total in integer paise equals `quotedTotal`. Totals above ₹2,000 require fresh explicit approval for this exact preview. Gemini output, a natural-language “yes,” or an LLM tool call cannot perform this transition.

### APPROVED → PROCESSING

Claim with a single atomic compare-and-update requiring owner, ID, status, and expiry:

```sql
UPDATE "AgentApproval"
SET status = 'PROCESSING',
    "processingAt" = now(),
    "processingLeaseExpiresAt" = now() + :bounded_lease,
    "updatedAt" = now()
WHERE id = :approval_id
  AND "userId" = :user_id
  AND status = 'APPROVED'
  AND "expiresAt" > now();
```

Exactly one affected row is required. A second approval request cannot claim or place the same approval.

## Processing leases and crash recovery

Processing leases must be bounded and configurable. If a lease expires before a definite Commerce response, recovery uses an atomic claim:

```sql
UPDATE "AgentApproval"
SET status = 'RECONCILIATION_REQUIRED',
    "reconciliationRequiredAt" = now(),
    "updatedAt" = now()
WHERE id = :approval_id
  AND status = 'PROCESSING'
  AND "processingLeaseExpiresAt" < now();
```

The recovery process must inspect ownership-protected order state and operational evidence. Confirmed success becomes `CONSUMED`; definite failure becomes `FAILED`; an unknown outcome remains `RECONCILIATION_REQUIRED` for deterministic/operator reconciliation.

**Never automatically retry indeterminate remote order placement.** The current Commerce/MCP contract has no idempotency key, so exactly-once remote execution cannot be claimed. Automatic retry could create a duplicate order. A future idempotency contract requires separate review.

## Totals and final authority

All monetary comparisons use integer paise, never floating-point rupees. `quotedTotal` is stored in paise and compared with the current backend-calculated total before approval and remote placement. Any mismatch requires a new preview and explicit approval. Existing Commerce signature, expiry, cart digest/version, ownership, safety checks, and atomic checkout remain final authority.

## Contract preservation

This proposal preserves all existing Commerce API and MCP contracts, including the exact eight MCP tool names and schemas. It introduces only agent-side approval persistence and state management. No Commerce endpoint, MCP tool, seed data, or existing confirmation-token validation changes are included.

## Not applied

- No `schema.prisma` changes have been made.
- No migration has been created or applied.
- No application source code has been changed.
