import "dotenv/config";
import { createMcpFastifyApp } from "@modelcontextprotocol/fastify";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

const API_BASE_URL = (
  process.env.API_BASE_URL ?? "http://127.0.0.1:3001"
).replace(/\/$/, "");

function toolResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function toolError(error: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: error instanceof Error ? error.message : "API request failed",
      },
    ],
    isError: true,
  };
}

function createCommerceServer(token: string) {
  const server = new McpServer({
    name: "twiggy-commerce",
    version: "1.0.0",
  });

  async function apiRequest(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<unknown> {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    const text = await response.text();
    let data: unknown;

    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { message: text };
    }

    if (!response.ok) {
      throw new Error(
        `Commerce API returned ${response.status}: ${JSON.stringify(data)}`,
      );
    }

    return data;
  }

  server.registerTool(
    "search_restaurants",
    {
      description:
        "Search restaurants by city, cuisine, name, and open status. Use this before selecting a restaurant.",
      inputSchema: {
        city: z.string().optional(),
        cuisine: z.string().optional(),
        search: z.string().optional(),
        openOnly: z.boolean().optional(),
        page: z.number().int().positive().optional(),
        limit: z.number().int().min(1).max(100).optional(),
      },
    },
    async (args) => {
      try {
        const params = new URLSearchParams();

        if (args.city) params.set("city", args.city);
        if (args.cuisine) params.set("cuisine", args.cuisine);
        if (args.search) params.set("search", args.search);
        if (args.openOnly !== undefined) {
          params.set("openOnly", String(args.openOnly));
        }
        if (args.page !== undefined) params.set("page", String(args.page));
        if (args.limit !== undefined) params.set("limit", String(args.limit));

        const query = params.toString();
        return toolResult(
          await apiRequest(`/api/restaurants${query ? `?${query}` : ""}`),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "get_menu",
    {
      description: "Get the menu and available dishes for a restaurant.",
      inputSchema: {
        restaurantId: z.string().min(1),
      },
    },
    async ({ restaurantId }) => {
      try {
        return toolResult(
          await apiRequest(
            `/api/restaurants/${encodeURIComponent(restaurantId)}/menu`,
          ),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "add_to_cart",
    {
      description:
        "Add a dish to the authenticated user's cart. The Commerce API enforces restaurant, availability, diet, and allergen rules.",
      inputSchema: {
        dishId: z.string().min(1),
        quantity: z.number().int().min(1).max(99).optional(),
      },
    },
    async ({ dishId, quantity }) => {
      try {
        return toolResult(
          await apiRequest("/api/cart/items", "POST", {
            dishId,
            ...(quantity === undefined ? {} : { quantity }),
          }),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "view_cart",
    {
      description: "View the authenticated user's current active cart.",
      inputSchema: {},
    },
    async () => {
      try {
        return toolResult(await apiRequest("/api/cart"));
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "preview_order",
    {
      description:
        "Preview the cart, charges, delivery estimate, and restrictions. Returns a short-lived confirmationToken required to place the order. Always show the preview and obtain explicit user approval before placing an order.",
      inputSchema: {
        deliveryAddress: z.string().min(5).max(300).optional(),
      },
    },
    async ({ deliveryAddress }) => {
      try {
        return toolResult(
          await apiRequest("/api/checkout/preview", "POST", {
            ...(deliveryAddress ? { deliveryAddress } : {}),
          }),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "place_order",
    {
      description:
        "Place an order using the exact confirmationToken (or compatible confirmationId alias) returned by preview_order after the user explicitly approves that preview. Optionally accepts approvalId to tie order creation idempotently to a persistent AgentApproval. Never invent or reuse a confirmation token.",
      inputSchema: {
        confirmationToken: z.string().min(1).optional(),
        confirmationId: z.string().min(1).optional(),
        approvalId: z.string().min(1).optional(),
      },
    },
    async ({ confirmationToken, confirmationId, approvalId }) => {
      try {
        if (!confirmationToken && !confirmationId) {
          return toolError(
            new Error(
              "Commerce API returned 400: confirmationToken or confirmationId is required.",
            ),
          );
        }

        if (
          confirmationToken &&
          confirmationId &&
          confirmationToken !== confirmationId
        ) {
          return toolError(
            new Error(
              "Commerce API returned 400: confirmationToken and confirmationId must match when both are provided.",
            ),
          );
        }

        const resolvedToken = confirmationToken ?? confirmationId!;

        return toolResult(
          await apiRequest("/api/checkout/confirm", "POST", {
            confirmationToken: resolvedToken,
            ...(approvalId ? { approvalId } : {}),
          }),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "track_order",
    {
      description: "Get the current status and details of one of the user's orders.",
      inputSchema: {
        orderId: z.string().min(1),
      },
    },
    async ({ orderId }) => {
      try {
        return toolResult(
          await apiRequest(`/api/orders/${encodeURIComponent(orderId)}`),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "cancel_order",
    {
      description:
        "Cancel one of the authenticated user's orders if its current status allows cancellation.",
      inputSchema: {
        orderId: z.string().min(1),
      },
    },
    async ({ orderId }) => {
      try {
        return toolResult(
          await apiRequest(
            `/api/orders/${encodeURIComponent(orderId)}/cancel`,
            "POST",
          ),
        );
      } catch (error) {
        return toolError(error);
      }
    },
  );

  return server;
}

const app = createMcpFastifyApp();

app.all("/mcp", async (request, reply) => {
  const authorization = request.headers.authorization ?? "";

  if (!authorization.startsWith("Bearer ")) {
    return reply.code(401).send({ error: "UNAUTHORIZED" });
  }

  const token = authorization.slice(7).trim();

  if (!token) {
    return reply.code(401).send({ error: "UNAUTHORIZED" });
  }

  // Validate the token with the Commerce API before exposing any MCP tools.
  try {
    const authResponse = await fetch(`${API_BASE_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!authResponse.ok) {
      return reply.code(401).send({ error: "UNAUTHORIZED" });
    }
  } catch {
    return reply.code(503).send({ error: "COMMERCE_API_UNAVAILABLE" });
  }

  const handler = createMcpHandler(() => createCommerceServer(token));
  const nodeHandler = toNodeHandler(handler);

  await nodeHandler(request.raw, reply.raw, request.body);
});

const port = Number(process.env.MCP_PORT ?? 3002);

async function start() {
  try {
    await app.listen({ host: "127.0.0.1", port });
    console.log(`Twiggy MCP server listening on http://127.0.0.1:${port}/mcp`);
  } catch (error) {
    console.error("Failed to start Twiggy MCP server:", error);
    process.exit(1);
  }
}

void start();

