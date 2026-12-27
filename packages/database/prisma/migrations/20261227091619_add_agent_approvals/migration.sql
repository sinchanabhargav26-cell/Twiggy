-- CreateEnum
CREATE TYPE "AgentApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'PROCESSING', 'CONSUMED', 'CANCELLED', 'EXPIRED', 'FAILED', 'RECONCILIATION_REQUIRED');

-- CreateTable
CREATE TABLE "AgentApproval" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "confirmationTokenHash" TEXT NOT NULL,
    "confirmationTokenEnc" BYTEA,
    "confirmationTokenIv" BYTEA,
    "confirmationTokenTag" BYTEA,
    "confirmationTokenKeyVersion" INTEGER,
    "cartId" TEXT,
    "cartVersion" INTEGER,
    "orderId" TEXT,
    "quotedTotal" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "status" "AgentApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "approvedAt" TIMESTAMP(3),
    "processingAt" TIMESTAMP(3),
    "processingLeaseExpiresAt" TIMESTAMP(3),
    "consumedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "reconciliationRequiredAt" TIMESTAMP(3),
    "reconciliationLeaseExpiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentApproval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentApproval_userId_conversationId_status_idx" ON "AgentApproval"("userId", "conversationId", "status");

-- CreateIndex
CREATE INDEX "AgentApproval_userId_expiresAt_status_idx" ON "AgentApproval"("userId", "expiresAt", "status");

-- CreateIndex
CREATE INDEX "AgentApproval_status_processingLeaseExpiresAt_idx" ON "AgentApproval"("status", "processingLeaseExpiresAt");

-- CreateIndex
CREATE INDEX "AgentApproval_status_reconciliationLeaseExpiresAt_idx" ON "AgentApproval"("status", "reconciliationLeaseExpiresAt");

-- CreateIndex
CREATE INDEX "AgentApproval_confirmationTokenHash_idx" ON "AgentApproval"("confirmationTokenHash");

-- CreateIndex
CREATE INDEX "AgentApproval_cartId_idx" ON "AgentApproval"("cartId");

-- CreateIndex
CREATE INDEX "AgentApproval_orderId_idx" ON "AgentApproval"("orderId");

-- AddForeignKey
ALTER TABLE "AgentApproval" ADD CONSTRAINT "AgentApproval_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Ensure encryption fields are either all NULL or all populated.
ALTER TABLE "AgentApproval"
ADD CONSTRAINT "AgentApproval_encryption_fields_all_or_none_check"
CHECK (
    (
        "confirmationTokenEnc" IS NULL
        AND "confirmationTokenIv" IS NULL
        AND "confirmationTokenTag" IS NULL
        AND "confirmationTokenKeyVersion" IS NULL
    )
    OR
    (
        "confirmationTokenEnc" IS NOT NULL
        AND "confirmationTokenIv" IS NOT NULL
        AND "confirmationTokenTag" IS NOT NULL
        AND "confirmationTokenKeyVersion" IS NOT NULL
    )
);