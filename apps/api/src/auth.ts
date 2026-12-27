import "dotenv/config";
import crypto from "node:crypto";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { prisma } from "../../../packages/database/src/client.js";

export const profileSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.string().min(1)).default([]),
  city: z.string().min(1),
  budget: z.number().int().positive(),
});

export type EvalProfile = z.infer<typeof profileSchema>;

function getSecrets() {
  const jwtSecret = process.env.JWT_SECRET;
  const tokenHashSecret = process.env.TOKEN_HASH_SECRET;

  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters.");
  }

  if (!tokenHashSecret || tokenHashSecret.length < 32) {
    throw new Error("TOKEN_HASH_SECRET must be configured with at least 32 characters.");
  }

  return { jwtSecret, tokenHashSecret };
}

export function hashBearerToken(token: string): string {
  const { tokenHashSecret } = getSecrets();

  return crypto
    .createHmac("sha256", tokenHashSecret)
    .update(token)
    .digest("hex");
}

export async function issueEvalToken(profile: EvalProfile): Promise<string> {
  const { jwtSecret } = getSecrets();

  return prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        profile: {
          create: {
            city: profile.city,
            diet: profile.diet,
            allergens: profile.allergens,
            defaultBudget: profile.budget,
          },
        },
      },
    });

    const jti = crypto.randomUUID();

    const token = jwt.sign(
      {
        sub: user.id,
        jti,
        typ: "eval",
      },
      jwtSecret,
      {
        algorithm: "HS256",
        expiresIn: "1h",
      },
    );

    await tx.authToken.create({
      data: {
        userId: user.id,
        tokenHash: hashBearerToken(token),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });

    return token;
  });
}

export async function authenticateBearer(token: string): Promise<{ id: string }> {
  const { jwtSecret } = getSecrets();

  const payload = jwt.verify(token, jwtSecret, {
    algorithms: ["HS256"],
  }) as jwt.JwtPayload;

  if (
    typeof payload.sub !== "string" ||
    typeof payload.jti !== "string" ||
    payload.typ !== "eval"
  ) {
    throw new Error("INVALID_TOKEN");
  }

  const record = await prisma.authToken.findUnique({
    where: {
      tokenHash: hashBearerToken(token),
    },
    include: {
      user: true,
    },
  });

  if (
    !record ||
    record.userId !== payload.sub ||
    record.revokedAt !== null ||
    record.expiresAt.getTime() <= Date.now()
  ) {
    throw new Error("INVALID_TOKEN");
  }

  return { id: record.user.id };
}
