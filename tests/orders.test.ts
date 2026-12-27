
import {
  afterAll,
  afterEach,
  describe,
  expect,
  it,
} from "vitest";
import { app } from "../apps/api/src/server.js";
import { prisma } from "../packages/database/src/client.js";

const createdUserIds = new Set<string>();

function getUserId(token: string): string {
  const payload = JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString(),
  );
  return payload.sub;
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function createUser() {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/token",
    payload: {
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    },
  });

  expect(response.statusCode).toBe(200);

  const token = response.json().token;
  createdUserIds.add(getUserId(token));

  return token;
}

async function createOrder(token: string): Promise<string> {
  const added = await app.inject({
    method: "POST",
    url: "/api/cart/items",
    headers: auth(token),
    payload: { dishId: "D0003", quantity: 1 },
  });

  expect(added.statusCode).toBe(200);

  const preview = await app.inject({
    method: "POST",
    url: "/api/checkout/preview",
    headers: auth(token),
    payload: {
      deliveryAddress: "Test Address, Bengaluru, Karnataka",
    },
  });

  expect(preview.statusCode).toBe(200);

  const confirmed = await app.inject({
    method: "POST",
    url: "/api/checkout/confirm",
    headers: auth(token),
    payload: {
      confirmationToken: preview.json().data.confirmationToken,
    },
  });

  expect(confirmed.statusCode).toBe(201);

  return confirmed.json().data.id;
}

async function cleanupTestUsers() {
  const ids = [...createdUserIds];
  if (ids.length === 0) return;

  await prisma.$transaction(async (tx) => {
    await tx.orderItem.deleteMany({
      where: { order: { userId: { in: ids } } },
    });

    await tx.order.deleteMany({
      where: { userId: { in: ids } },
    });

    await tx.cartItem.deleteMany({
      where: { cart: { userId: { in: ids } } },
    });

    await tx.cart.deleteMany({
      where: { userId: { in: ids } },
    });

    await tx.authToken.deleteMany({
      where: { userId: { in: ids } },
    });

    await tx.userProfile.deleteMany({
      where: { userId: { in: ids } },
    });

    await tx.user.deleteMany({
      where: { id: { in: ids } },
    });
  });

  createdUserIds.clear();
}

describe("PostgreSQL-backed order management", () => {
  it("lists and retrieves the authenticated user's orders", async () => {
    const token = await createUser();
    const orderId = await createOrder(token);

    const list = await app.inject({
      method: "GET",
      url: "/api/orders",
      headers: auth(token),
    });

    expect(list.statusCode).toBe(200);
    expect(list.json().count).toBe(1);
    expect(list.json().data[0].id).toBe(orderId);

    const detail = await app.inject({
      method: "GET",
      url: `/api/orders/${orderId}`,
      headers: auth(token),
    });

    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.id).toBe(orderId);
    expect(detail.json().data.items).toHaveLength(1);
  });

  it("prevents another user from viewing or advancing an order", async () => {
    const ownerToken = await createUser();
    const otherToken = await createUser();
    const orderId = await createOrder(ownerToken);

    const detail = await app.inject({
      method: "GET",
      url: `/api/orders/${orderId}`,
      headers: auth(otherToken),
    });

    expect(detail.statusCode).toBe(404);

    const advance = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/simulate-status`,
      headers: auth(otherToken),
    });

    expect(advance.statusCode).toBe(404);

    const savedOrder = await prisma.order.findUnique({
      where: { id: orderId },
    });

    expect(savedOrder?.status).toBe("placed");
  });

  it("advances through every valid delivery stage", async () => {
    const token = await createUser();
    const orderId = await createOrder(token);

    const expectedStatuses = [
  "accepted",
  "preparing",
  "out_for_delivery",
  "delivered",
];

    for (const expectedStatus of expectedStatuses) {
      const response = await app.inject({
        method: "POST",
        url: `/api/orders/${orderId}/simulate-status`,
        headers: auth(token),
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().data.status).toBe(expectedStatus);
    }
  });

  it("rejects advancing an already delivered order", async () => {
    const token = await createUser();
    const orderId = await createOrder(token);

    await prisma.order.update({
      where: { id: orderId },
      data: { status: "delivered" },
    });

    const response = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/simulate-status`,
      headers: auth(token),
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe("ORDER_ALREADY_DELIVERED");
  });

  it("rejects an order with an unsupported current status", async () => {
    const token = await createUser();
    const orderId = await createOrder(token);

    await prisma.order.update({
      where: { id: orderId },
      data: { status: "cancelled" },
    });

    const response = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/simulate-status`,
      headers: auth(token),
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe("INVALID_CURRENT_STATUS");
  });
    it("allows the owner to cancel an order before dispatch", async () => {
    const token = await createUser();
    const orderId = await createOrder(token);

    const response = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/cancel`,
      headers: auth(token),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.status).toBe("cancelled");

    const savedOrder = await prisma.order.findUnique({
      where: { id: orderId },
    });

    expect(savedOrder?.status).toBe("cancelled");
  });

  it("prevents another user from cancelling an order", async () => {
    const ownerToken = await createUser();
    const otherToken = await createUser();
    const orderId = await createOrder(ownerToken);

    const response = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/cancel`,
      headers: auth(otherToken),
    });

    expect(response.statusCode).toBe(404);

    const savedOrder = await prisma.order.findUnique({
      where: { id: orderId },
    });

    expect(savedOrder?.status).toBe("placed");
  });

  it("rejects cancellation after an order is out for delivery", async () => {
    const token = await createUser();
    const orderId = await createOrder(token);

    await prisma.order.update({
      where: { id: orderId },
      data: { status: "out_for_delivery" },
    });

    const response = await app.inject({
      method: "POST",
      url: `/api/orders/${orderId}/cancel`,
      headers: auth(token),
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe("ORDER_CANNOT_BE_CANCELLED");
  });

  it("rejects unauthenticated cancellation requests", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/orders/some-order-id/cancel",
    });

    expect(response.statusCode).toBe(401);
  });

  it("rejects unauthenticated order requests", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/orders",
    });

    expect(response.statusCode).toBe(401);
  });

  afterEach(async () => {
    await cleanupTestUsers();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });
});
