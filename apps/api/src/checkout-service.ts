import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { prisma } from "../../../packages/database/src/client.js";

export async function getActiveCart(userId: string) {
  return prisma.cart.findFirst({
    where: { userId, status: "active" },
    include: {
      items: {
        include: { dish: true },
      },
    },
  });
}

export type ActiveCart = NonNullable<Awaited<ReturnType<typeof getActiveCart>>>;

export function getCheckoutConfig() {
  const secret = process.env.JWT_SECRET;
  const ttlSeconds = Number(process.env.CONFIRMATION_TTL_SECONDS ?? 600);
  const deliveryFee = Number(process.env.DEFAULT_DELIVERY_FEE_PAISE ?? 4000);
  const platformFee = Number(process.env.PLATFORM_FEE_PAISE ?? 2000);
  const taxRate = Number(process.env.TAX_RATE ?? 0.05);

  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must contain at least 32 characters.");
  }

  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds <= 0 ||
    !Number.isSafeInteger(deliveryFee) ||
    deliveryFee < 0 ||
    !Number.isSafeInteger(platformFee) ||
    platformFee < 0 ||
    !Number.isFinite(taxRate) ||
    taxRate < 0 ||
    taxRate > 1
  ) {
    throw new Error("Invalid checkout configuration.");
  }

  return { secret, ttlSeconds, deliveryFee, platformFee, taxRate };
}

export function hashTokenHmac(token: string): string {
  const secret = process.env.TOKEN_HASH_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("TOKEN_HASH_SECRET must contain at least 32 characters.");
  }

  return crypto.createHmac("sha256", secret).update(token).digest("hex");
}

export function timingSafeHexEqual(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }

  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");

  if (bufA.length === 0 || bufA.length !== bufB.length) {
    return false;
  }

  return crypto.timingSafeEqual(bufA, bufB);
}

export function normalizeAllergen(value: string): string {
  const normalized = value.trim().toLowerCase();

  const aliases: Record<string, string> = {
    groundnut: "peanut",
    peanuts: "peanut",
    soya: "soy",
    dairy: "milk",
  };

  return aliases[normalized] ?? normalized;
}

export function isDishAllowed(
  dish: ActiveCart["items"][number]["dish"],
  diet: string,
  allergens: string[],
): string | null {
  if (diet === "veg" && dish.vegType !== "veg") {
    return "DIET_RESTRICTION";
  }

  if (diet === "jain" && (dish.vegType !== "veg" || !dish.jainFriendly)) {
    return "DIET_RESTRICTION";
  }

  if (diet === "eggetarian" && !["veg", "egg"].includes(dish.vegType)) {
    return "DIET_RESTRICTION";
  }

  if (allergens.length > 0 && !dish.allergensKnown) {
    return "ALLERGEN_INFORMATION_UNKNOWN";
  }

  const dishAllergens = dish.allergens.map(normalizeAllergen);
  const restricted = allergens.map(normalizeAllergen);

  if (restricted.some((allergen) => dishAllergens.includes(allergen))) {
    return "ALLERGEN_CONFLICT";
  }

  return null;
}

export async function buildCheckoutSnapshot(
  userId: string,
  cart: ActiveCart,
  requestedAddress?: string,
) {
  if (cart.items.length === 0) {
    return { error: "CART_EMPTY" as const };
  }

  const profile = await prisma.userProfile.findUnique({
    where: { userId },
  });

  if (!profile) {
    return { error: "PROFILE_NOT_FOUND" as const };
  }

  const deliveryAddress =
    requestedAddress?.trim() || profile.address?.trim();

  if (!deliveryAddress) {
    return { error: "ADDRESS_REQUIRED" as const };
  }

  const restaurantIds = [
    ...new Set(cart.items.map((item) => item.dish.restaurantId)),
  ];

  if (restaurantIds.length !== 1) {
    return { error: "MIXED_RESTAURANTS" as const };
  }

  const restaurant = await prisma.restaurant.findUnique({
    where: { id: restaurantIds[0] },
  });

  if (!restaurant) {
    return { error: "RESTAURANT_NOT_FOUND" as const };
  }

  if (!restaurant.isOpen) {
    return { error: "RESTAURANT_CLOSED" as const };
  }

  const restrictedAllergens = profile.allergens ?? [];

  const checkedItems = cart.items.map((item) => ({
    item,
    restriction: isDishAllowed(item.dish, profile.diet, restrictedAllergens),
  }));

  const rejectedItems = checkedItems
    .filter((entry) => entry.restriction !== null)
    .map((entry) => ({
      dishId: entry.item.dishId,
      dishName: entry.item.dish.name,
      reason: entry.restriction,
    }));

  if (rejectedItems.length > 0) {
    return {
      error: "DIETARY_RESTRICTION_CONFLICT" as const,
      rejectedItems,
    };
  }

  const config = getCheckoutConfig();

  const items = cart.items.map((item) => ({
    dishId: item.dishId,
    dishName: item.dish.name,
    quantity: item.quantity,
    unitPrice: item.dish.price,
    previousCartPrice: item.unitPrice,
    priceChanged: item.unitPrice !== item.dish.price,
    prepMinutes: item.dish.prepMinutes,
  }));

  const subtotal = items.reduce(
    (sum, item) => sum + item.unitPrice * item.quantity,
    0,
  );

  const taxes = Math.round(subtotal * config.taxRate);
  const total = subtotal + config.deliveryFee + config.platformFee + taxes;

  // The dataset does not contain the customer's delivery coordinates.
  // This is a city-level fallback, not a live route calculation.
  const fallbackTravelMinutes = 25;
  const preparationMinutes = Math.max(
    ...items.map((item) => item.prepMinutes),
  );
  const estimatedDeliveryMinutes = preparationMinutes + fallbackTravelMinutes;

  const snapshotData = {
    cartId: cart.id,
    cartVersion: cart.version,
    userId,
    restaurantId: restaurant.id,
    deliveryAddress,
    items: items.map((item) => ({
      dishId: item.dishId,
      quantity: item.quantity,
      unitPrice: item.unitPrice,
    })),
  };

  const digest = crypto
    .createHash("sha256")
    .update(JSON.stringify(snapshotData))
    .digest("hex");

  return {
    error: null,
    restaurant,
    deliveryAddress,
    items,
    subtotal,
    deliveryFee: config.deliveryFee,
    platformFee: config.platformFee,
    taxes,
    total,
    estimatedDeliveryMinutes,
    digest,
    cartVersion: cart.version,
    cartId: cart.id,
    userId,
  };
}

export type CheckoutSnapshot = Extract<
  Awaited<ReturnType<typeof buildCheckoutSnapshot>>,
  { error: null }
>;

export type VerifiedConfirmationPayload = {
  sub: string;
  cartId: string;
  cartVersion: number;
  digest: string;
  deliveryAddress: string;
  expiresAt: Date;
};

export type VerifyTokenResult =
  | { ok: true; payload: VerifiedConfirmationPayload }
  | { ok: false; status: 401; error: string };

export function verifyConfirmationToken(
  confirmationToken: string,
  expectedUserId: string,
): VerifyTokenResult {
  const config = getCheckoutConfig();

  let decoded: string | jwt.JwtPayload;

  try {
    decoded = jwt.verify(confirmationToken, config.secret, {
      algorithms: ["HS256"],
    });
  } catch {
    return {
      ok: false,
      status: 401,
      error: "INVALID_OR_EXPIRED_CONFIRMATION",
    };
  }

  if (
    typeof decoded === "string" ||
    decoded.typ !== "checkout-preview" ||
    decoded.sub !== expectedUserId ||
    typeof decoded.cartId !== "string" ||
    decoded.cartId.trim().length === 0 ||
    typeof decoded.deliveryAddress !== "string" ||
    decoded.deliveryAddress.trim().length === 0 ||
    typeof decoded.digest !== "string" ||
    decoded.digest.trim().length === 0 ||
    !Number.isSafeInteger(decoded.cartVersion) ||
    (decoded.cartVersion as number) < 1 ||
    typeof decoded.exp !== "number" ||
    !Number.isFinite(decoded.exp)
  ) {
    return {
      ok: false,
      status: 401,
      error: "INVALID_CONFIRMATION_TOKEN",
    };
  }

  const expiresAtMs = decoded.exp * 1000;

  if (expiresAtMs <= Date.now()) {
    return {
      ok: false,
      status: 401,
      error: "INVALID_OR_EXPIRED_CONFIRMATION",
    };
  }

  return {
    ok: true,
    payload: {
      sub: decoded.sub,
      cartId: decoded.cartId,
      cartVersion: decoded.cartVersion as number,
      digest: decoded.digest,
      deliveryAddress: decoded.deliveryAddress,
      expiresAt: new Date(expiresAtMs),
    },
  };
}

export type VerifyPreviewResult =
  | {
      ok: true;
      payload: VerifiedConfirmationPayload;
      snapshot: CheckoutSnapshot;
    }
  | {
      ok: false;
      status: 401 | 409;
      error: string;
      message?: string;
      rejectedItems?: Array<{
        dishId: string;
        dishName: string;
        reason: string | null;
      }>;
    };

async function verifyActiveCartSnapshot(
  userId: string,
  payload: VerifiedConfirmationPayload,
): Promise<VerifyPreviewResult> {
  const cart = await getActiveCart(userId);

  if (!cart || cart.id !== payload.cartId) {
    return { ok: false, status: 409, error: "CART_CHANGED" };
  }

  const snapshot = await buildCheckoutSnapshot(
    userId,
    cart,
    payload.deliveryAddress,
  );

  if (snapshot.error) {
    return {
      ok: false,
      status: 409,
      error: snapshot.error,
      ...("rejectedItems" in snapshot
        ? { rejectedItems: snapshot.rejectedItems }
        : {}),
    };
  }

  if (
    snapshot.cartVersion !== payload.cartVersion ||
    snapshot.digest !== payload.digest
  ) {
    return {
      ok: false,
      status: 409,
      error: "CHECKOUT_PREVIEW_STALE",
      message: "The cart or its prices changed. Please preview checkout again.",
    };
  }

  return { ok: true, payload, snapshot };
}

export async function verifyCheckoutPreview(
  userId: string,
  confirmationToken: string,
): Promise<VerifyPreviewResult> {
  const tokenResult = verifyConfirmationToken(confirmationToken, userId);

  if (!tokenResult.ok) {
    return tokenResult;
  }

  return verifyActiveCartSnapshot(userId, tokenResult.payload);
}

class TransactionAbortError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: 401 | 404 | 409,
  ) {
    super(code);
  }
}

export type ConfirmCheckoutResult =
  | {
      ok: true;
      status: 200 | 201;
      replayed: boolean;
      order: unknown;
    }
  | {
      ok: false;
      status: 401 | 404 | 409 | 500;
      error: string;
      message?: string;
      rejectedItems?: Array<{
        dishId: string;
        dishName: string;
        reason: string | null;
      }>;
    };

function isSerializationError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2034"
  );
}

export async function confirmCheckoutOrder(
  userId: string,
  confirmationToken: string,
  options?: { approvalId?: string },
): Promise<ConfirmCheckoutResult> {
  const approvalId = options?.approvalId?.trim() || undefined;
  const tokenResult = verifyConfirmationToken(confirmationToken, userId);

  if (!tokenResult.ok) {
    return tokenResult;
  }

  const expectedTokenHash = approvalId
    ? hashTokenHmac(confirmationToken)
    : undefined;

  if (approvalId && expectedTokenHash) {
    const existingApproval = await prisma.agentApproval.findFirst({
      where: { id: approvalId, userId },
    });

    if (!existingApproval) {
      return { ok: false, status: 404, error: "APPROVAL_NOT_FOUND" };
    }

    if (
      !timingSafeHexEqual(
        existingApproval.confirmationTokenHash,
        expectedTokenHash,
      )
    ) {
      return { ok: false, status: 401, error: "INVALID_CONFIRMATION_TOKEN" };
    }

    if (existingApproval.orderId) {
      const existingOrder = await prisma.order.findFirst({
        where: { id: existingApproval.orderId, userId },
        include: { items: true },
      });

      if (!existingOrder) {
        return { ok: false, status: 409, error: "APPROVAL_ORDER_MISSING" };
      }

      if (existingApproval.status !== "CONSUMED") {
        await prisma.agentApproval.updateMany({
          where: {
            id: existingApproval.id,
            userId,
            orderId: existingOrder.id,
            status: { in: ["PROCESSING", "RECONCILIATION_REQUIRED", "APPROVED"] },
          },
          data: {
            status: "CONSUMED",
            consumedAt: new Date(),
            processingLeaseExpiresAt: null,
            reconciliationLeaseExpiresAt: null,
          },
        });
      }

      return {
        ok: true,
        status: 200,
        replayed: true,
        order: existingOrder,
      };
    }

    const now = Date.now();

    if (existingApproval.status !== "PROCESSING") {
      return { ok: false, status: 409, error: "INVALID_APPROVAL_STATE" };
    }

    if (existingApproval.expiresAt.getTime() <= now) {
      return { ok: false, status: 409, error: "APPROVAL_EXPIRED" };
    }

    if (
      !existingApproval.processingLeaseExpiresAt ||
      existingApproval.processingLeaseExpiresAt.getTime() <= now
    ) {
      return { ok: false, status: 409, error: "APPROVAL_LEASE_EXPIRED" };
    }
  }

  const verified = await verifyActiveCartSnapshot(userId, tokenResult.payload);

  if (!verified.ok) {
    return verified;
  }

  const { snapshot } = verified;

  try {
    const result = await prisma.$transaction(
      async (tx) => {
        if (approvalId && expectedTokenHash) {
          const txApproval = await tx.agentApproval.findFirst({
            where: { id: approvalId, userId },
          });

          if (!txApproval) {
            throw new TransactionAbortError("APPROVAL_NOT_FOUND", 404);
          }

          if (
            !timingSafeHexEqual(
              txApproval.confirmationTokenHash,
              expectedTokenHash,
            )
          ) {
            throw new TransactionAbortError("INVALID_CONFIRMATION_TOKEN", 401);
          }

          if (txApproval.orderId) {
            const existingOrder = await tx.order.findFirst({
              where: { id: txApproval.orderId, userId },
              include: { items: true },
            });

            if (!existingOrder) {
              throw new TransactionAbortError("APPROVAL_ORDER_MISSING", 409);
            }

            if (txApproval.status !== "CONSUMED") {
              await tx.agentApproval.updateMany({
                where: {
                  id: txApproval.id,
                  userId,
                  orderId: existingOrder.id,
                  status: {
                    in: ["PROCESSING", "RECONCILIATION_REQUIRED", "APPROVED"],
                  },
                },
                data: {
                  status: "CONSUMED",
                  consumedAt: new Date(),
                  processingLeaseExpiresAt: null,
                  reconciliationLeaseExpiresAt: null,
                },
              });
            }

            return { error: null, replayed: true as const, order: existingOrder };
          }

          const now = Date.now();

          if (txApproval.status !== "PROCESSING") {
            throw new TransactionAbortError("INVALID_APPROVAL_STATE", 409);
          }

          if (txApproval.expiresAt.getTime() <= now) {
            throw new TransactionAbortError("APPROVAL_EXPIRED", 409);
          }

          if (
            !txApproval.processingLeaseExpiresAt ||
            txApproval.processingLeaseExpiresAt.getTime() <= now
          ) {
            throw new TransactionAbortError("APPROVAL_LEASE_EXPIRED", 409);
          }

          if (
            txApproval.cartId !== snapshot.cartId ||
            txApproval.cartVersion !== snapshot.cartVersion ||
            txApproval.quotedTotal !== snapshot.total
          ) {
            throw new TransactionAbortError("APPROVAL_SNAPSHOT_MISMATCH", 409);
          }
        }

        const latestCart = await tx.cart.findFirst({
          where: {
            id: snapshot.cartId,
            userId,
            status: "active",
          },
          include: {
            items: {
              include: { dish: true },
            },
          },
        });

        if (!latestCart || latestCart.version !== snapshot.cartVersion) {
          return { error: "CART_CHANGED" as const };
        }

        const currentItems = latestCart.items
          .map((item) => ({
            dishId: item.dishId,
            quantity: item.quantity,
            unitPrice: item.dish.price,
          }))
          .sort((a, b) => a.dishId.localeCompare(b.dishId));

        const expectedItems = snapshot.items
          .map((item) => ({
            dishId: item.dishId,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
          }))
          .sort((a, b) => a.dishId.localeCompare(b.dishId));

        if (JSON.stringify(currentItems) !== JSON.stringify(expectedItems)) {
          return { error: "CHECKOUT_PREVIEW_STALE" as const };
        }

        const restaurant = await tx.restaurant.findUnique({
          where: { id: snapshot.restaurant.id },
        });

        if (!restaurant || !restaurant.isOpen) {
          return { error: "RESTAURANT_CLOSED" as const };
        }

        const cartUpdate = await tx.cart.updateMany({
          where: {
            id: snapshot.cartId,
            userId,
            status: "active",
            version: snapshot.cartVersion,
          },
          data: { status: "checked_out" },
        });

        if (cartUpdate.count !== 1) {
          return { error: "CART_CHANGED" as const };
        }

        const order = await tx.order.create({
          data: {
            userId,
            restaurantId: snapshot.restaurant.id,
            status: "placed",
            subtotal: snapshot.subtotal,
            deliveryFee: snapshot.deliveryFee,
            platformFee: snapshot.platformFee,
            taxes: snapshot.taxes,
            total: snapshot.total,
            deliveryAddress: snapshot.deliveryAddress,
            estimatedDeliveryTime: snapshot.estimatedDeliveryMinutes,
            items: {
              create: snapshot.items.map((item) => ({
                dishId: item.dishId,
                dishNameSnapshot: item.dishName,
                quantity: item.quantity,
                unitPriceSnapshot: item.unitPrice,
              })),
            },
          },
          include: { items: true },
        });

        if (approvalId) {
          const approvalUpdate = await tx.agentApproval.updateMany({
            where: {
              id: approvalId,
              userId,
              status: "PROCESSING",
              orderId: null,
              expiresAt: { gt: new Date() },
              processingLeaseExpiresAt: { gt: new Date() },
            },
            data: {
              orderId: order.id,
              status: "CONSUMED",
              consumedAt: new Date(),
              processingLeaseExpiresAt: null,
            },
          });

          if (approvalUpdate.count !== 1) {
            throw new TransactionAbortError("APPROVAL_CLAIM_LOST", 409);
          }
        }

        return { error: null, replayed: false as const, order };
      },
      { isolationLevel: "Serializable" },
    );

    if (result.error) {
      return { ok: false, status: 409, error: result.error };
    }

    return {
      ok: true,
      status: result.replayed ? 200 : 201,
      replayed: result.replayed,
      order: result.order,
    };
  } catch (error) {
    if (error instanceof TransactionAbortError) {
      return { ok: false, status: error.status, error: error.code };
    }

    if (isSerializationError(error)) {
      if (approvalId && expectedTokenHash) {
        const reconciled = await prisma.agentApproval.findFirst({
          where: { id: approvalId, userId },
        });

        if (
          reconciled &&
          timingSafeHexEqual(
            reconciled.confirmationTokenHash,
            expectedTokenHash,
          ) &&
          reconciled.orderId
        ) {
          const existingOrder = await prisma.order.findFirst({
            where: { id: reconciled.orderId, userId },
            include: { items: true },
          });

          if (existingOrder) {
            return {
              ok: true,
              status: 200,
              replayed: true,
              order: existingOrder,
            };
          }
        }
      }

      return { ok: false, status: 409, error: "CHECKOUT_CONFLICT" };
    }

    throw error;
  }
}

