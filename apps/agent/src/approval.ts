import crypto from "node:crypto";
import type { AgentApproval } from "@prisma/client";
import { prisma } from "../../../packages/database/src/client.js";

export const APPROVAL_STATUSES = {
  pending: "PENDING",
  approved: "APPROVED",
  processing: "PROCESSING",
  consumed: "CONSUMED",
  cancelled: "CANCELLED",
  expired: "EXPIRED",
  failed: "FAILED",
  reconciliationRequired: "RECONCILIATION_REQUIRED",
} as const;

export function getProcessingLeaseMs(): number {
  const value = Number(process.env.APPROVAL_PROCESSING_LEASE_MS ?? 30_000);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("APPROVAL_PROCESSING_LEASE_MS_INVALID");
  }
  return value;
}

export function getReconciliationLeaseMs(): number {
  const value = Number(process.env.APPROVAL_RECONCILIATION_LEASE_MS ?? 30_000);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("APPROVAL_RECONCILIATION_LEASE_MS_INVALID");
  }
  return value;
}

function encryptionKey(): Buffer {
  const raw = process.env.APPROVAL_ENCRYPTION_KEY;
  if (!raw) throw new Error("APPROVAL_ENCRYPTION_KEY_NOT_CONFIGURED");
  const value = Buffer.from(raw, "base64");
  if (value.length !== 32) throw new Error("APPROVAL_ENCRYPTION_KEY_INVALID");
  return value;
}

function keyVersion(): number {
  const value = Number(process.env.APPROVAL_ENCRYPTION_KEY_VERSION ?? 1);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error("APPROVAL_ENCRYPTION_KEY_VERSION_INVALID");
  }
  return value;
}

function aad(id: string, userId: string): Buffer {
  return Buffer.from(`twiggy-agent-approval:v1:${id}:${userId}`);
}

export function hashApprovalToken(token: string): string {
  const secret = process.env.TOKEN_HASH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("TOKEN_HASH_SECRET_NOT_CONFIGURED");
  }
  return crypto.createHmac("sha256", secret).update(token).digest("hex");
}

export function encryptApprovalToken(token: string, id: string, userId: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  cipher.setAAD(aad(id, userId));
  const enc = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return {
    enc,
    iv,
    tag: cipher.getAuthTag(),
    keyVersion: keyVersion(),
  };
}

export function decryptApprovalToken(row: {
  confirmationTokenEnc: Uint8Array | null;
  confirmationTokenIv: Uint8Array | null;
  confirmationTokenTag: Uint8Array | null;
  confirmationTokenKeyVersion: number | null;
  id: string;
  userId: string;
}): string {
  if (
    !row.confirmationTokenEnc ||
    !row.confirmationTokenIv ||
    !row.confirmationTokenTag ||
    !row.confirmationTokenKeyVersion
  ) {
    throw new Error("APPROVAL_TOKEN_NOT_ENCRYPTED");
  }

  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(row.confirmationTokenIv),
  );
  decipher.setAAD(aad(row.id, row.userId));
  decipher.setAuthTag(Buffer.from(row.confirmationTokenTag));

  return Buffer.concat([
    decipher.update(Buffer.from(row.confirmationTokenEnc)),
    decipher.final(),
  ]).toString("utf8");
}

export function toPublicApproval(row: AgentApproval) {
  return {
    id: row.id,
    conversationId: row.conversationId,
    status: row.status,
    quotedTotal: row.quotedTotal,
    cartId: row.cartId,
    cartVersion: row.cartVersion,
    orderId: row.orderId,
    expiresAt: row.expiresAt,
    approvedAt: row.approvedAt,
    consumedAt: row.consumedAt,
    cancelledAt: row.cancelledAt,
    failedAt: row.failedAt,
    reconciliationRequiredAt: row.reconciliationRequiredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function createApproval(input: {
  userId: string;
  conversationId: string;
  token: string;
  quotedTotal: number;
  cartId: string;
  cartVersion: number;
  expiresAt: Date;
}): Promise<AgentApproval> {
  if (!input.cartId || input.cartId.trim().length === 0) {
    throw new Error("INVALID_CART_ID");
  }

  if (!Number.isSafeInteger(input.cartVersion) || input.cartVersion < 1) {
    throw new Error("INVALID_CART_VERSION");
  }

  if (!Number.isSafeInteger(input.quotedTotal) || input.quotedTotal < 0) {
    throw new Error("INVALID_QUOTED_TOTAL");
  }

  if (
    !(input.expiresAt instanceof Date) ||
    Number.isNaN(input.expiresAt.getTime()) ||
    input.expiresAt.getTime() <= Date.now()
  ) {
    throw new Error("INVALID_OR_EXPIRED_CONFIRMATION");
  }

  const id = crypto.randomUUID();
  const encrypted = encryptApprovalToken(input.token, id, input.userId);

  return prisma.agentApproval.create({
    data: {
      id,
      userId: input.userId,
      conversationId: input.conversationId,
      confirmationTokenHash: hashApprovalToken(input.token),
      confirmationTokenEnc: encrypted.enc,
      confirmationTokenIv: encrypted.iv,
      confirmationTokenTag: encrypted.tag,
      confirmationTokenKeyVersion: encrypted.keyVersion,
      quotedTotal: input.quotedTotal,
      cartId: input.cartId,
      cartVersion: input.cartVersion,
      expiresAt: input.expiresAt,
      status: APPROVAL_STATUSES.pending,
    },
  });
}

export async function expireIfNeeded(userId: string, id: string): Promise<void> {
  await prisma.agentApproval.updateMany({
    where: {
      id,
      userId,
      status: { in: [APPROVAL_STATUSES.pending, APPROVAL_STATUSES.approved] },
      expiresAt: { lte: new Date() },
    },
    data: { status: APPROVAL_STATUSES.expired },
  });
}

export type VerifiedPreviewData = {
  cartId: string;
  cartVersion: number;
  quotedTotal: number;
  digest: string;
  expiresAt: string;
  restaurantId?: string;
  deliveryAddress?: string;
};

export type VerifyPreviewCallResult =
  | { ok: true; data: VerifiedPreviewData; expiresAt: Date }
  | { ok: false; status: number; code: string; ambiguous: boolean };

export async function requestCommercePreviewVerification(
  apiBase: string,
  bearerToken: string,
  confirmationToken: string,
): Promise<VerifyPreviewCallResult> {
  let response: Response;

  try {
    response = await fetch(`${apiBase}/api/checkout/verify-preview`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ confirmationToken }),
    });
  } catch {
    return {
      ok: false,
      status: 503,
      code: "COMMERCE_API_UNAVAILABLE",
      ambiguous: true,
    };
  }

  let body: { data?: Partial<VerifiedPreviewData>; error?: string };

  try {
    body = (await response.json()) as {
      data?: Partial<VerifiedPreviewData>;
      error?: string;
    };
  } catch {
    return {
      ok: false,
      status: 502,
      code: "INVALID_COMMERCE_RESPONSE",
      ambiguous: true,
    };
  }

  if (!response.ok || !body.data) {
    return {
      ok: false,
      status: response.status,
      code: body.error ?? "CHECKOUT_PREVIEW_INVALID",
      ambiguous: response.status >= 500,
    };
  }

  const { cartId, cartVersion, quotedTotal, digest, expiresAt } = body.data;

  if (
    typeof cartId !== "string" ||
    cartId.trim().length === 0 ||
    !Number.isSafeInteger(cartVersion) ||
    (cartVersion as number) < 1 ||
    !Number.isSafeInteger(quotedTotal) ||
    (quotedTotal as number) < 0 ||
    typeof digest !== "string" ||
    digest.trim().length === 0 ||
    typeof expiresAt !== "string"
  ) {
    return {
      ok: false,
      status: 502,
      code: "INVALID_COMMERCE_RESPONSE",
      ambiguous: true,
    };
  }

  const parsedExpiry = new Date(expiresAt);

  if (
    Number.isNaN(parsedExpiry.getTime()) ||
    parsedExpiry.getTime() <= Date.now()
  ) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_OR_EXPIRED_CONFIRMATION",
      ambiguous: false,
    };
  }

  return {
    ok: true,
    data: {
      cartId,
      cartVersion: cartVersion as number,
      quotedTotal: quotedTotal as number,
      digest,
      expiresAt,
      restaurantId: body.data.restaurantId,
      deliveryAddress: body.data.deliveryAddress,
    },
    expiresAt: parsedExpiry,
  };
}

export async function verifyApprovalSnapshot(
  apiBase: string,
  bearerToken: string,
  approval: AgentApproval,
  confirmationToken: string,
): Promise<VerifyPreviewCallResult> {
  const verified = await requestCommercePreviewVerification(
    apiBase,
    bearerToken,
    confirmationToken,
  );

  if (!verified.ok) {
    return verified;
  }

  if (
    approval.cartId !== verified.data.cartId ||
    approval.cartVersion !== verified.data.cartVersion ||
    approval.quotedTotal !== verified.data.quotedTotal
  ) {
    return {
      ok: false,
      status: 409,
      code: "APPROVAL_SNAPSHOT_MISMATCH",
      ambiguous: false,
    };
  }

  return verified;
}

export type ParsedPlaceOrderResult =
  | {
      ok: true;
      orderId: string;
      order: Record<string, unknown>;
      replayed: boolean;
    }
  | {
      ok: false;
      ambiguous: boolean;
      httpStatus?: number;
      code: string;
      message: string;
    };

export function parseMcpPlaceOrderResult(
  result: unknown,
): ParsedPlaceOrderResult {
  if (!result || typeof result !== "object") {
    return {
      ok: false,
      ambiguous: true,
      code: "INVALID_MCP_RESPONSE",
      message: "MCP place_order returned an invalid response.",
    };
  }

  const record = result as {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
  };

  const text = record.content?.find((item) => item.type === "text")?.text ?? "";

  if (record.isError) {
    const match = /^Commerce API returned (\d{3}):\s*([\s\S]*)$/.exec(text);

    if (match) {
      const httpStatus = Number(match[1]);
      let code = "ORDER_REJECTED";

      try {
        const parsedErr = JSON.parse(match[2]) as { error?: string };
        if (typeof parsedErr.error === "string" && parsedErr.error.length > 0) {
          code = parsedErr.error;
        }
      } catch {
        // Keep default code when body is not JSON.
      }

      return {
        ok: false,
        ambiguous: httpStatus >= 500,
        httpStatus,
        code,
        message: text,
      };
    }

    return {
      ok: false,
      ambiguous: true,
      code: "ORDER_PROCESSING_AMBIGUOUS",
      message: text || "MCP place_order returned an unclassified error.",
    };
  }

  try {
    const parsed = JSON.parse(text) as {
      success?: boolean;
      replayed?: boolean;
      data?: Record<string, unknown>;
    };

    if (
      parsed.success === true &&
      parsed.data &&
      typeof parsed.data.id === "string" &&
      parsed.data.id.length > 0
    ) {
      return {
        ok: true,
        orderId: parsed.data.id,
        order: parsed.data,
        replayed: Boolean(parsed.replayed),
      };
    }
  } catch {
    // Fall through to ambiguous error.
  }

  return {
    ok: false,
    ambiguous: true,
    code: "INVALID_ORDER_RESPONSE",
    message: "MCP place_order response did not contain a valid order ID.",
  };
}

export type ReconciliationOutcome =
  | { status: 404; outcome: "NOT_FOUND" }
  | { status: 409; outcome: "IN_PROGRESS" | "INVALID_STATE"; approval: ReturnType<typeof toPublicApproval> }
  | { status: 200; outcome: "CONSUMED" | "ALREADY_CONSUMED"; approval: ReturnType<typeof toPublicApproval>; order: unknown }
  | { status: 409; outcome: "RECONCILIATION_REQUIRED" | "ORDER_NOT_FOUND"; approval: ReturnType<typeof toPublicApproval>; cartStillActive?: boolean; cartVersionMatches?: boolean };

export async function reconcileApproval(
  userId: string,
  id: string,
): Promise<ReconciliationOutcome> {
  const existing = await prisma.agentApproval.findFirst({
    where: { id, userId },
  });

  if (!existing) {
    return { status: 404, outcome: "NOT_FOUND" };
  }

  if (existing.status === APPROVAL_STATUSES.consumed && existing.orderId) {
    const order = await prisma.order.findFirst({
      where: { id: existing.orderId, userId },
      include: { items: true },
    });

    if (order) {
      return {
        status: 200,
        outcome: "ALREADY_CONSUMED",
        approval: toPublicApproval(existing),
        order,
      };
    }

    return {
      status: 409,
      outcome: "ORDER_NOT_FOUND",
      approval: toPublicApproval(existing),
    };
  }

  // If an order ID is already durably recorded on the approval row (for example,
  // Commerce committed the order before the Agent finished updating CONSUMED),
  // finalize CONSUMED without placing another order.
  if (
    existing.orderId &&
    (existing.status === APPROVAL_STATUSES.processing ||
      existing.status === APPROVAL_STATUSES.reconciliationRequired ||
      existing.status === APPROVAL_STATUSES.approved)
  ) {
    const order = await prisma.order.findFirst({
      where: { id: existing.orderId, userId },
      include: { items: true },
    });

    if (!order) {
      const now = new Date();
      await prisma.agentApproval.updateMany({
        where: {
          id: existing.id,
          userId,
          orderId: existing.orderId,
          status: { in: [APPROVAL_STATUSES.processing, APPROVAL_STATUSES.approved] },
        },
        data: {
          status: APPROVAL_STATUSES.reconciliationRequired,
          reconciliationRequiredAt: now,
          processingLeaseExpiresAt: null,
        },
      });

      const refreshed = await prisma.agentApproval.findFirstOrThrow({
        where: { id: existing.id, userId },
      });

      return {
        status: 409,
        outcome: "ORDER_NOT_FOUND",
        approval: toPublicApproval(refreshed),
      };
    }

    const now = new Date();
    await prisma.agentApproval.updateMany({
      where: {
        id: existing.id,
        userId,
        orderId: order.id,
        status: {
          in: [
            APPROVAL_STATUSES.processing,
            APPROVAL_STATUSES.reconciliationRequired,
            APPROVAL_STATUSES.approved,
          ],
        },
      },
      data: {
        status: APPROVAL_STATUSES.consumed,
        consumedAt: now,
        processingLeaseExpiresAt: null,
        reconciliationLeaseExpiresAt: null,
      },
    });

    const refreshed = await prisma.agentApproval.findFirstOrThrow({
      where: { id: existing.id, userId },
    });

    return {
      status: 200,
      outcome: "CONSUMED",
      approval: toPublicApproval(refreshed),
      order,
    };
  }

  const now = new Date();

  if (existing.status === APPROVAL_STATUSES.processing) {
    if (
      existing.processingLeaseExpiresAt &&
      existing.processingLeaseExpiresAt.getTime() > now.getTime()
    ) {
      return {
        status: 409,
        outcome: "IN_PROGRESS",
        approval: toPublicApproval(existing),
      };
    }

    await prisma.agentApproval.updateMany({
      where: {
        id: existing.id,
        userId,
        status: APPROVAL_STATUSES.processing,
        orderId: null,
        OR: [
          { processingLeaseExpiresAt: null },
          { processingLeaseExpiresAt: { lte: now } },
        ],
      },
      data: {
        status: APPROVAL_STATUSES.reconciliationRequired,
        reconciliationRequiredAt: now,
        processingLeaseExpiresAt: null,
      },
    });
  } else if (existing.status !== APPROVAL_STATUSES.reconciliationRequired) {
    return {
      status: 409,
      outcome: "INVALID_STATE",
      approval: toPublicApproval(existing),
    };
  }

  const leaseEnd = new Date(now.getTime() + getReconciliationLeaseMs());
  const claim = await prisma.agentApproval.updateMany({
    where: {
      id: existing.id,
      userId,
      status: APPROVAL_STATUSES.reconciliationRequired,
      OR: [
        { reconciliationLeaseExpiresAt: null },
        { reconciliationLeaseExpiresAt: { lte: now } },
      ],
    },
    data: {
      reconciliationLeaseExpiresAt: leaseEnd,
    },
  });

  if (claim.count !== 1) {
    const current = await prisma.agentApproval.findFirstOrThrow({
      where: { id: existing.id, userId },
    });
    return {
      status: 409,
      outcome: "IN_PROGRESS",
      approval: toPublicApproval(current),
    };
  }

  try {
    const claimed = await prisma.agentApproval.findFirstOrThrow({
      where: { id: existing.id, userId },
    });

    if (claimed.orderId) {
      const order = await prisma.order.findFirst({
        where: { id: claimed.orderId, userId },
        include: { items: true },
      });

      if (order) {
        await prisma.agentApproval.updateMany({
          where: {
            id: claimed.id,
            userId,
            status: APPROVAL_STATUSES.reconciliationRequired,
            orderId: order.id,
          },
          data: {
            status: APPROVAL_STATUSES.consumed,
            consumedAt: new Date(),
            reconciliationLeaseExpiresAt: null,
          },
        });

        const finalRow = await prisma.agentApproval.findFirstOrThrow({
          where: { id: claimed.id, userId },
        });

        return {
          status: 200,
          outcome: "CONSUMED",
          approval: toPublicApproval(finalRow),
          order,
        };
      }
    }

    const cart = claimed.cartId
      ? await prisma.cart.findFirst({
          where: { id: claimed.cartId, userId },
        })
      : null;

    await prisma.agentApproval.updateMany({
      where: {
        id: claimed.id,
        userId,
        status: APPROVAL_STATUSES.reconciliationRequired,
      },
      data: {
        reconciliationLeaseExpiresAt: null,
      },
    });

    const refreshed = await prisma.agentApproval.findFirstOrThrow({
      where: { id: claimed.id, userId },
    });

    return {
      status: 409,
      outcome: "RECONCILIATION_REQUIRED",
      approval: toPublicApproval(refreshed),
      cartStillActive: cart?.status === "active",
      cartVersionMatches:
        cart !== null && cart.version === claimed.cartVersion,
    };
  } catch (error) {
    await prisma.agentApproval
      .updateMany({
        where: {
          id: existing.id,
          userId,
          status: APPROVAL_STATUSES.reconciliationRequired,
        },
        data: { reconciliationLeaseExpiresAt: null },
      })
      .catch(() => undefined);
    throw error;
  }
}
