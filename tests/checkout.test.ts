
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { app } from "../apps/api/src/server.js";
import { prisma } from "../packages/database/src/client.js";

const createdUserIds = new Set<string>();

function getUserId(token: string): string {
  const payload = JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString(),
  );
  return payload.sub;
}

async function createUser(
  diet = "veg",
  allergens: string[] = [],
) {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/token",
    payload: {
      diet,
      allergens,
      city: "Bengaluru",
      budget: 500,
    },
  });

  expect(response.statusCode).toBe(200);

  const token = response.json().token;
  createdUserIds.add(getUserId(token));

  return token;
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function addDish(token: string, dishId: string) {
  return app.inject({
    method: "POST",
    url: "/api/cart/items",
    headers: auth(token),
    payload: { dishId, quantity: 1 },
  });
}

async function preview(token: string) {
  return app.inject({
    method: "POST",
    url: "/api/checkout/preview",
    headers: auth(token),
    payload: {
      deliveryAddress: "Test Address, Bengaluru, Karnataka",
    },
  });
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

describe("PostgreSQL-backed checkout", () => {
  it("rejects checkout when no active cart exists", async () => {
    const token = await createUser();

    const response = await preview(token);

    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe("CART_NOT_FOUND");
  });

  it("rejects checkout without a delivery address", async () => {
    const token = await createUser();

    await addDish(token, "D0003");

    const response = await app.inject({
      method: "POST",
      url: "/api/checkout/preview",
      headers: auth(token),
      payload: {},
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("ADDRESS_REQUIRED");
  });

  it("rejects non-vegetarian dishes for vegetarian users", async () => {
    const token = await createUser("veg");

    const added = await addDish(token, "D0014");
    expect(added.statusCode).toBe(409);
    expect(added.json()).toMatchObject({
      error: "DIETARY_RESTRICTION",
      reason: "DIET_RESTRICTION",
    });

    const cart = await app.inject({
      method: "GET",
      url: "/api/cart",
      headers: auth(token),
    });
    expect(cart.json().data).toBeNull();
  });

  it("rejects dishes containing a declared allergen", async () => {
    const token = await createUser("veg", ["peanut"]);

    const added = await addDish(token, "D0015");
    expect(added.statusCode).toBe(409);
    expect(added.json()).toMatchObject({
      error: "DIETARY_RESTRICTION",
      reason: "ALLERGEN_CONFLICT",
    });

    const cart = await app.inject({
      method: "GET",
      url: "/api/cart",
      headers: auth(token),
    });
    expect(cart.json().data).toBeNull();
  });

  it("rejects unknown allergen metadata for users with declared allergens", async () => {
    const token = await createUser("veg", ["peanut"]);

    const added = await addDish(token, "D0011");
    expect(added.statusCode).toBe(409);
    expect(added.json()).toMatchObject({
      error: "DIETARY_RESTRICTION",
      reason: "ALLERGEN_INFORMATION_UNKNOWN",
    });

    const cart = await app.inject({
      method: "GET",
      url: "/api/cart",
      headers: auth(token),
    });
    expect(cart.json().data).toBeNull();
  });

  it("rejects quantity updates for a restricted cart item without changing it", async () => {
    const token = await createUser("nonveg");
    const added = await addDish(token, "D0014");
    expect(added.statusCode).toBe(200);

    const itemId = added.json().data.items[0].id;
    const userId = getUserId(token);
    await prisma.userProfile.update({
      where: { userId },
      data: { diet: "veg" },
    });
    const rejected = await app.inject({
      method: "PATCH",
      url: `/api/cart/items/${itemId}`,
      headers: auth(token),
      payload: { quantity: 2 },
    });

    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toMatchObject({
      error: "DIETARY_RESTRICTION",
      reason: "DIET_RESTRICTION",
    });

    const cart = await app.inject({
      method: "GET",
      url: "/api/cart",
      headers: auth(token),
    });
    expect(cart.json().data.items[0].quantity).toBe(1);
    expect(cart.json().data.version).toBe(2);
  });

  it("creates an order and rejects duplicate confirmation", async () => {
    const token = await createUser();

    const added = await addDish(token, "D0003");
    expect(added.statusCode).toBe(200);

    const previewResponse = await preview(token);

    expect(previewResponse.statusCode).toBe(200);

    const previewData = previewResponse.json().data;

    expect(previewData.confirmationToken).toBeTypeOf("string");
    expect(previewData.total).toBe(42015);

    const confirmPayload = {
      confirmationToken: previewData.confirmationToken,
    };

    const confirmed = await app.inject({
      method: "POST",
      url: "/api/checkout/confirm",
      headers: auth(token),
      payload: confirmPayload,
    });

    expect(confirmed.statusCode).toBe(201);
    expect(confirmed.json().success).toBe(true);
    expect(confirmed.json().data.status).toBe("placed");

    const orderId = confirmed.json().data.id;

    const savedOrder = await prisma.order.findUnique({
      where: { id: orderId },
      include: { items: true },
    });

    expect(savedOrder).not.toBeNull();
    expect(savedOrder?.items).toHaveLength(1);
    expect(savedOrder?.items[0].dishNameSnapshot).toBe("Rava Upma");

    const duplicate = await app.inject({
      method: "POST",
      url: "/api/checkout/confirm",
      headers: auth(token),
      payload: confirmPayload,
    });

    expect(duplicate.statusCode).toBe(409);

    const orderCount = await prisma.order.count({
      where: { userId: getUserId(token) },
    });

    expect(orderCount).toBe(1);

    // The order ID is not the cart ID; verify the user's active cart instead.
    const activeCart = await prisma.cart.findFirst({
      where: {
        userId: getUserId(token),
        status: "active",
      },
    });

    expect(activeCart).toBeNull();
  });

  it("rejects confirmation after the cart changes", async () => {
    const token = await createUser();

    const added = await addDish(token, "D0003");
    expect(added.statusCode).toBe(200);

    const previewResponse = await preview(token);
    expect(previewResponse.statusCode).toBe(200);

    const cartItemId = added.json().data.items[0].id;

    const update = await app.inject({
      method: "PATCH",
      url: `/api/cart/items/${cartItemId}`,
      headers: auth(token),
      payload: { quantity: 2 },
    });

    expect(update.statusCode).toBe(200);

    const staleConfirmation = await app.inject({
      method: "POST",
      url: "/api/checkout/confirm",
      headers: auth(token),
      payload: {
        confirmationToken:
          previewResponse.json().data.confirmationToken,
      },
    });

    expect(staleConfirmation.statusCode).toBe(409);
    expect(staleConfirmation.json().error).toBe(
      "CHECKOUT_PREVIEW_STALE",
    );
  });

  it("rejects an invalid confirmation token", async () => {
    const token = await createUser();

    const response = await app.inject({
      method: "POST",
      url: "/api/checkout/confirm",
      headers: auth(token),
      payload: {
        confirmationToken: "invalid-token",
      },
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
