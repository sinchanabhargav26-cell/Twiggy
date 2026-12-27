import "dotenv/config";
import Fastify from "fastify";
import { registerCommerceRoutes } from "./commerce.js";
import {
  profileSchema,
  issueEvalToken,
  authenticateBearer,
} from "./auth.js";

export const app = Fastify({ logger: false });
registerCommerceRoutes(app);
app.get("/health", async () => ({
  status: "ok",
}));

app.post("/api/eval/token", async (request, reply) => {
  const parsed = profileSchema.safeParse(request.body);

  if (!parsed.success) {
    return reply.code(400).send({
      success: false,
      error: {
        code: "INVALID_INPUT",
        message: "Invalid evaluation profile",
        details: parsed.error.flatten(),
      },
    });
  }

  const token = await issueEvalToken(parsed.data);

  return { token };
});

app.get("/api/auth/me", async (request, reply) => {
  try {
    const header = request.headers.authorization ?? "";

    if (!header.startsWith("Bearer ")) {
      throw new Error("INVALID_TOKEN");
    }

    const user = await authenticateBearer(header.slice(7));

    return { id: user.id };
  } catch {
    return reply.code(401).send({
      success: false,
      error: {
        code: "UNAUTHORIZED",
        message: "Invalid or expired bearer token",
      },
    });
  }
});

if (process.env.NODE_ENV !== "test") {
  app.listen({
    port: Number(process.env.PORT ?? 3001),
    host: "0.0.0.0",
  }).catch((error) => {
    console.error("API startup failed:", error);
    process.exitCode = 1;
  });
}
