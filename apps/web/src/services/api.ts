import type {
  AgentApproval,
  AgentChatResponse,
  Cart,
  Dish,
  Order,
  Preview,
  Profile,
  Restaurant,
} from "../types";
import { friendlyErrorMessage } from "../utils/format";

const TOKEN_KEY = "twiggy.demo.token";
const PROFILE_KEY = "twiggy.demo.profile";
const ADDRESS_KEY = "twiggy.demo.address";
const CONVERSATION_KEY = "twiggy.agent.conversationId";
const ACTIVE_APPROVAL_KEY = "twiggy.agent.activeApprovalId";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function getSessionToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function getSavedProfile(): Profile | null {
  try {
    const raw = sessionStorage.getItem(PROFILE_KEY);
    return raw ? (JSON.parse(raw) as Profile) : null;
  } catch {
    return null;
  }
}

export function getSavedAddress(): string {
  return sessionStorage.getItem(ADDRESS_KEY) ?? "";
}

export function saveAddress(address: string): void {
  sessionStorage.setItem(ADDRESS_KEY, address);
}

export function getSavedConversationId(): string | null {
  return sessionStorage.getItem(CONVERSATION_KEY);
}

export function saveConversationId(id: string | null): void {
  if (id) {
    sessionStorage.setItem(CONVERSATION_KEY, id);
  } else {
    sessionStorage.removeItem(CONVERSATION_KEY);
  }
}

export function getSavedActiveApprovalId(): string | null {
  return sessionStorage.getItem(ACTIVE_APPROVAL_KEY);
}

export function saveActiveApprovalId(id: string | null): void {
  if (id) {
    sessionStorage.setItem(ACTIVE_APPROVAL_KEY, id);
  } else {
    sessionStorage.removeItem(ACTIVE_APPROVAL_KEY);
  }
}

export function clearSession(): void {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(PROFILE_KEY);
  sessionStorage.removeItem(CONVERSATION_KEY);
  sessionStorage.removeItem(ACTIVE_APPROVAL_KEY);
}

function parseErrorPayload(payload: unknown, status: number): ApiError {
  if (payload && typeof payload === "object") {
    const record = payload as {
      error?: string | { code?: string; message?: string; approvalId?: string };
      message?: string;
      reason?: string;
      rejectedItems?: Array<{ dishName: string; reason: string }>;
      data?: unknown;
    };

    if (typeof record.error === "object" && record.error !== null) {
      const code = record.error.code ?? `HTTP_${status}`;
      const rawMsg = record.error.message;
      return new ApiError(
        status,
        code,
        friendlyErrorMessage(code, rawMsg),
        payload,
      );
    }

    if (typeof record.error === "string") {
      const code = record.reason ?? record.error;
      let msg = friendlyErrorMessage(record.error, record.message);
      if (record.reason && friendlyErrorMessage(record.reason) !== record.reason) {
        msg = friendlyErrorMessage(record.reason, record.message);
      }
      if (record.rejectedItems?.length) {
        const names = record.rejectedItems
          .map((item) => `${item.dishName} (${item.reason})`)
          .join(", ");
        msg = `${msg} Affected: ${names}.`;
      }
      return new ApiError(status, code, msg, payload);
    }
  }

  return new ApiError(
    status,
    `HTTP_${status}`,
    `Request failed with status ${status}.`,
  );
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getSessionToken();
  let response: Response;

  try {
    response = await fetch(path, {
      ...init,
      headers: {
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(
      0,
      "NETWORK_ERROR",
      "Could not reach the server. Check that the API (3001) and Agent (3003) servers are running.",
    );
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw parseErrorPayload(data, response.status);
  }

  return data as T;
}

export async function createDemoProfile(profile: Profile): Promise<string> {
  const data = await request<{ token: string }>("/api/eval/token", {
    method: "POST",
    body: JSON.stringify(profile),
  });
  sessionStorage.setItem(TOKEN_KEY, data.token);
  sessionStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  saveConversationId(null);
  saveActiveApprovalId(null);
  return data.token;
}

export async function verifySession(): Promise<{ id: string }> {
  return request<{ id: string }>("/api/auth/me");
}

export async function searchRestaurants(params: {
  search?: string;
  city?: string;
  cuisine?: string;
  openOnly?: boolean;
  page?: number;
  limit?: number;
}) {
  const qs = new URLSearchParams();
  if (params.city) qs.set("city", params.city);
  if (params.cuisine) qs.set("cuisine", params.cuisine);
  if (params.search) qs.set("search", params.search);
  if (params.openOnly !== undefined) qs.set("openOnly", String(params.openOnly));
  if (params.page !== undefined) qs.set("page", String(params.page));
  if (params.limit !== undefined) qs.set("limit", String(params.limit));
  const query = qs.toString();

  return request<{
    success: true;
    data: Restaurant[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }>(`/api/restaurants${query ? `?${query}` : ""}`);
}

export async function getRestaurantMenu(restaurantId: string) {
  return request<{
    success: true;
    restaurant: { id: string; name: string; city: string; isOpen: boolean };
    count: number;
    data: Dish[];
  }>(`/api/restaurants/${encodeURIComponent(restaurantId)}/menu`);
}

export async function getCart() {
  return request<{ success: true; data: Cart }>("/api/cart");
}

export async function addCartItem(dishId: string, quantity = 1) {
  return request<{ success: true; data: Cart }>("/api/cart/items", {
    method: "POST",
    body: JSON.stringify({ dishId, quantity }),
  });
}

export async function updateCartItem(itemId: string, quantity: number) {
  return request<{ success: true; data: Cart }>(
    `/api/cart/items/${encodeURIComponent(itemId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ quantity }),
    },
  );
}

export async function removeCartItem(itemId: string) {
  return request<{ success: true; data: Cart }>(
    `/api/cart/items/${encodeURIComponent(itemId)}`,
    {
      method: "DELETE",
    },
  );
}

export async function previewOrder(deliveryAddress?: string) {
  return request<{ success: true; data: Preview }>("/api/checkout/preview", {
    method: "POST",
    body: JSON.stringify(
      deliveryAddress?.trim()
        ? { deliveryAddress: deliveryAddress.trim() }
        : {},
    ),
  });
}

export async function sendAgentChat(input: {
  conversationId?: string | null;
  message: string;
}) {
  const response = await request<AgentChatResponse>("/api/agent/chat", {
    method: "POST",
    body: JSON.stringify({
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      message: input.message,
    }),
  });
  saveConversationId(response.conversationId);
  return response;
}

export async function createApproval(input: {
  conversationId: string;
  confirmationToken: string;
}) {
  // Never send frontend-supplied quotedTotal, cartId, cartVersion, or userId.
  const response = await request<{ success: true; data: AgentApproval }>(
    "/api/agent/approvals",
    {
      method: "POST",
      body: JSON.stringify({
        conversationId: input.conversationId,
        confirmationToken: input.confirmationToken,
      }),
    },
  );
  saveActiveApprovalId(response.data.id);
  return response;
}

export async function getApproval(id: string) {
  return request<{ success: true; data: AgentApproval }>(
    `/api/agent/approvals/${encodeURIComponent(id)}`,
  );
}

export async function approveApproval(id: string) {
  return request<{
    success: true;
    data: AgentApproval & { approvalId: string };
  }>(`/api/agent/approvals/${encodeURIComponent(id)}/approve`, {
    method: "POST",
    body: "{}",
  });
}

export async function processApproval(id: string) {
  return request<{
    success: true;
    data: { isError?: boolean; content?: Array<{ type?: string; text?: string }> };
    approval?: AgentApproval;
  }>(`/api/agent/approvals/${encodeURIComponent(id)}/process`, {
    method: "POST",
    body: "{}",
  });
}

export async function cancelApproval(id: string) {
  return request<{ success: true; data: AgentApproval }>(
    `/api/agent/approvals/${encodeURIComponent(id)}/cancel`,
    {
      method: "POST",
      body: "{}",
    },
  );
}

export async function reconcileApproval(id: string) {
  return request<{
    success: true;
    data: {
      outcome: "CONSUMED" | "ALREADY_CONSUMED";
      approval: AgentApproval;
      order: Order;
    };
  }>(`/api/agent/approvals/${encodeURIComponent(id)}/reconcile`, {
    method: "POST",
    body: "{}",
  });
}

export async function getOrders() {
  return request<{ success: true; data: Order[]; count: number }>("/api/orders");
}

export async function getOrder(orderId: string) {
  return request<{ success: true; data: Order }>(
    `/api/orders/${encodeURIComponent(orderId)}`,
  );
}

export async function cancelOrder(orderId: string) {
  return request<{ success: true; message: string; data: Order }>(
    `/api/orders/${encodeURIComponent(orderId)}/cancel`,
    { method: "POST", body: "{}" },
  );
}

export async function advanceOrderStatus(orderId: string) {
  return request<{ success: true; message: string; data: Order }>(
    `/api/orders/${encodeURIComponent(orderId)}/simulate-status`,
    { method: "POST", body: "{}" },
  );
}
