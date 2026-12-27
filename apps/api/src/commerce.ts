import jwt from "jsonwebtoken";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { prisma } from "../../../packages/database/src/client.js";
import { authenticateBearer } from "./auth.js";
import {
  buildCheckoutSnapshot,
  confirmCheckoutOrder,
  getActiveCart,
  getCheckoutConfig,
  isDishAllowed,
  verifyCheckoutPreview,
} from "./checkout-service.js";

const restaurantQuerySchema = z.object({
  city: z.string().optional(),
  cuisine: z.string().optional(),
  search: z.string().optional(),
  openOnly: z.enum(["true", "false"]).optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const addItemSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(99).default(1),
});

const updateItemSchema = z.object({
  quantity: z.number().int().min(1).max(99),
});

async function getUserId(request: FastifyRequest): Promise<string | null> {
  const header = request.headers.authorization ?? "";

  if (!header.startsWith("Bearer ")) {
    return null;
  }

  try {
    const user = await authenticateBearer(header.slice(7));
    return user.id;
  } catch {
    return null;
  }
}

function formatCart(cart: NonNullable<Awaited<ReturnType<typeof getActiveCart>>>) {
  const subtotal = cart.items.reduce(
    (sum, item) => sum + item.unitPrice * item.quantity,
    0,
  );

  return {
    id: cart.id,
    status: cart.status,
    version: cart.version,
    items: cart.items,
    itemCount: cart.items.reduce((sum, item) => sum + item.quantity, 0),
    subtotal,
    currency: "INR",
    moneyUnit: "paise",
  };
}
const checkoutPreviewSchema = z.object({
  deliveryAddress: z.string().trim().min(5).max(300).optional(),
});

const confirmationTokenInputSchema = z
  .object({
    confirmationToken: z.string().min(1).optional(),
    confirmationId: z.string().min(1).optional(),
  })
  .refine(
    (data) => Boolean(data.confirmationToken || data.confirmationId),
    { message: "confirmationToken or confirmationId is required." },
  )
  .refine(
    (data) =>
      !data.confirmationToken ||
      !data.confirmationId ||
      data.confirmationToken === data.confirmationId,
    { message: "confirmationToken and confirmationId must match when both are provided." },
  );

const checkoutConfirmSchema = confirmationTokenInputSchema.and(
  z.object({
    approvalId: z.string().min(1).optional(),
  }),
);
const checkoutVerifySchema = confirmationTokenInputSchema;
export function registerCommerceRoutes(app: FastifyInstance) {
  // List and filter restaurants
  app.get("/api/restaurants", async (request, reply) => {
    const parsed = restaurantQuerySchema.safeParse(request.query);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_QUERY",
        details: parsed.error.flatten(),
      });
    }

    const { city, cuisine, search, openOnly, page, limit } = parsed.data;

    const where = {
      ...(city && {
        city: { equals: city, mode: "insensitive" as const },
      }),
      ...(cuisine && {
        cuisine: { contains: cuisine, mode: "insensitive" as const },
      }),
      ...(search && {
        OR: [
          { name: { contains: search, mode: "insensitive" as const } },
          { cuisine: { contains: search, mode: "insensitive" as const } },
        ],
      }),
      ...(openOnly === "true" && { isOpen: true }),
    };

    const [restaurants, total] = await Promise.all([
      prisma.restaurant.findMany({
        where,
        orderBy: { rating: "desc" },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.restaurant.count({ where }),
    ]);

    return {
      success: true,
      data: restaurants,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  });

  // Get one restaurant
  app.get<{ Params: { id: string } }>(
    "/api/restaurants/:id",
    async (request, reply) => {
      const restaurant = await prisma.restaurant.findUnique({
        where: { id: request.params.id },
      });

      if (!restaurant) {
        return reply.code(404).send({
          error: "RESTAURANT_NOT_FOUND",
        });
      }

      return { success: true, data: restaurant };
    },
  );

  // Get restaurant menu
  app.get<{ Params: { id: string } }>(
    "/api/restaurants/:id/menu",
    async (request, reply) => {
      const restaurant = await prisma.restaurant.findUnique({
        where: { id: request.params.id },
      });

      if (!restaurant) {
        return reply.code(404).send({
          error: "RESTAURANT_NOT_FOUND",
        });
      }

      const dishes = await prisma.dish.findMany({
        where: { restaurantId: request.params.id },
        orderBy: { rating: "desc" },
      });

      return {
        success: true,
        restaurant: {
          id: restaurant.id,
          name: restaurant.name,
          city: restaurant.city,
          isOpen: restaurant.isOpen,
        },
        count: dishes.length,
        data: dishes,
      };
    },
  );

  // Retrieve the authenticated user's active cart
  app.get("/api/cart", async (request, reply) => {
    const userId = await getUserId(request);

    if (!userId) {
      return reply.code(401).send({ error: "UNAUTHORIZED" });
    }

    const cart = await getActiveCart(userId);

    return {
      success: true,
      data: cart ? formatCart(cart) : null,
    };
  });

  // Add a dish to the authenticated user's cart
  app.post("/api/cart/items", async (request, reply) => {
    const userId = await getUserId(request);

    if (!userId) {
      return reply.code(401).send({ error: "UNAUTHORIZED" });
    }

    const parsed = addItemSchema.safeParse(request.body);

    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_INPUT",
        details: parsed.error.flatten(),
      });
    }

    const { dishId, quantity } = parsed.data;

    const dish = await prisma.dish.findUnique({
      where: { id: dishId },
      include: { restaurant: true },
    });

    if (!dish) {
      return reply.code(404).send({ error: "DISH_NOT_FOUND" });
    }

    if (!dish.restaurant.isOpen) {
      return reply.code(409).send({
        error: "RESTAURANT_CLOSED",
        message: "This restaurant is not accepting orders.",
      });
    }

    const profile = await prisma.userProfile.findUnique({
      where: { userId },
    });

    if (!profile) {
      return reply.code(404).send({ error: "PROFILE_NOT_FOUND" });
    }

    const restriction = isDishAllowed(
      dish,
      profile.diet,
      profile.allergens ?? [],
    );

    if (restriction) {
      return reply.code(409).send({
        error: "DIETARY_RESTRICTION",
        reason: restriction,
      });
    }

    const result = await prisma.$transaction(async (tx) => {
      let cart = await tx.cart.findFirst({
        where: { userId, status: "active" },
        include: { items: true },
      });

      if (!cart) {
        cart = await tx.cart.create({
          data: { userId, status: "active" },
          include: { items: true },
        });
      }

      if (
        cart.items.length > 0 &&
        cart.items.some((item) => item.dishId !== dishId)
      ) {
        const existingDishIds = cart.items.map((item) => item.dishId);

        const existingDishes = await tx.dish.findMany({
          where: { id: { in: existingDishIds } },
          select: { restaurantId: true },
        });

        if (
          existingDishes.some(
            (existing) => existing.restaurantId !== dish.restaurantId,
          )
        ) {
          return { conflict: true as const };
        }
      }

      const existingItem = cart.items.find(
        (item) => item.dishId === dishId,
      );

      if (existingItem) {
        const newQuantity = existingItem.quantity + quantity;

        if (newQuantity > 99) {
          return { quantityLimit: true as const };
        }

        await tx.cartItem.update({
          where: { id: existingItem.id },
          data: { quantity: newQuantity },
        });
      } else {
        await tx.cartItem.create({
          data: {
            cartId: cart.id,
            dishId,
            quantity,
            unitPrice: dish.price,
          },
        });
      }

      await tx.cart.update({
        where: { id: cart.id },
        data: { version: { increment: 1 } },
      });

      return { conflict: false as const, cartId: cart.id };
    });

    if (result.conflict) {
      return reply.code(409).send({
        error: "MIXED_RESTAURANTS",
        message: "A cart can contain dishes from only one restaurant.",
      });
    }

    if ("quantityLimit" in result && result.quantityLimit) {
      return reply.code(400).send({
        error: "QUANTITY_LIMIT",
        message: "A maximum of 99 units per dish is allowed.",
      });
    }

    const cart = await getActiveCart(userId);

    return reply.code(200).send({
      success: true,
      data: cart ? formatCart(cart) : null,
    });
  });

  // Update a cart item's quantity
  app.patch<{ Params: { itemId: string } }>(
    "/api/cart/items/:itemId",
    async (request, reply) => {
      const userId = await getUserId(request);

      if (!userId) {
        return reply.code(401).send({ error: "UNAUTHORIZED" });
      }

      const parsed = updateItemSchema.safeParse(request.body);

      if (!parsed.success) {
        return reply.code(400).send({
          error: "INVALID_INPUT",
          details: parsed.error.flatten(),
        });
      }

      const cart = await getActiveCart(userId);

      if (!cart) {
        return reply.code(404).send({ error: "CART_NOT_FOUND" });
      }

      const item = cart.items.find(
        (entry) => entry.id === request.params.itemId,
      );

      if (!item) {
        return reply.code(404).send({ error: "CART_ITEM_NOT_FOUND" });
      }

      const profile = await prisma.userProfile.findUnique({
        where: { userId },
      });

      if (!profile) {
        return reply.code(404).send({ error: "PROFILE_NOT_FOUND" });
      }

      const restriction = isDishAllowed(
        item.dish,
        profile.diet,
        profile.allergens ?? [],
      );

      if (restriction) {
        return reply.code(409).send({
          error: "DIETARY_RESTRICTION",
          reason: restriction,
        });
      }

      await prisma.$transaction([
        prisma.cartItem.update({
          where: { id: item.id },
          data: { quantity: parsed.data.quantity },
        }),
        prisma.cart.update({
          where: { id: cart.id },
          data: { version: { increment: 1 } },
        }),
      ]);

      const updatedCart = await getActiveCart(userId);

      return {
        success: true,
        data: updatedCart ? formatCart(updatedCart) : null,
      };
    },
  );

  // Remove a dish from the cart
  app.delete<{ Params: { itemId: string } }>(
    "/api/cart/items/:itemId",
    async (request, reply) => {
      const userId = await getUserId(request);

      if (!userId) {
        return reply.code(401).send({ error: "UNAUTHORIZED" });
      }

      const cart = await getActiveCart(userId);

      if (!cart) {
        return reply.code(404).send({ error: "CART_NOT_FOUND" });
      }

      const item = cart.items.find(
        (entry) => entry.id === request.params.itemId,
      );

      if (!item) {
        return reply.code(404).send({ error: "CART_ITEM_NOT_FOUND" });
      }

      await prisma.$transaction([
        prisma.cartItem.delete({
          where: { id: item.id },
        }),
        prisma.cart.update({
          where: { id: cart.id },
          data: { version: { increment: 1 } },
        }),
      ]);

      const updatedCart = await getActiveCart(userId);

      return {
        success: true,
        data: updatedCart ? formatCart(updatedCart) : null,
      };
    },
  );
    // Preview checkout without creating an order
  app.post("/api/checkout/preview", async (request, reply) => {
    const userId = await getUserId(request);

    if (!userId) {
      return reply.code(401).send({ error: "UNAUTHORIZED" });
    }

    const parsed = checkoutPreviewSchema.safeParse(request.body ?? {});

    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_INPUT",
        details: parsed.error.flatten(),
      });
    }

    const cart = await getActiveCart(userId);

    if (!cart) {
      return reply.code(404).send({ error: "CART_NOT_FOUND" });
    }

    const snapshot = await buildCheckoutSnapshot(
      userId,
      cart,
      parsed.data.deliveryAddress,
    );

    if (snapshot.error) {
      const status = snapshot.error === "RESTAURANT_CLOSED" ? 409 : 400;

      return reply.code(status).send({
        error: snapshot.error,
        ...("rejectedItems" in snapshot
          ? { rejectedItems: snapshot.rejectedItems }
          : {}),
      });
    }

    const config = getCheckoutConfig();

    const confirmationToken = jwt.sign(
      {
        typ: "checkout-preview",
        sub: userId,
        cartId: snapshot.cartId,
        cartVersion: snapshot.cartVersion,
        digest: snapshot.digest,
        deliveryAddress: snapshot.deliveryAddress,
      },
      config.secret,
      {
        algorithm: "HS256",
        expiresIn: config.ttlSeconds,
      },
    );

    return {
      success: true,
      data: {
        restaurant: {
          id: snapshot.restaurant.id,
          name: snapshot.restaurant.name,
        },
        items: snapshot.items,
        subtotal: snapshot.subtotal,
        deliveryFee: snapshot.deliveryFee,
        platformFee: snapshot.platformFee,
        taxes: snapshot.taxes,
        total: snapshot.total,
        currency: "INR",
        moneyUnit: "paise",
        estimatedDeliveryMinutes: snapshot.estimatedDeliveryMinutes,
        etaMethod: "city_level_fallback",
        taxMethod: "simplified_subtotal_estimate",
        priceChanged: snapshot.items.some((item) => item.priceChanged),
        confirmationToken,
        expiresInSeconds: config.ttlSeconds,
      },
    };
  });

  // Internal authenticated verification used by the Agent approval workflow.
  // It returns only the server-derived snapshot and never returns the token.
  app.post("/api/checkout/verify-preview", async (request, reply) => {
    const userId = await getUserId(request);
    if (!userId) return reply.code(401).send({ error: "UNAUTHORIZED" });

    const parsed = checkoutVerifySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_INPUT",
        details: parsed.error.flatten(),
      });
    }

    const token =
      parsed.data.confirmationToken ?? parsed.data.confirmationId!;
    const verified = await verifyCheckoutPreview(userId, token);

    if (!verified.ok) {
      return reply.code(verified.status).send({
        error: verified.error,
        ...(verified.message ? { message: verified.message } : {}),
        ...(verified.rejectedItems
          ? { rejectedItems: verified.rejectedItems }
          : {}),
      });
    }

    return {
      success: true,
      data: {
        cartId: verified.snapshot.cartId,
        cartVersion: verified.snapshot.cartVersion,
        quotedTotal: verified.snapshot.total,
        digest: verified.snapshot.digest,
        restaurantId: verified.snapshot.restaurant.id,
        deliveryAddress: verified.snapshot.deliveryAddress,
        expiresAt: verified.payload.expiresAt.toISOString(),
      },
    };
  });

  // Confirm checkout and create the order
  app.post("/api/checkout/confirm", async (request, reply) => {
    const userId = await getUserId(request);

    if (!userId) {
      return reply.code(401).send({ error: "UNAUTHORIZED" });
    }

    const parsed = checkoutConfirmSchema.safeParse(request.body ?? {});

    if (!parsed.success) {
      return reply.code(400).send({
        error: "INVALID_INPUT",
        details: parsed.error.flatten(),
      });
    }

    const token =
      parsed.data.confirmationToken ?? parsed.data.confirmationId!;

    try {
      const result = await confirmCheckoutOrder(userId, token, {
        approvalId: parsed.data.approvalId,
      });

      if (!result.ok) {
        return reply.code(result.status).send({
          error: result.error,
          ...(result.message ? { message: result.message } : {}),
          ...(result.rejectedItems
            ? { rejectedItems: result.rejectedItems }
            : {}),
        });
      }

      return reply.code(result.status).send({
        success: true,
        message: result.replayed
          ? "Order already placed for this approval."
          : "Order placed successfully.",
        ...(result.replayed ? { replayed: true } : {}),
        data: result.order,
      });
    } catch (error) {
      request.log.error({ err: error }, "Checkout confirmation failed");

      return reply.code(500).send({
        error: "CHECKOUT_FAILED",
      });
    }
  });

  // Order status progression for MVP simulation
 const orderStatusFlow = [
  "placed",
  "accepted",
  "preparing",
  "out_for_delivery",
  "delivered",
] as const;
  // List the authenticated user's orders
  app.get("/api/orders", async (request, reply) => {
    const userId = await getUserId(request);

    if (!userId) {
      return reply.code(401).send({ error: "UNAUTHORIZED" });
    }

    const orders = await prisma.order.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        restaurant: {
          select: {
            id: true,
            name: true,
            city: true,
            cuisine: true,
          },
        },
        items: true,
      },
    });

    return {
      success: true,
      data: orders,
      count: orders.length,
    };
  });

  // Retrieve one order belonging to the authenticated user
  app.get<{ Params: { id: string } }>(
    "/api/orders/:id",
    async (request, reply) => {
      const userId = await getUserId(request);

      if (!userId) {
        return reply.code(401).send({ error: "UNAUTHORIZED" });
      }

      const order = await prisma.order.findFirst({
        where: {
          id: request.params.id,
          userId,
        },
        include: {
          restaurant: {
            select: {
              id: true,
              name: true,
              city: true,
              cuisine: true,
            },
          },
          items: true,
        },
      });

      if (!order) {
        return reply.code(404).send({
          error: "ORDER_NOT_FOUND",
        });
      }

      return {
        success: true,
        data: order,
      };
    },
  );

  // Advance an order by one delivery stage (MVP simulator)
  app.post<{ Params: { id: string } }>(
    "/api/orders/:id/simulate-status",
    async (request, reply) => {
      const userId = await getUserId(request);

      if (!userId) {
        return reply.code(401).send({ error: "UNAUTHORIZED" });
      }

      const order = await prisma.order.findFirst({
        where: {
          id: request.params.id,
          userId,
        },
      });

      if (!order) {
        return reply.code(404).send({
          error: "ORDER_NOT_FOUND",
        });
      }

      const currentIndex = orderStatusFlow.indexOf(
        order.status as (typeof orderStatusFlow)[number],
      );

      if (currentIndex === -1) {
        return reply.code(409).send({
          error: "INVALID_CURRENT_STATUS",
          currentStatus: order.status,
        });
      }

     if (currentIndex === orderStatusFlow.length - 1) {
  return reply.code(409).send({
    error: "ORDER_ALREADY_DELIVERED",
    currentStatus: order.status,
  });
}

      const nextStatus = orderStatusFlow[currentIndex + 1];

      // Compare-and-update prevents concurrent requests
      // from advancing the same order twice.
      const updated = await prisma.order.updateMany({
        where: {
          id: order.id,
          userId,
          status: order.status,
        },
        data: {
          status: nextStatus,
        },
      });

      if (updated.count !== 1) {
        return reply.code(409).send({
          error: "ORDER_STATUS_CHANGED",
        });
      }

      const updatedOrder = await prisma.order.findFirst({
        where: {
          id: order.id,
          userId,
        },
        include: {
          restaurant: {
            select: {
              id: true,
              name: true,
              city: true,
              cuisine: true,
            },
          },
          items: true,
        },
      });

      return {
        success: true,
        message: "Order status advanced successfully.",
        data: updatedOrder,
      };
    },
  );
    // Cancel an order before it goes out for delivery
  app.post<{ Params: { id: string } }>(
    "/api/orders/:id/cancel",
    async (request, reply) => {
      const userId = await getUserId(request);

      if (!userId) {
        return reply.code(401).send({ error: "UNAUTHORIZED" });
      }

      const order = await prisma.order.findFirst({
        where: {
          id: request.params.id,
          userId,
        },
      });

      if (!order) {
        return reply.code(404).send({
          error: "ORDER_NOT_FOUND",
        });
      }

      const cancellableStatuses = [
        "placed",
        "accepted",
        "preparing",
      ];

      if (!cancellableStatuses.includes(order.status)) {
        return reply.code(409).send({
          error: "ORDER_CANNOT_BE_CANCELLED",
          currentStatus: order.status,
        });
      }

      const updated = await prisma.order.updateMany({
        where: {
          id: order.id,
          userId,
          status: order.status,
        },
        data: {
          status: "cancelled",
        },
      });

      if (updated.count !== 1) {
        return reply.code(409).send({
          error: "ORDER_STATUS_CHANGED",
        });
      }

      const updatedOrder = await prisma.order.findFirst({
        where: {
          id: order.id,
          userId,
        },
        include: {
          restaurant: {
            select: {
              id: true,
              name: true,
              city: true,
              cuisine: true,
            },
          },
          items: true,
        },
      });

      return {
        success: true,
        message: "Order cancelled successfully.",
        data: updatedOrder,
      };
    },
  );

}
