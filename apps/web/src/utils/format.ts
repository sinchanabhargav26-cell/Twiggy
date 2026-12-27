import type { AgentApprovalStatus, AgentToolEvent, Preview } from "../types";

export function formatMoney(paise: number): string {
  return `₹${(paise / 100).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatCountdown(expiresAt: string, nowMs: number): string {
  const remainingMs = new Date(expiresAt).getTime() - nowMs;
  if (Number.isNaN(remainingMs) || remainingMs <= 0) return "Expired";
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function humanizeToolName(name: string): string {
  return name.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function extractPreviewFromEvents(
  events: AgentToolEvent[] | undefined,
): Preview | null {
  if (!events?.length) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.type !== "tool_complete" || event.name !== "preview_order") {
      continue;
    }
    const result = event.result as
      | { isError?: boolean; content?: Array<{ type?: string; text?: string }> }
      | undefined;
    if (!result || result.isError) continue;
    const text = result.content?.find((c) => c.type === "text")?.text;
    if (!text) continue;
    try {
      const parsed = JSON.parse(text) as { success?: boolean; data?: Preview };
      if (
        parsed.success &&
        parsed.data &&
        typeof parsed.data.confirmationToken === "string" &&
        typeof parsed.data.total === "number"
      ) {
        return parsed.data;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function approvalStatusLabel(status: AgentApprovalStatus): string {
  switch (status) {
    case "PENDING":
      return "Awaiting Approval";
    case "APPROVED":
      return "Approved — Ready to Place";
    case "PROCESSING":
      return "Processing Order";
    case "CONSUMED":
      return "Order Placed";
    case "CANCELLED":
      return "Rejected / Cancelled";
    case "EXPIRED":
      return "Expired";
    case "FAILED":
      return "Failed";
    case "RECONCILIATION_REQUIRED":
      return "Verification Required";
    default:
      return status;
  }
}

export function friendlyErrorMessage(code: string, fallback?: string): string {
  const map: Record<string, string> = {
    UNAUTHORIZED: "Your session has expired or is invalid. Please set up your profile again.",
    CART_NOT_FOUND: "Your cart is empty. Add a dish before reviewing your order.",
    CART_EMPTY: "Your cart is empty. Add a dish before reviewing your order.",
    CART_CHANGED: "Your cart changed since this preview was created. Please review again.",
    CHECKOUT_PREVIEW_STALE: "Your cart or dish prices changed. Please create a fresh order preview.",
    ADDRESS_REQUIRED: "Please enter a delivery address (at least 5 characters) to preview checkout.",
    MIXED_RESTAURANTS: "A cart can only contain dishes from one restaurant at a time.",
    RESTAURANT_CLOSED: "This restaurant is currently closed and not accepting orders.",
    DIETARY_RESTRICTION: "This dish violates your dietary or allergen preferences.",
    DIET_RESTRICTION: "This dish does not match your selected dietary preference.",
    ALLERGEN_CONFLICT: "This dish contains an allergen you restricted in your profile.",
    ALLERGEN_INFORMATION_UNKNOWN: "Allergen details are unknown for this dish, so it was blocked for your safety.",
    DIETARY_RESTRICTION_CONFLICT: "One or more items in your cart conflict with your dietary profile.",
    APPROVAL_ORDER_MISSING: "This approval references an order that could not be found. Manual verification is required.",
    INVALID_OR_EXPIRED_CONFIRMATION: "This order preview expired. Please create a fresh preview.",
    APPROVAL_EXPIRED: "This approval expired before it could be completed. Please preview again.",
    APPROVAL_ALREADY_EXISTS: "An active approval already exists for this preview.",
    APPROVAL_ALREADY_CONSUMED: "This approval has already been used to place an order.",
    APPROVAL_SNAPSHOT_MISMATCH: "The checkout snapshot no longer matches the approved total. Please preview again.",
    INVALID_APPROVAL_STATE: "This approval can no longer be updated in its current state.",
    RECONCILIATION_REQUIRED: "The order outcome could not be confirmed automatically. Use Reconcile to check status safely without placing a duplicate order.",
    COMMERCE_API_UNAVAILABLE: "The Commerce API is currently unreachable. Please make sure the backend server is running.",
    PROVIDER_NOT_CONFIGURED: "Gemini is not configured on the Agent server. Set GEMINI_API_KEY on the backend, or use Browse to add dishes manually.",
    ORDER_CANNOT_BE_CANCELLED: "This order can no longer be cancelled because it has already been dispatched or completed.",
    ORDER_ALREADY_DELIVERED: "This order has already been delivered.",
    QUANTITY_LIMIT: "Maximum 99 units per dish are allowed.",
  };

  if (map[code]) return map[code];
  if (fallback) return fallback;
  return code || "Something went wrong. Please try again.";
}

