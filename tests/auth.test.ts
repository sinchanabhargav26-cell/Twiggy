import { afterAll, afterEach, describe, expect, it } from "vitest";
import { app } from "../apps/api/src/server.js";
import { prisma } from "../packages/database/src/client.js";
import { hashBearerToken } from "../apps/api/src/auth.js";

const createdUserIds = new Set<string>();

function getUserId(token: string): string {
  const payload = JSON.parse(
    Buffer.from(token.split(".")[1], "base64url").toString(),
  );

  return payload.sub;
}

async function register(profile: object) {
  const response = await app.inject({
    method: "POST",
    url: "/api/eval/token",
    payload: profile,
  });

  if (response.statusCode === 200) {
    createdUserIds.add(getUserId(response.json().token));
  }

  return response;
}

async function cleanupTestUsers() {
  const ids = [...createdUserIds];

  if (ids.length === 0) return;

  await prisma.$transaction(async (tx) => {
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

describe("PostgreSQL-backed evaluation authentication", () => {
  it.each(["veg", "jain", "eggetarian", "nonveg"])(
    "persists %s profiles",
    async (diet) => {
      const response = await register({
        diet,
        allergens: ["peanuts"],
        city: "Bengaluru",
        budget: 500,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().token).toBeTypeOf("string");

      const userId = getUserId(response.json().token);

      const user = await prisma.user.findUnique({
        where: { id: userId },
        include: { profile: true },
      });

      expect(user).not.toBeNull();
      expect(user?.profile?.diet).toBe(diet);
      expect(user?.profile?.city).toBe("Bengaluru");
      expect(user?.profile?.defaultBudget).toBe(500);
      expect(user?.profile?.allergens).toEqual(["peanuts"]);
    },
  );

  it("rejects invalid profile data", async () => {
    const response = await register({
      diet: "vegan",
      city: "Bengaluru",
      budget: 500,
    });

    expect(response.statusCode).toBe(400);
  });

  it("creates isolated users and authenticates their tokens", async () => {
    const a = await register({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });

    const b = await register({
      diet: "jain",
      allergens: [],
      city: "Pune",
      budget: 300,
    });

    const tokenA = a.json().token;
    const tokenB = b.json().token;

    expect(tokenA).not.toBe(tokenB);

    const meA = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${tokenA}` },
    });

    const meB = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${tokenB}` },
    });

    expect(meA.statusCode).toBe(200);
    expect(meB.statusCode).toBe(200);
    expect(meA.json().id).not.toBe(meB.json().id);
  });

  it("stores only the HMAC hash of the bearer token", async () => {
    const response = await register({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });

    const token = response.json().token;

    const record = await prisma.authToken.findUnique({
      where: { tokenHash: hashBearerToken(token) },
    });

    expect(record).not.toBeNull();
    expect(record?.tokenHash).not.toBe(token);
    expect(record?.revokedAt).toBeNull();
  });

  it("rejects expired database token records", async () => {
    const response = await register({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });

    const token = response.json().token;

    await prisma.authToken.update({
      where: { tokenHash: hashBearerToken(token) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });

    const result = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(result.statusCode).toBe(401);
  });

  it("rejects revoked tokens", async () => {
    const response = await register({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });

    const token = response.json().token;

    await prisma.authToken.update({
      where: { tokenHash: hashBearerToken(token) },
      data: { revokedAt: new Date() },
    });

    const result = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${token}` },
    });

    expect(result.statusCode).toBe(401);
  });

  it("rejects missing and invalid bearer tokens", async () => {
    const missing = await app.inject({
      method: "GET",
      url: "/api/auth/me",
    });

    const invalid = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: "Bearer invalid-token" },
    });

    expect(missing.statusCode).toBe(401);
    expect(invalid.statusCode).toBe(401);
  });

  afterEach(async () => {
    await cleanupTestUsers();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });
});
