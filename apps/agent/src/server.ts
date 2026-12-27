import "dotenv/config";
import crypto from "node:crypto";
import Fastify from "fastify";
import { z } from "zod";
import { McpClient } from "./mcp-client.js";
import {
  GeminiProvider,
  toGeminiFunctionDeclarations,
} from "./provider.js";
import {
  APPROVAL_STATUSES,
  createApproval,
  decryptApprovalToken,
  expireIfNeeded,
  getProcessingLeaseMs,
  hashApprovalToken,
  parseMcpPlaceOrderResult,
  reconcileApproval,
  requestCommercePreviewVerification,
  toPublicApproval,
  verifyApprovalSnapshot,
} from "./approval.js";
import { prisma } from "../../../packages/database/src/client.js";

const createApprovalSchema = z
  .object({
    conversationId: z.string().trim().min(1).max(200),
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
    { message: "confirmationToken and confirmationId must match." },
  );

const chatBodySchema = z.object({
  conversationId: z.string().trim().min(1).max(200).optional(),
  message: z.string().min(1).max(4000),
});

export interface McpClientLike {
  connect(): Promise<void>;
  listTools(): Promise<unknown>;
  callTool(name: string, arguments_: Record<string, unknown>): Promise<unknown>;
  close(): Promise<void>;
}

export interface AgentAppOptions {
  apiBase?: string;
  mcpUrl?: string;
  createMcpClient?: (url: string, token: string) => McpClientLike;
}

const ALLOWED_AGENT_CHAT_TOOLS = new Set([
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "track_order",
  "cancel_order",
]);

export function buildAgentApp(options: AgentAppOptions = {}) {
  const app = Fastify({ logger: false });
  app.addHook("onRequest", async (request) => {
    console.info("[agent-request]", request.method, request.url);
  });
  app.addHook("onResponse", async (request, reply) => {
    console.info("[agent-response]", request.method, request.url, reply.statusCode);
  });
  const conversations = new Map<string, { input: Array<{ type: "user_input"; content: Array<{ type: "text"; text: string }> } | { type: "function_result"; call_id: string; name: string; result: string; is_error?: boolean }>; interactionId?: string }>();
  const apiBase = (
    options.apiBase ??
    process.env.API_BASE_URL ??
    "http://127.0.0.1:3001"
  ).replace(/\/$/, "");
  const mcpUrl =
    options.mcpUrl ?? process.env.MCP_URL ?? "http://127.0.0.1:3002/mcp";
  const createMcpClient =
    options.createMcpClient ??
    ((url: string, token: string) => new McpClient(url, token));

  async function authenticate(request: { headers: { authorization?: string } }) {
    const header = request.headers.authorization ?? "";
    if (!header.startsWith("Bearer ")) throw new Error("UNAUTHORIZED");
    const token = header.slice(7).trim();
    if (!token) throw new Error("UNAUTHORIZED");

    let response: Response;
    try {
      response = await fetch(`${apiBase}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch {
      throw new Error("COMMERCE_API_UNAVAILABLE");
    }

    if (!response.ok) throw new Error("UNAUTHORIZED");

    const data = (await response.json()) as { id?: unknown };
    if (typeof data.id !== "string" || data.id.length === 0) {
      throw new Error("UNAUTHORIZED");
    }

    return { token, userId: data.id };
  }

  function handleAuthError(error: unknown, reply: { code: (code: number) => { send: (body: unknown) => unknown } }) {
    const code = error instanceof Error ? error.message : "UNAUTHORIZED";
    if (code === "COMMERCE_API_UNAVAILABLE") {
      return reply.code(503).send({ success: false, error: { code } });
    }
    return reply.code(401).send({ success: false, error: { code: "UNAUTHORIZED" } });
  }

  app.post("/api/agent/chat", async (request, reply) => {
    let mcp: McpClientLike | undefined;
    try {
      const auth = await authenticate(request);
      const parsedBody = chatBodySchema.safeParse(request.body ?? {});
      if (!parsedBody.success) {
        return reply.code(400).send({
          success: false,
          error: { code: "INVALID_INPUT", message: "Invalid chat request." },
        });
      }

      const conversationId =
        parsedBody.data.conversationId ?? crypto.randomUUID();
      const key = `${auth.userId}:${conversationId}`;
      const conversation = conversations.get(key) ?? { input: [] };
      conversation.input.push({ type: "user_input", content: [{ type: "text", text: parsedBody.data.message }] });

      mcp = createMcpClient(mcpUrl, auth.token);
      try {
        await mcp.connect();
        console.info("[agent-mcp] connected");
      } catch (error) {
        console.error("[agent-mcp] connection failed", error instanceof Error ? error.message : "unknown error");
        throw error;
      }

      const discovered = (await mcp.listTools()) as {
        tools?: Array<{ name: string; inputSchema?: unknown }>;
      };

      const discoveredTools = (discovered.tools ?? []).filter((tool) =>
        ALLOWED_AGENT_CHAT_TOOLS.has(tool.name),
      );
      const tools = toGeminiFunctionDeclarations(discoveredTools);
      const events: unknown[] = [];
      let answer: { text: string; toolCalls: Array<{ name: string; callId: string; arguments: Record<string, unknown> }>; interactionId?: string } = { text: "", toolCalls: [] };

      for (let iteration = 0; iteration < 6; iteration++) {
        answer = await new GeminiProvider().respond(
          conversation.input,
          tools,
          conversation.interactionId,
        );
        conversation.interactionId = answer.interactionId;
        if (answer.toolCalls.length === 0) break;
        const results: Array<{ type: "function_result"; call_id: string; name: string; result: string; is_error?: boolean }> = [];
        for (const toolCall of answer.toolCalls) {
          if (!ALLOWED_AGENT_CHAT_TOOLS.has(toolCall.name) || !tools.some((tool) => tool.name === toolCall.name)) throw new Error("UNKNOWN_TOOL");
          events.push({ type: "tool_start", name: toolCall.name });
          let result: unknown;
          try {
            result = await mcp.callTool(toolCall.name, toolCall.arguments);
            events.push({ type: "tool_complete", name: toolCall.name, result });
            results.push({ type: "function_result", call_id: toolCall.callId, name: toolCall.name, result: JSON.stringify(result) });
          } catch (error) {
            const message = error instanceof Error ? error.message : "Tool execution failed";
            console.error("[agent-mcp] tool failed", toolCall.name, message);
            events.push({ type: "tool_complete", name: toolCall.name, error: message });
            results.push({ type: "function_result", call_id: toolCall.callId, name: toolCall.name, is_error: true, result: message });
          }
        }
        conversation.input = results;
      }

      if (!answer.text.trim()) {
        throw new Error(
          answer.toolCalls.length > 0
            ? "EMPTY_PROVIDER_RESPONSE_AFTER_TOOL_CALLS"
            : tools.length === 0
              ? "NO_MCP_TOOLS_AVAILABLE"
              : "EMPTY_PROVIDER_RESPONSE",
        );
      }

      conversations.set(key, conversation);
      return { conversationId, answer: { text: answer.text }, events };
    } catch (error) {
      const code = error instanceof Error ? error.message : "AGENT_ERROR";
      return reply.code(code === "UNAUTHORIZED" ? 401 : 503).send({
        success: false,
        error: {
          code,
          message:
            code === "PROVIDER_NOT_CONFIGURED"
              ? "Gemini is not configured on the server."
              : "Agent request failed.",
        },
      });
    } finally {
      await mcp?.close().catch(() => undefined);
    }
  });

  app.post("/api/agent/approvals", async (request, reply) => {
    let auth: { token: string; userId: string };
    try {
      auth = await authenticate(request);
    } catch (error) {
      return handleAuthError(error, reply);
    }

    // Strictly parse only conversationId and confirmationToken/confirmationId.
    // Any frontend-supplied quotedTotal, cartId, cartVersion, or userId are ignored.
    const parsed = createApprovalSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        success: false,
        error: {
          code: "INVALID_INPUT",
          details: parsed.error.flatten(),
        },
      });
    }

    const confirmationToken =
      parsed.data.confirmationToken ?? parsed.data.confirmationId!;

    const verified = await requestCommercePreviewVerification(
      apiBase,
      auth.token,
      confirmationToken,
    );

    if (!verified.ok) {
      return reply.code(verified.status).send({
        success: false,
        error: { code: verified.code },
      });
    }

    try {
      const tokenHash = hashApprovalToken(confirmationToken);
      const existingActive = await prisma.agentApproval.findFirst({
        where: {
          userId: auth.userId,
          confirmationTokenHash: tokenHash,
          status: {
            in: [
              APPROVAL_STATUSES.pending,
              APPROVAL_STATUSES.approved,
              APPROVAL_STATUSES.processing,
              APPROVAL_STATUSES.consumed,
              APPROVAL_STATUSES.reconciliationRequired,
            ],
          },
        },
      });

      if (existingActive) {
        return reply.code(409).send({
          success: false,
          error: {
            code: "APPROVAL_ALREADY_EXISTS",
            approvalId: existingActive.id,
          },
        });
      }

      const approval = await createApproval({
        userId: auth.userId,
        conversationId: parsed.data.conversationId,
        token: confirmationToken,
        quotedTotal: verified.data.quotedTotal,
        cartId: verified.data.cartId,
        cartVersion: verified.data.cartVersion,
        expiresAt: verified.expiresAt,
      });

      return reply.code(201).send({
        success: true,
        data: toPublicApproval(approval),
      });
    } catch (error) {
      return reply.code(500).send({
        success: false,
        error: {
          code:
            error instanceof Error ? error.message : "APPROVAL_CREATE_FAILED",
        },
      });
    }
  });

  app.get<{ Params: { id: string } }>(
    "/api/agent/approvals/:id",
    async (request, reply) => {
      let auth: { token: string; userId: string };
      try {
        auth = await authenticate(request);
      } catch (error) {
        return handleAuthError(error, reply);
      }

      await expireIfNeeded(auth.userId, request.params.id);

      const approval = await prisma.agentApproval.findFirst({
        where: { id: request.params.id, userId: auth.userId },
      });

      if (!approval) {
        return reply
          .code(404)
          .send({ success: false, error: { code: "APPROVAL_NOT_FOUND" } });
      }

      return {
        success: true,
        data: toPublicApproval(approval),
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/agent/approvals/:id/cancel",
    async (request, reply) => {
      let auth: { token: string; userId: string };
      try {
        auth = await authenticate(request);
      } catch (error) {
        return handleAuthError(error, reply);
      }

      await expireIfNeeded(auth.userId, request.params.id);

      const existing = await prisma.agentApproval.findFirst({
        where: { id: request.params.id, userId: auth.userId },
      });

      if (!existing) {
        return reply
          .code(404)
          .send({ success: false, error: { code: "APPROVAL_NOT_FOUND" } });
      }

      const result = await prisma.agentApproval.updateMany({
        where: {
          id: request.params.id,
          userId: auth.userId,
          status: { in: [APPROVAL_STATUSES.pending, APPROVAL_STATUSES.approved] },
          expiresAt: { gt: new Date() },
        },
        data: { status: APPROVAL_STATUSES.cancelled, cancelledAt: new Date() },
      });

      if (result.count !== 1) {
        return reply
          .code(409)
          .send({ success: false, error: { code: "INVALID_APPROVAL_STATE" } });
      }

      const updated = await prisma.agentApproval.findFirstOrThrow({
        where: { id: request.params.id, userId: auth.userId },
      });

      return {
        success: true,
        data: toPublicApproval(updated),
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/agent/approvals/:id/approve",
    async (request, reply) => {
      let auth: { token: string; userId: string };
      try {
        auth = await authenticate(request);
      } catch (error) {
        return handleAuthError(error, reply);
      }

      await expireIfNeeded(auth.userId, request.params.id);

      const existing = await prisma.agentApproval.findFirst({
        where: { id: request.params.id, userId: auth.userId },
      });

      if (!existing) {
        return reply
          .code(404)
          .send({ success: false, error: { code: "APPROVAL_NOT_FOUND" } });
      }

      if (existing.status !== APPROVAL_STATUSES.pending) {
        return reply
          .code(409)
          .send({ success: false, error: { code: "INVALID_APPROVAL_STATE" } });
      }

      if (existing.expiresAt.getTime() <= Date.now()) {
        await expireIfNeeded(auth.userId, existing.id);
        return reply
          .code(409)
          .send({ success: false, error: { code: "APPROVAL_EXPIRED" } });
      }

      let confirmationToken: string;
      try {
        confirmationToken = decryptApprovalToken(existing);
      } catch {
        return reply
          .code(500)
          .send({ success: false, error: { code: "APPROVAL_TOKEN_INVALID" } });
      }

      const verified = await verifyApprovalSnapshot(
        apiBase,
        auth.token,
        existing,
        confirmationToken,
      );

      if (!verified.ok) {
        return reply.code(verified.status).send({
          success: false,
          error: { code: verified.code },
        });
      }

      const claimed = await prisma.agentApproval.updateMany({
        where: {
          id: existing.id,
          userId: auth.userId,
          status: APPROVAL_STATUSES.pending,
          expiresAt: { gt: new Date() },
        },
        data: { status: APPROVAL_STATUSES.approved, approvedAt: new Date() },
      });

      if (claimed.count !== 1) {
        return reply
          .code(409)
          .send({ success: false, error: { code: "INVALID_APPROVAL_STATE" } });
      }

      const updated = await prisma.agentApproval.findFirstOrThrow({
        where: { id: existing.id, userId: auth.userId },
      });

      return {
        success: true,
        data: {
          approvalId: updated.id,
          ...toPublicApproval(updated),
        },
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/agent/approvals/:id/process",
    async (request, reply) => {
      let auth: { token: string; userId: string };
      try {
        auth = await authenticate(request);
      } catch (error) {
        return handleAuthError(error, reply);
      }

      const approvalId = request.params.id;
      await expireIfNeeded(auth.userId, approvalId);

      const existing = await prisma.agentApproval.findFirst({
        where: { id: approvalId, userId: auth.userId },
      });

      if (!existing) {
        return reply
          .code(404)
          .send({ success: false, error: { code: "APPROVAL_NOT_FOUND" } });
      }

      if (existing.status === APPROVAL_STATUSES.consumed) {
        return reply.code(409).send({
          success: false,
          error: {
            code: "APPROVAL_ALREADY_CONSUMED",
            ...(existing.orderId ? { orderId: existing.orderId } : {}),
          },
        });
      }

      if (existing.orderId) {
        return reply.code(409).send({
          success: false,
          error: {
            code: "RECONCILIATION_REQUIRED",
            orderId: existing.orderId,
          },
        });
      }

      const leaseStart = new Date();
      const leaseEnd = new Date(leaseStart.getTime() + getProcessingLeaseMs());

      const claim = await prisma.agentApproval.updateMany({
        where: {
          id: approvalId,
          userId: auth.userId,
          status: APPROVAL_STATUSES.approved,
          expiresAt: { gt: leaseStart },
          orderId: null,
        },
        data: {
          status: APPROVAL_STATUSES.processing,
          processingAt: leaseStart,
          processingLeaseExpiresAt: leaseEnd,
        },
      });

      if (claim.count !== 1) {
        return reply
          .code(409)
          .send({ success: false, error: { code: "INVALID_APPROVAL_STATE" } });
      }

      let mcp: McpClientLike | undefined;
      let attemptedRemoteOrder = false;

      async function transitionClaimedFailure(
        targetStatus:
          | typeof APPROVAL_STATUSES.failed
          | typeof APPROVAL_STATUSES.expired
          | typeof APPROVAL_STATUSES.reconciliationRequired,
      ) {
        const now = new Date();
        await prisma.agentApproval.updateMany({
          where: {
            id: approvalId,
            userId: auth.userId,
            status: APPROVAL_STATUSES.processing,
            processingAt: leaseStart,
            orderId: null,
          },
          data: {
            status: targetStatus,
            processingLeaseExpiresAt: null,
            ...(targetStatus === APPROVAL_STATUSES.failed
              ? { failedAt: now }
              : {}),
            ...(targetStatus === APPROVAL_STATUSES.reconciliationRequired
              ? { reconciliationRequiredAt: now }
              : {}),
          },
        });
      }

      try {
        const approval = await prisma.agentApproval.findFirst({
          where: { id: approvalId, userId: auth.userId },
        });

        const now = Date.now();

        if (
          !approval ||
          approval.userId !== auth.userId ||
          approval.status !== APPROVAL_STATUSES.processing ||
          approval.orderId !== null ||
          approval.processingAt?.getTime() !== leaseStart.getTime()
        ) {
          return reply
            .code(409)
            .send({ success: false, error: { code: "APPROVAL_CLAIM_LOST" } });
        }

        if (approval.expiresAt.getTime() <= now) {
          await transitionClaimedFailure(APPROVAL_STATUSES.expired);
          return reply
            .code(409)
            .send({ success: false, error: { code: "APPROVAL_EXPIRED" } });
        }

        if (
          !approval.processingLeaseExpiresAt ||
          approval.processingLeaseExpiresAt.getTime() <= now
        ) {
          await transitionClaimedFailure(APPROVAL_STATUSES.failed);
          return reply.code(409).send({
            success: false,
            error: { code: "APPROVAL_LEASE_EXPIRED" },
          });
        }

        let confirmationToken: string;
        try {
          confirmationToken = decryptApprovalToken(approval);
        } catch {
          await transitionClaimedFailure(APPROVAL_STATUSES.failed);
          return reply.code(500).send({
            success: false,
            error: { code: "APPROVAL_TOKEN_INVALID" },
          });
        }

        const verified = await verifyApprovalSnapshot(
          apiBase,
          auth.token,
          approval,
          confirmationToken,
        );

        if (!verified.ok) {
          if (verified.ambiguous) {
            await transitionClaimedFailure(APPROVAL_STATUSES.failed);
            return reply.code(verified.status).send({
              success: false,
              error: { code: verified.code },
            });
          }

          await transitionClaimedFailure(
            verified.code === "INVALID_OR_EXPIRED_CONFIRMATION"
              ? APPROVAL_STATUSES.expired
              : APPROVAL_STATUSES.failed,
          );
          return reply.code(verified.status).send({
            success: false,
            error: { code: verified.code },
          });
        }

        // Re-check approval expiry and processing lease immediately before invoking Commerce.
        const preOrderApproval = await prisma.agentApproval.findFirst({
          where: { id: approvalId, userId: auth.userId },
        });
        const preOrderNow = Date.now();

        if (
          !preOrderApproval ||
          preOrderApproval.status !== APPROVAL_STATUSES.processing ||
          preOrderApproval.orderId !== null ||
          preOrderApproval.processingAt?.getTime() !== leaseStart.getTime()
        ) {
          return reply
            .code(409)
            .send({ success: false, error: { code: "APPROVAL_CLAIM_LOST" } });
        }

        if (preOrderApproval.expiresAt.getTime() <= preOrderNow) {
          await transitionClaimedFailure(APPROVAL_STATUSES.expired);
          return reply
            .code(409)
            .send({ success: false, error: { code: "APPROVAL_EXPIRED" } });
        }

        if (
          !preOrderApproval.processingLeaseExpiresAt ||
          preOrderApproval.processingLeaseExpiresAt.getTime() <= preOrderNow
        ) {
          await transitionClaimedFailure(APPROVAL_STATUSES.failed);
          return reply.code(409).send({
            success: false,
            error: { code: "APPROVAL_LEASE_EXPIRED" },
          });
        }

        mcp = createMcpClient(mcpUrl, auth.token);
        await mcp.connect();

        attemptedRemoteOrder = true;
        const result = await mcp.callTool("place_order", {
          confirmationToken,
          approvalId: approval.id,
        });

        const parsed = parseMcpPlaceOrderResult(result);

        if (!parsed.ok) {
          // Check if Commerce already committed an order for this approval before
          // deciding whether to transition to FAILED or RECONCILIATION_REQUIRED.
          const afterCall = await prisma.agentApproval.findFirst({
            where: { id: approvalId, userId: auth.userId },
          });

          if (afterCall?.orderId) {
            if (afterCall.status !== APPROVAL_STATUSES.consumed) {
              await prisma.agentApproval.updateMany({
                where: {
                  id: approvalId,
                  userId: auth.userId,
                  status: APPROVAL_STATUSES.processing,
                  processingAt: leaseStart,
                  orderId: afterCall.orderId,
                },
                data: {
                  status: APPROVAL_STATUSES.reconciliationRequired,
                  reconciliationRequiredAt: new Date(),
                  processingLeaseExpiresAt: null,
                },
              });
            }
            return reply.code(502).send({
              success: false,
              error: {
                code: "RECONCILIATION_REQUIRED",
                orderId: afterCall.orderId,
              },
            });
          }

          if (parsed.ambiguous) {
            await transitionClaimedFailure(
              APPROVAL_STATUSES.reconciliationRequired,
            );
            return reply.code(502).send({
              success: false,
              error: { code: "RECONCILIATION_REQUIRED", reason: parsed.code },
            });
          }

          await transitionClaimedFailure(APPROVAL_STATUSES.failed);
          return reply.code(parsed.httpStatus ?? 409).send({
            success: false,
            error: { code: parsed.code },
          });
        }

        const consumedUpdate = await prisma.agentApproval.updateMany({
          where: {
            id: approval.id,
            userId: auth.userId,
            status: APPROVAL_STATUSES.processing,
            processingAt: leaseStart,
          },
          data: {
            status: APPROVAL_STATUSES.consumed,
            orderId: parsed.orderId,
            consumedAt: new Date(),
            processingLeaseExpiresAt: null,
          },
        });

        const finalApproval = await prisma.agentApproval.findFirst({
          where: { id: approval.id, userId: auth.userId },
        });

        if (
          consumedUpdate.count !== 1 &&
          !(
            finalApproval?.status === APPROVAL_STATUSES.consumed &&
            finalApproval.orderId === parsed.orderId
          )
        ) {
          return reply.code(502).send({
            success: false,
            error: {
              code: "RECONCILIATION_REQUIRED",
              orderId: parsed.orderId,
            },
          });
        }

        return {
          success: true,
          data: result,
          approval: finalApproval ? toPublicApproval(finalApproval) : undefined,
        };
      } catch (error) {
        await transitionClaimedFailure(
          attemptedRemoteOrder
            ? APPROVAL_STATUSES.reconciliationRequired
            : APPROVAL_STATUSES.failed,
        ).catch(() => undefined);

        return reply.code(502).send({
          success: false,
          error: {
            code: attemptedRemoteOrder
              ? "RECONCILIATION_REQUIRED"
              : error instanceof Error
                ? error.message
                : "ORDER_PROCESSING_FAILED",
          },
        });
      } finally {
        await mcp?.close().catch(() => undefined);
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/agent/approvals/:id/reconcile",
    async (request, reply) => {
      let auth: { token: string; userId: string };
      try {
        auth = await authenticate(request);
      } catch (error) {
        return handleAuthError(error, reply);
      }

      const result = await reconcileApproval(auth.userId, request.params.id);

      if (result.outcome === "NOT_FOUND") {
        return reply
          .code(404)
          .send({ success: false, error: { code: "APPROVAL_NOT_FOUND" } });
      }

      if (result.outcome === "CONSUMED" || result.outcome === "ALREADY_CONSUMED") {
        return reply.code(200).send({
          success: true,
          data: {
            outcome: result.outcome,
            approval: result.approval,
            order: result.order,
          },
        });
      }

      return reply.code(result.status).send({
        success: false,
        error: {
          code: result.outcome,
          ...(result.outcome === "RECONCILIATION_REQUIRED"
            ? {
                cartStillActive: result.cartStillActive,
                cartVersionMatches: result.cartVersionMatches,
              }
            : {}),
        },
        data: result.approval,
      });
    },
  );

  return { app, conversations };
}

const defaultInstance = buildAgentApp();
const { app, conversations } = defaultInstance;

if (process.env.NODE_ENV !== "test") {
  app.listen({
    host: "0.0.0.0",
    port: Number(process.env.AGENT_PORT ?? 3003),
  });
}

export { app, conversations };
