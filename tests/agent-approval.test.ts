import crypto from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { readFileSync } from "node:fs";
import jwt from "jsonwebtoken";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
} from "vitest";
import { app as apiApp } from "../apps/api/src/server.js";
import { buildAgentApp, type McpClientLike } from "../apps/agent/src/server.js";
import {
  decryptApprovalToken,
  hashApprovalToken,
} from "../apps/agent/src/approval.js";
import { McpClient } from "../apps/agent/src/mcp-client.js";
import { prisma } from "../packages/database/src/client.js";

const createdUserIds = new Set<string>();
let originalEncKey: string | undefined;
let originalEncVer: string | undefined;
let apiBase = "";

function getUserId(token: string): string {
  const payload = JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString(),
  );
  return payload.sub;
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

async function createUser(diet = "veg", allergens: string[] = []) {
  const response = await apiApp.inject({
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
  const token = response.json().token as string;
  createdUserIds.add(getUserId(token));
  return token;
}

async function addDish(token: string, dishId = "D0003", quantity = 1) {
  const response = await apiApp.inject({
    method: "POST",
    url: "/api/cart/items",
    headers: auth(token),
    payload: { dishId, quantity },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data;
}

async function createPreview(token: string) {
  const response = await apiApp.inject({
    method: "POST",
    url: "/api/checkout/preview",
    headers: auth(token),
    payload: {
      deliveryAddress: "Test Address, Bengaluru, Karnataka",
    },
  });
  expect(response.statusCode).toBe(200);
  return response.json().data as {
    confirmationToken: string;
    total: number;
    expiresInSeconds: number;
  };
}

function createDirectMcpClient(
  onCall?: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<unknown> | undefined,
): McpClientLike {
  return {
    async connect() {},
    async listTools() {
      return { tools: [] };
    },
    async callTool(name, args) {
      if (onCall) {
        const overridden = await onCall(name, args);
        if (overridden !== undefined) return overridden;
      }

      const token = (args.__bearerToken as string | undefined) ?? "";
      const { __bearerToken: _ignored, ...payload } = args;
      const response = await fetch(`${apiBase}/api/checkout/confirm`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Commerce API returned ${response.status}: ${JSON.stringify(data)}`,
            },
          ],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      };
    },
    async close() {},
  };
}

function buildTestAgent(
  customCall?: (
    name: string,
    args: Record<string, unknown>,
    bearerToken: string,
  ) => Promise<unknown> | undefined,
) {
  return buildAgentApp({
    apiBase,
    mcpUrl: "http://127.0.0.1:0/mcp",
    createMcpClient(_url, bearerToken) {
      const inner = createDirectMcpClient((name, args) =>
        customCall ? customCall(name, args, bearerToken) : undefined,
      );
      return {
        connect: () => inner.connect(),
        listTools: () => inner.listTools(),
        callTool: (name, args) =>
          inner.callTool(name, { ...args, __bearerToken: bearerToken }),
        close: () => inner.close(),
      };
    },
  });
}

async function cleanupTestUsers() {
  const ids = [...createdUserIds];
  if (ids.length === 0) return;

  await prisma.$transaction(async (tx) => {
    await tx.agentApproval.deleteMany({
      where: { userId: { in: ids } },
    });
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

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() => {
        if (addr && typeof addr === "object") {
          resolve(addr.port);
        } else {
          reject(new Error("Failed to allocate port"));
        }
      });
    });
    server.on("error", reject);
  });
}

async function waitForPort(port: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = net.createConnection({ host: "127.0.0.1", port });
        socket.once("connect", () => {
          socket.destroy();
          resolve();
        });
        socket.once("error", (err) => {
          socket.destroy();
          reject(err);
        });
      });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error(`Timed out waiting for port ${port}`);
}

describe("Secure AgentApproval workflow", () => {
  beforeAll(async () => {
    originalEncKey = process.env.APPROVAL_ENCRYPTION_KEY;
    originalEncVer = process.env.APPROVAL_ENCRYPTION_KEY_VERSION;
    process.env.APPROVAL_ENCRYPTION_KEY = crypto
      .randomBytes(32)
      .toString("base64");
    process.env.APPROVAL_ENCRYPTION_KEY_VERSION = "1";

    await apiApp.listen({ host: "127.0.0.1", port: 0 });
    const addr = apiApp.server.address();
    if (!addr || typeof addr !== "object") {
      throw new Error("API server failed to bind");
    }
    apiBase = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await cleanupTestUsers();
  });

  afterAll(async () => {
    if (originalEncKey === undefined) {
      delete process.env.APPROVAL_ENCRYPTION_KEY;
    } else {
      process.env.APPROVAL_ENCRYPTION_KEY = originalEncKey;
    }
    if (originalEncVer === undefined) {
      delete process.env.APPROVAL_ENCRYPTION_KEY_VERSION;
    } else {
      process.env.APPROVAL_ENCRYPTION_KEY_VERSION = originalEncVer;
    }
    await apiApp.close();
    await prisma.$disconnect();
  });

  it("rejects forged, wrong-algorithm, wrong-typ, and exp-less confirmation tokens", async () => {
    const token = await createUser();
    const userId = getUserId(token);
    const cart = await addDish(token);
    const { app: agentApp } = buildTestAgent();
    const secret = process.env.JWT_SECRET!;

    const forged = jwt.sign(
      {
        typ: "checkout-preview",
        sub: userId,
        cartId: cart.id,
        cartVersion: cart.version,
        digest: "a".repeat(64),
        deliveryAddress: "Test Address, Bengaluru",
      },
      "wrong-secret-key-with-more-than-32-characters",
      { algorithm: "HS256", expiresIn: 600 },
    );

    const wrongAlg = jwt.sign(
      {
        typ: "checkout-preview",
        sub: userId,
        cartId: cart.id,
        cartVersion: cart.version,
        digest: "a".repeat(64),
        deliveryAddress: "Test Address, Bengaluru",
      },
      secret,
      { algorithm: "HS512", expiresIn: 600 },
    );

    const wrongTyp = jwt.sign(
      {
        typ: "eval",
        sub: userId,
        cartId: cart.id,
        cartVersion: cart.version,
        digest: "a".repeat(64),
        deliveryAddress: "Test Address, Bengaluru",
      },
      secret,
      { algorithm: "HS256", expiresIn: 600 },
    );

    const missingExp = jwt.sign(
      {
        typ: "checkout-preview",
        sub: userId,
        cartId: cart.id,
        cartVersion: cart.version,
        digest: "a".repeat(64),
        deliveryAddress: "Test Address, Bengaluru",
      },
      secret,
      { algorithm: "HS256", noTimestamp: true },
    );

    for (const badToken of [forged, wrongAlg, wrongTyp, missingExp, "not-a-jwt"]) {
      const response = await agentApp.inject({
        method: "POST",
        url: "/api/agent/approvals",
        headers: auth(token),
        payload: {
          conversationId: "conv-forged",
          confirmationToken: badToken,
        },
      });
      expect(response.statusCode).toBe(401);
      expect(response.json().success).toBe(false);
    }

    expect(await prisma.agentApproval.count({ where: { userId } })).toBe(0);
    await agentApp.close();
  });

  it("rejects expired confirmation tokens", async () => {
    const token = await createUser();
    const userId = getUserId(token);
    const cart = await addDish(token);
    const preview = await createPreview(token);
    const payload = jwt.decode(preview.confirmationToken) as jwt.JwtPayload;
    const expiredToken = jwt.sign(
      {
        typ: payload.typ,
        sub: payload.sub,
        cartId: payload.cartId,
        cartVersion: payload.cartVersion,
        digest: payload.digest,
        deliveryAddress: payload.deliveryAddress,
        exp: Math.floor(Date.now() / 1000) - 60,
      },
      process.env.JWT_SECRET!,
      { algorithm: "HS256" },
    );

    const { app: agentApp } = buildTestAgent();
    const response = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(token),
      payload: {
        conversationId: "conv-expired",
        confirmationToken: expiredToken,
      },
    });

    expect(response.statusCode).toBe(401);
    expect(await prisma.agentApproval.count({ where: { userId } })).toBe(0);
    expect(cart.id).toBeTruthy();
    await agentApp.close();
  });

  it("rejects a confirmation token belonging to another user", async () => {
    const ownerToken = await createUser();
    const otherToken = await createUser();
    await addDish(ownerToken);
    const preview = await createPreview(ownerToken);

    const { app: agentApp } = buildTestAgent();
    const response = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(otherToken),
      payload: {
        conversationId: "conv-stolen",
        confirmationToken: preview.confirmationToken,
      },
    });

    expect(response.statusCode).toBe(401);
    expect(
      await prisma.agentApproval.count({
        where: { userId: getUserId(otherToken) },
      }),
    ).toBe(0);
    await agentApp.close();
  });

  it("ignores frontend-supplied quotedTotal, cartId, cartVersion, and userId and never exposes raw token", async () => {
    const ownerToken = await createUser();
    const otherToken = await createUser();
    const ownerId = getUserId(ownerToken);
    const otherId = getUserId(otherToken);
    const cart = await addDish(ownerToken);
    const preview = await createPreview(ownerToken);
    const decoded = jwt.decode(preview.confirmationToken) as jwt.JwtPayload;

    const { app: agentApp } = buildTestAgent();
    const response = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(ownerToken),
      payload: {
        conversationId: "conv-tamper",
        confirmationToken: preview.confirmationToken,
        quotedTotal: 1,
        cartId: "00000000-0000-0000-0000-000000000000",
        cartVersion: 999,
        userId: otherId,
      },
    });

    expect(response.statusCode).toBe(201);
    const rawBody = response.body;
    expect(rawBody).not.toContain(preview.confirmationToken);
    expect(rawBody).not.toContain("confirmationToken");

    const body = response.json();
    expect(body.success).toBe(true);
    expect(body.data.quotedTotal).toBe(preview.total);
    expect(body.data.cartId).toBe(cart.id);
    expect(body.data.cartVersion).toBe(cart.version);
    expect(new Date(body.data.expiresAt).getTime()).toBe(
      (decoded.exp as number) * 1000,
    );

    const stored = await prisma.agentApproval.findUniqueOrThrow({
      where: { id: body.data.id },
    });
    expect(stored.userId).toBe(ownerId);
    expect(stored.quotedTotal).toBe(preview.total);
    expect(stored.cartId).toBe(cart.id);
    expect(stored.cartVersion).toBe(cart.version);
    expect(stored.confirmationTokenHash).toBe(
      hashApprovalToken(preview.confirmationToken),
    );
    expect(decryptApprovalToken(stored)).toBe(preview.confirmationToken);

    const getRes = await agentApp.inject({
      method: "GET",
      url: `/api/agent/approvals/${stored.id}`,
      headers: auth(ownerToken),
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.body).not.toContain(preview.confirmationToken);
    expect(getRes.body).not.toContain("confirmationToken");

    await agentApp.close();
  });

  it("rejects approval creation, approval, and processing when cart changes after preview", async () => {
    const token = await createUser();
    const cart = await addDish(token, "D0003", 1);
    const preview1 = await createPreview(token);
    const { app: agentApp } = buildTestAgent();

    // Case 1: create approval first (while valid), then modify cart before /approve
    const create1 = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(token),
      payload: {
        conversationId: "conv-cart-mod-1",
        confirmationToken: preview1.confirmationToken,
      },
    });
    expect(create1.statusCode).toBe(201);
    const approval1Id = create1.json().data.id as string;

    const itemId = cart.items[0].id as string;
    await apiApp.inject({
      method: "PATCH",
      url: `/api/cart/items/${itemId}`,
      headers: auth(token),
      payload: { quantity: 2 },
    });

    const staleApprove = await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approval1Id}/approve`,
      headers: auth(token),
    });
    expect(staleApprove.statusCode).toBe(409);
    expect(staleApprove.json().error.code).toBe("CHECKOUT_PREVIEW_STALE");

    // Case 2: create approval on stale preview directly
    const staleCreate = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(token),
      payload: {
        conversationId: "conv-cart-mod-2",
        confirmationToken: preview1.confirmationToken,
      },
    });
    expect(staleCreate.statusCode).toBe(409);
    expect(staleCreate.json().error.code).toBe("CHECKOUT_PREVIEW_STALE");

    // Case 3: approve validly, then modify cart before /process
    const preview2 = await createPreview(token);
    const create2 = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(token),
      payload: {
        conversationId: "conv-cart-mod-3",
        confirmationToken: preview2.confirmationToken,
      },
    });
    expect(create2.statusCode).toBe(201);
    const approval2Id = create2.json().data.id as string;

    const approve2 = await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approval2Id}/approve`,
      headers: auth(token),
    });
    expect(approve2.statusCode).toBe(200);

    await apiApp.inject({
      method: "PATCH",
      url: `/api/cart/items/${itemId}`,
      headers: auth(token),
      payload: { quantity: 3 },
    });

    const staleProcess = await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approval2Id}/process`,
      headers: auth(token),
    });
    expect(staleProcess.statusCode).toBe(409);
    expect(staleProcess.json().error.code).toBe("CHECKOUT_PREVIEW_STALE");

    const updated2 = await prisma.agentApproval.findUniqueOrThrow({
      where: { id: approval2Id },
    });
    expect(updated2.status).toBe("FAILED");
    expect(updated2.orderId).toBeNull();
    expect(
      await prisma.order.count({ where: { userId: getUserId(token) } }),
    ).toBe(0);

    await agentApp.close();
  });

  it("blocks another user from viewing, approving, cancelling, processing, or reconciling an approval", async () => {
    const ownerToken = await createUser();
    const otherToken = await createUser();
    await addDish(ownerToken);
    const preview = await createPreview(ownerToken);
    const { app: agentApp } = buildTestAgent();

    const created = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(ownerToken),
      payload: {
        conversationId: "conv-owner-only",
        confirmationToken: preview.confirmationToken,
      },
    });
    expect(created.statusCode).toBe(201);
    const approvalId = created.json().data.id as string;

    for (const [method, path] of [
      ["GET", `/api/agent/approvals/${approvalId}`],
      ["POST", `/api/agent/approvals/${approvalId}/approve`],
      ["POST", `/api/agent/approvals/${approvalId}/cancel`],
      ["POST", `/api/agent/approvals/${approvalId}/process`],
      ["POST", `/api/agent/approvals/${approvalId}/reconcile`],
    ] as const) {
      const res = await agentApp.inject({
        method,
        url: path,
        headers: auth(otherToken),
      });
      expect(res.statusCode).toBe(404);
    }

    const stored = await prisma.agentApproval.findUniqueOrThrow({
      where: { id: approvalId },
    });
    expect(stored.status).toBe("PENDING");
    await agentApp.close();
  });

  it("prevents double approval and duplicate active approval creation for the same preview token", async () => {
    const token = await createUser();
    await addDish(token);
    const preview = await createPreview(token);
    const { app: agentApp } = buildTestAgent();

    const created = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(token),
      payload: {
        conversationId: "conv-double-approve",
        confirmationToken: preview.confirmationToken,
      },
    });
    expect(created.statusCode).toBe(201);
    const approvalId = created.json().data.id as string;

    const duplicateCreate = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(token),
      payload: {
        conversationId: "conv-double-approve",
        confirmationToken: preview.confirmationToken,
      },
    });
    expect(duplicateCreate.statusCode).toBe(409);
    expect(duplicateCreate.json().error.code).toBe("APPROVAL_ALREADY_EXISTS");

    const [a1, a2] = await Promise.all([
      agentApp.inject({
        method: "POST",
        url: `/api/agent/approvals/${approvalId}/approve`,
        headers: auth(token),
      }),
      agentApp.inject({
        method: "POST",
        url: `/api/agent/approvals/${approvalId}/approve`,
        headers: auth(token),
      }),
    ]);

    const codes = [a1.statusCode, a2.statusCode].sort();
    expect(codes).toEqual([200, 409]);

    const third = await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approvalId}/approve`,
      headers: auth(token),
    });
    expect(third.statusCode).toBe(409);

    await agentApp.close();
  });

  it("prevents double processing and creates only one order with orderId persisted", async () => {
    const token = await createUser();
    const userId = getUserId(token);
    await addDish(token);
    const preview = await createPreview(token);
    let placeOrderCalls = 0;

    const { app: agentApp } = buildTestAgent(async (name) => {
      if (name === "place_order") {
        placeOrderCalls += 1;
      }
      return undefined;
    });

    const created = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(token),
      payload: {
        conversationId: "conv-double-process",
        confirmationToken: preview.confirmationToken,
      },
    });
    const approvalId = created.json().data.id as string;

    const approved = await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approvalId}/approve`,
      headers: auth(token),
    });
    expect(approved.statusCode).toBe(200);

    const [p1, p2] = await Promise.all([
      agentApp.inject({
        method: "POST",
        url: `/api/agent/approvals/${approvalId}/process`,
        headers: auth(token),
      }),
      agentApp.inject({
        method: "POST",
        url: `/api/agent/approvals/${approvalId}/process`,
        headers: auth(token),
      }),
    ]);

    expect([p1.statusCode, p2.statusCode].sort()).toEqual([200, 409]);
    expect(placeOrderCalls).toBe(1);

    const replayProcess = await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approvalId}/process`,
      headers: auth(token),
    });
    expect(replayProcess.statusCode).toBe(409);
    expect(replayProcess.json().error.code).toBe("APPROVAL_ALREADY_CONSUMED");
    expect(placeOrderCalls).toBe(1);

    const orders = await prisma.order.findMany({ where: { userId } });
    expect(orders).toHaveLength(1);

    const approval = await prisma.agentApproval.findUniqueOrThrow({
      where: { id: approvalId },
    });
    expect(approval.status).toBe("CONSUMED");
    expect(approval.orderId).toBe(orders[0].id);
    expect(approval.consumedAt).not.toBeNull();
    expect(approval.processingLeaseExpiresAt).toBeNull();

    await agentApp.close();
  });

  it("handles ambiguous processing failure without retrying or touching unrelated approvals", async () => {
    const tokenA = await createUser();
    const tokenB = await createUser();
    await addDish(tokenA);
    await addDish(tokenB);
    const previewA = await createPreview(tokenA);
    const previewB = await createPreview(tokenB);

    let placeOrderCalls = 0;
    const { app: agentApp } = buildTestAgent(async (name) => {
      if (name === "place_order") {
        placeOrderCalls += 1;
        throw new Error("SIMULATED_NETWORK_TIMEOUT");
      }
      return undefined;
    });

    const createA = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(tokenA),
      payload: {
        conversationId: "conv-fail-a",
        confirmationToken: previewA.confirmationToken,
      },
    });
    const approvalAId = createA.json().data.id as string;
    await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approvalAId}/approve`,
      headers: auth(tokenA),
    });

    const createB = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(tokenB),
      payload: {
        conversationId: "conv-unrelated-b",
        confirmationToken: previewB.confirmationToken,
      },
    });
    const approvalBId = createB.json().data.id as string;
    await prisma.agentApproval.update({
      where: { id: approvalBId },
      data: {
        status: "PROCESSING",
        processingAt: new Date(),
        processingLeaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });

    const failed = await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approvalAId}/process`,
      headers: auth(tokenA),
    });
    expect(failed.statusCode).toBe(502);
    expect(failed.json().error.code).toBe("RECONCILIATION_REQUIRED");
    expect(placeOrderCalls).toBe(1);

    const storedA = await prisma.agentApproval.findUniqueOrThrow({
      where: { id: approvalAId },
    });
    expect(storedA.status).toBe("RECONCILIATION_REQUIRED");
    expect(storedA.reconciliationRequiredAt).not.toBeNull();

    // Unrelated PROCESSING approval must not be modified.
    const storedB = await prisma.agentApproval.findUniqueOrThrow({
      where: { id: approvalBId },
    });
    expect(storedB.status).toBe("PROCESSING");
    expect(storedB.reconciliationRequiredAt).toBeNull();

    // Reconciling approval A when no orderId exists leaves it RECONCILIATION_REQUIRED without placing an order.
    const reconcile = await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approvalAId}/reconcile`,
      headers: auth(tokenA),
    });
    expect(reconcile.statusCode).toBe(409);
    expect(reconcile.json().error.code).toBe("RECONCILIATION_REQUIRED");
    expect(reconcile.json().error.cartStillActive).toBe(true);
    expect(placeOrderCalls).toBe(1);

    await agentApp.close();
  });

  it("reconciles safely to CONSUMED when order succeeded before Agent recorded CONSUMED", async () => {
    const token = await createUser();
    const userId = getUserId(token);
    await addDish(token);
    const preview = await createPreview(token);

    let placeOrderCalls = 0;
    const { app: agentApp } = buildTestAgent(async (name, args, bearerToken) => {
      if (name !== "place_order") return undefined;
      placeOrderCalls += 1;
      const { __bearerToken: _ignored, ...payload } = args;
      const response = await fetch(`${apiBase}/api/checkout/confirm`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      const data = (await response.json()) as { data: { id: string } };
      // Simulate Agent crashing/timing out before receiving response and recording CONSUMED.
      await prisma.agentApproval.update({
        where: { id: String(payload.approvalId) },
        data: {
          status: "PROCESSING",
          consumedAt: null,
          processingLeaseExpiresAt: new Date(Date.now() + 30_000),
          orderId: data.data.id,
        },
      });
      throw new Error("SIMULATED_CRASH_AFTER_ORDER_COMMIT");
    });

    const created = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(token),
      payload: {
        conversationId: "conv-reconcile-consumed",
        confirmationToken: preview.confirmationToken,
      },
    });
    const approvalId = created.json().data.id as string;

    await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approvalId}/approve`,
      headers: auth(token),
    });

    const processed = await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approvalId}/process`,
      headers: auth(token),
    });
    expect(processed.statusCode).toBe(502);
    expect(placeOrderCalls).toBe(1);

    const reconcile = await agentApp.inject({
      method: "POST",
      url: `/api/agent/approvals/${approvalId}/reconcile`,
      headers: auth(token),
    });
    expect(reconcile.statusCode).toBe(200);
    expect(reconcile.json().data.outcome).toBe("CONSUMED");
    expect(reconcile.json().data.approval.status).toBe("CONSUMED");
    expect(reconcile.json().data.approval.orderId).toBe(
      reconcile.json().data.order.id,
    );
    expect(placeOrderCalls).toBe(1);
    expect(await prisma.order.count({ where: { userId } })).toBe(1);

    await agentApp.close();
  });

  it("prevents duplicate orders in Commerce via approvalId idempotency and supports confirmationId alias", async () => {
    const token = await createUser();
    const userId = getUserId(token);
    const cart = await addDish(token);
    const preview = await createPreview(token);

    // Verify confirmationId alias on verify-preview
    const verifyAlias = await apiApp.inject({
      method: "POST",
      url: "/api/checkout/verify-preview",
      headers: auth(token),
      payload: { confirmationId: preview.confirmationToken },
    });
    expect(verifyAlias.statusCode).toBe(200);
    expect(verifyAlias.json().data.quotedTotal).toBe(preview.total);

    // Mismatched confirmationToken + confirmationId rejected
    const mismatch = await apiApp.inject({
      method: "POST",
      url: "/api/checkout/confirm",
      headers: auth(token),
      payload: {
        confirmationToken: preview.confirmationToken,
        confirmationId: "different-token",
      },
    });
    expect(mismatch.statusCode).toBe(400);

    const { app: agentApp } = buildTestAgent();
    const created = await agentApp.inject({
      method: "POST",
      url: "/api/agent/approvals",
      headers: auth(token),
      payload: {
        conversationId: "conv-idempotency",
        confirmationId: preview.confirmationToken,
      },
    });
    expect(created.statusCode).toBe(201);
    const approvalId = created.json().data.id as string;

    await prisma.agentApproval.update({
      where: { id: approvalId },
      data: {
        status: "PROCESSING",
        approvedAt: new Date(),
        processingAt: new Date(),
        processingLeaseExpiresAt: new Date(Date.now() + 30_000),
      },
    });

    const first = await apiApp.inject({
      method: "POST",
      url: "/api/checkout/confirm",
      headers: auth(token),
      payload: {
        confirmationId: preview.confirmationToken,
        approvalId,
      },
    });
    expect(first.statusCode).toBe(201);
    const orderId = first.json().data.id as string;

    const second = await apiApp.inject({
      method: "POST",
      url: "/api/checkout/confirm",
      headers: auth(token),
      payload: {
        confirmationToken: preview.confirmationToken,
        approvalId,
      },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json().replayed).toBe(true);
    expect(second.json().data.id).toBe(orderId);

    expect(await prisma.order.count({ where: { userId } })).toBe(1);
    const stored = await prisma.agentApproval.findUniqueOrThrow({
      where: { id: approvalId },
    });
    expect(stored.orderId).toBe(orderId);
    expect(stored.status).toBe("CONSUMED");
    expect(cart.id).toBeTruthy();

    await agentApp.close();
  });

  it("keeps place_order out of the internal Gemini agent chat allowlist", () => {
    const source = readFileSync("apps/agent/src/server.ts", "utf8");
    const match = /ALLOWED_AGENT_CHAT_TOOLS\s*=\s*new Set\(\[([\s\S]*?)\]\)/.exec(
      source,
    );
    expect(match).not.toBeNull();
    expect(match![1]).not.toContain("place_order");
  });

  it("preserves all 8 MCP tools and allows external place_order with confirmationToken and confirmationId", async () => {
    const mcpPort = await getFreePort();
    const mcpProcess: ChildProcess = spawn(
      process.execPath,
      ["node_modules/tsx/dist/cli.mjs", "apps/mcp/src/server.ts"],
      {
        env: {
          ...process.env,
          API_BASE_URL: apiBase,
          MCP_PORT: String(mcpPort),
        },
        stdio: "ignore",
      },
    );

    try {
      await waitForPort(mcpPort);

      const token1 = await createUser();
      await addDish(token1);
      const preview1 = await createPreview(token1);

      const client1 = new McpClient(
        `http://127.0.0.1:${mcpPort}/mcp`,
        token1,
      );
      try {
        await client1.connect();
        const listed = (await client1.listTools()) as {
          tools: Array<{ name: string }>;
        };
        const names = listed.tools.map((t) => t.name).sort();
        expect(names).toEqual(
          [
            "add_to_cart",
            "cancel_order",
            "get_menu",
            "place_order",
            "preview_order",
            "search_restaurants",
            "track_order",
            "view_cart",
          ].sort(),
        );

        const placed1 = (await client1.callTool("place_order", {
          confirmationToken: preview1.confirmationToken,
        })) as { isError?: boolean; content: Array<{ text: string }> };
        expect(placed1.isError).toBeFalsy();
        const body1 = JSON.parse(placed1.content[0].text);
        expect(body1.success).toBe(true);
        expect(body1.data.status).toBe("placed");
      } finally {
        await client1.close().catch(() => undefined);
      }

      const token2 = await createUser();
      await addDish(token2);
      const preview2 = await createPreview(token2);

      const client2 = new McpClient(
        `http://127.0.0.1:${mcpPort}/mcp`,
        token2,
      );
      try {
        await client2.connect();
        const placed2 = (await client2.callTool("place_order", {
          confirmationId: preview2.confirmationToken,
        })) as { isError?: boolean; content: Array<{ text: string }> };
        expect(placed2.isError).toBeFalsy();
        const body2 = JSON.parse(placed2.content[0].text);
        expect(body2.success).toBe(true);
        expect(body2.data.status).toBe("placed");
      } finally {
        await client2.close().catch(() => undefined);
      }
    } finally {
      mcpProcess.kill();
    }
  }, 20_000);
});

