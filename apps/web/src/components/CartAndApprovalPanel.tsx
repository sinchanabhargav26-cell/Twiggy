import React, { useEffect, useState } from "react";
import type { AgentApproval, Cart, Preview, Profile } from "../types";
import {
  approvalStatusLabel,
  formatCountdown,
  formatMoney,
} from "../utils/format";

type CartAndApprovalPanelProps = {
  profile: Profile;
  cart: Cart;
  deliveryAddress: string;
  onAddressChange: (next: string) => void;
  preview: Preview | null;
  previewStale: boolean;
  approval: AgentApproval | null;
  busyAction: string | null;
  onUpdateQty: (itemId: string, quantity: number) => Promise<void>;
  onRemoveItem: (itemId: string) => Promise<void>;
  onReviewOrder: () => Promise<void>;
  onApprove: () => Promise<void>;
  onProcess: () => Promise<void>;
  onReject: () => Promise<void>;
  onReconcile: () => Promise<void>;
  onRefreshApproval: () => Promise<void>;
  onResetPreview: () => void;
  onViewOrder: (orderId: string) => void;
};

function statusTone(status: AgentApproval["status"]): string {
  switch (status) {
    case "CONSUMED":
      return "badge-emerald";
    case "APPROVED":
      return "badge-gold";
    case "PROCESSING":
      return "badge-sage";
    case "RECONCILIATION_REQUIRED":
    case "FAILED":
    case "EXPIRED":
      return "badge-danger";
    case "CANCELLED":
      return "badge-muted";
    default:
      return "badge-gold";
  }
}

export function CartAndApprovalPanel({
  profile,
  cart,
  deliveryAddress,
  onAddressChange,
  preview,
  previewStale,
  approval,
  busyAction,
  onUpdateQty,
  onRemoveItem,
  onReviewOrder,
  onApprove,
  onProcess,
  onReject,
  onReconcile,
  onRefreshApproval,
  onResetPreview,
  onViewOrder,
}: CartAndApprovalPanelProps) {
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    if (
      !approval ||
      !["PENDING", "APPROVED", "PROCESSING"].includes(approval.status)
    ) {
      return;
    }
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [approval]);

  const isExpiredByClock =
    approval !== null &&
    ["PENDING", "APPROVED"].includes(approval.status) &&
    new Date(approval.expiresAt).getTime() <= nowMs;

  const displayStatus = isExpiredByClock ? "EXPIRED" : approval?.status;

  const isOverBudget =
    preview !== null
      ? preview.total > profile.budget * 100
      : cart !== null && cart.subtotal > profile.budget * 100;

  const busy = busyAction !== null;

  return (
    <aside className="rail" aria-label="Cart and order approval">
      <section className="card cart-card">
        <div className="card-head">
          <div>
            <p className="eyebrow">Live Cart</p>
            <h2>
              {cart?.itemCount
                ? `${cart.itemCount} item${cart.itemCount === 1 ? "" : "s"}`
                : "Your basket is empty"}
            </h2>
          </div>
          {cart && (
            <span className="badge badge-sage tabular">v{cart.version}</span>
          )}
        </div>

        {!cart || cart.items.length === 0 ? (
          <p className="muted cart-empty-note">
            Ask Genie for dishes or explore menus in Browse to build your order.
          </p>
        ) : (
          <>
            <div className="cart-items">
              {cart.items.map((item) => (
                <div className="cart-row" key={item.id}>
                  <div className="cart-item-info">
                    <strong>{item.dish.name}</strong>
                    <small className="tabular muted">
                      {formatMoney(item.unitPrice)} each
                    </small>
                  </div>
                  <div className="qty-controls">
                    <button
                      type="button"
                      className="qty-btn"
                      aria-label={`Decrease quantity for ${item.dish.name}`}
                      disabled={busy || item.quantity <= 1}
                      onClick={() => void onUpdateQty(item.id, item.quantity - 1)}
                    >
                      −
                    </button>
                    <span className="qty-value tabular">{item.quantity}</span>
                    <button
                      type="button"
                      className="qty-btn"
                      aria-label={`Increase quantity for ${item.dish.name}`}
                      disabled={busy || item.quantity >= 99}
                      onClick={() => void onUpdateQty(item.id, item.quantity + 1)}
                    >
                      +
                    </button>
                    <button
                      type="button"
                      className="remove-btn"
                      aria-label={`Remove ${item.dish.name}`}
                      disabled={busy}
                      onClick={() => void onRemoveItem(item.id)}
                    >
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="summary-line subtotal-line">
              <span>
                Cart subtotal
                {busyAction === "cart" && (
                  <small className="inline-updating"> · Updating…</small>
                )}
              </span>
              <strong className="tabular">{formatMoney(cart.subtotal)}</strong>
            </div>

            {isOverBudget && !preview && (
              <div className="alert alert-gold" role="note">
                Subtotal exceeds your ₹{profile.budget} budget preference.
              </div>
            )}

            <div className="field-group address-box">
              <label className="field-label" htmlFor="checkout-address">
                Delivery address
              </label>
              <input
                id="checkout-address"
                value={deliveryAddress}
                onChange={(e) => onAddressChange(e.target.value)}
                placeholder="Street, area, city (min 5 chars)"
                disabled={busy}
              />
            </div>

            <button
              type="button"
              className="btn-primary full-width"
              disabled={busy || !cart.items.length}
              onClick={() => void onReviewOrder()}
            >
              {busyAction === "preview"
                ? "Calculating verified preview…"
                : preview || approval
                  ? "Refresh checkout preview"
                  : "Review checkout & approval →"}
            </button>
          </>
        )}
      </section>

      {(preview || approval) && (
        <section
          className="card approval-card"
          aria-label="Checkout preview and approval"
        >
          <div className="card-head">
            <div>
              <p className="eyebrow eyebrow-gold">Explicit Approval Gate</p>
              <h2>{preview?.restaurant.name ?? "Persisted Approval"}</h2>
            </div>
            {approval && displayStatus && (
              <span className={`badge ${statusTone(displayStatus)}`}>
                {approvalStatusLabel(displayStatus)}
              </span>
            )}
          </div>

          {previewStale && (
            <div className="alert alert-error" role="alert">
              Your cart changed after this preview was generated. Create a fresh
              preview before approving or placing the order.
            </div>
          )}

          {preview?.priceChanged && (
            <div className="alert alert-gold" role="note">
              Menu pricing changed since items were added. The totals below reflect
              the latest authoritative prices.
            </div>
          )}

          {preview && (
            <>
              <div className="breakdown-items">
                {preview.items.map((item) => (
                  <div className="summary-line" key={item.dishId}>
                    <span>
                      {item.quantity} × {item.dishName}
                      {item.priceChanged && (
                        <small className="price-flag"> (updated)</small>
                      )}
                    </span>
                    <span className="tabular">
                      {formatMoney(item.quantity * item.unitPrice)}
                    </span>
                  </div>
                ))}
              </div>

              <div className="breakdown-fees">
                <div className="summary-line muted">
                  <span>Subtotal</span>
                  <span className="tabular">{formatMoney(preview.subtotal)}</span>
                </div>
                <div className="summary-line muted">
                  <span>Delivery fee</span>
                  <span className="tabular">{formatMoney(preview.deliveryFee)}</span>
                </div>
                <div className="summary-line muted">
                  <span>Platform fee</span>
                  <span className="tabular">{formatMoney(preview.platformFee)}</span>
                </div>
                <div className="summary-line muted">
                  <span>Taxes (est.)</span>
                  <span className="tabular">{formatMoney(preview.taxes)}</span>
                </div>
              </div>

              <div className="summary-line grand-total">
                <span>Authoritative total</span>
                <strong className="tabular">{formatMoney(preview.total)}</strong>
              </div>

              <p className="muted eta-note">
                Estimated delivery: <strong>{preview.estimatedDeliveryMinutes} min</strong>{" "}
                (city-level fallback)
              </p>

              {preview.total > profile.budget * 100 && (
                <div className="alert alert-gold" role="note">
                  This total is above your ₹{profile.budget} budget. Explicit approval
                  is required to proceed.
                </div>
              )}
            </>
          )}

          {!preview &&
            approval &&
            ["PENDING", "APPROVED"].includes(approval.status) && (
              <p className="muted eta-note">
                Restored persisted approval after reload. Raw confirmation tokens and
                itemized preview breakdowns are not stored in the browser; click{" "}
                <strong>Refresh checkout preview</strong> above to inspect line items again.
              </p>
            )}

          {approval && (
            <div className="approval-meta">
              <div className="summary-line">
                <span className="muted">Approval ID</span>
                <code className="id-chip" title={approval.id}>
                  {approval.id.slice(0, 8)}…
                </code>
              </div>
              <div className="summary-line">
                <span className="muted">Verified quoted total</span>
                <strong className="tabular">
                  {formatMoney(approval.quotedTotal)}
                </strong>
              </div>
              {["PENDING", "APPROVED"].includes(approval.status) && (
                <div className="summary-line">
                  <span className="muted">Expires in</span>
                  <span
                    className={`tabular countdown ${isExpiredByClock ? "expired" : ""}`}
                  >
                    {formatCountdown(approval.expiresAt, nowMs)}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Action area driven strictly by real backend AgentApproval status */}
          <div className="approval-actions">
            {approval?.status === "PENDING" && !isExpiredByClock && !previewStale && (
              <>
                <button
                  type="button"
                  className="btn-gold full-width"
                  disabled={busy}
                  onClick={() => void onApprove()}
                >
                  {busyAction === "approve"
                    ? "Recording explicit approval…"
                    : `Approve ${formatMoney(approval.quotedTotal)}`}
                </button>
                <button
                  type="button"
                  className="btn-outline-danger full-width"
                  disabled={busy}
                  onClick={() => void onReject()}
                >
                  {busyAction === "cancel" ? "Cancelling…" : "Reject / Cancel"}
                </button>
              </>
            )}

            {approval?.status === "APPROVED" && !isExpiredByClock && !previewStale && (
              <>
                <p className="step-note">
                  Step 2 of 2: Your approval is recorded on the server. Confirm to
                  place the order via MCP.
                </p>
                <button
                  type="button"
                  className="btn-primary full-width"
                  disabled={busy}
                  onClick={() => void onProcess()}
                >
                  {busyAction === "process"
                    ? "Placing order securely…"
                    : `Place approved order (${formatMoney(approval.quotedTotal)})`}
                </button>
                <button
                  type="button"
                  className="btn-outline-danger full-width"
                  disabled={busy}
                  onClick={() => void onReject()}
                >
                  {busyAction === "cancel" ? "Cancelling…" : "Cancel before placing"}
                </button>
              </>
            )}

            {approval?.status === "PROCESSING" && (
              <div className="alert alert-sage" role="status">
                <span className="spinner" aria-hidden="true" /> Order is currently
                processing. Do not refresh or submit again while the backend
                completes your request.
                <button
                  type="button"
                  className="btn-secondary btn-sm full-width"
                  disabled={busy}
                  onClick={() => void onRefreshApproval()}
                  style={{ marginTop: 10 }}
                >
                  {busyAction === "refresh" ? "Checking status…" : "Check status"}
                </button>
              </div>
            )}

            {approval?.status === "RECONCILIATION_REQUIRED" && (
              <div className="alert alert-error" role="alert">
                <strong>Order status uncertain.</strong> The backend paused to avoid
                creating a duplicate order. Reconcile safely instead of retrying.
                <button
                  type="button"
                  className="btn-gold btn-sm full-width"
                  disabled={busy}
                  onClick={() => void onReconcile()}
                  style={{ marginTop: 10 }}
                >
                  {busyAction === "reconcile"
                    ? "Reconciling…"
                    : "Reconcile order status"}
                </button>
              </div>
            )}

            {approval?.status === "CONSUMED" && (
              <div className="alert alert-success" role="status">
                <strong>Order placed and linked to this approval.</strong>
                {approval.orderId && (
                  <button
                    type="button"
                    className="btn-primary btn-sm full-width"
                    style={{ marginTop: 10 }}
                    onClick={() => onViewOrder(approval.orderId!)}
                  >
                    Track order {approval.orderId.slice(0, 8)}… →
                  </button>
                )}
              </div>
            )}

            {(isExpiredByClock ||
              approval?.status === "EXPIRED" ||
              approval?.status === "FAILED" ||
              approval?.status === "CANCELLED" ||
              previewStale) && (
              <div className="expired-footer">
                <p className="muted">
                  {isExpiredByClock || approval?.status === "EXPIRED"
                    ? "This approval has expired. Request a new preview to continue."
                    : approval?.status === "CANCELLED"
                      ? "You rejected this preview. No order was placed."
                      : approval?.status === "FAILED"
                        ? "This approval failed before an order was placed."
                        : "Cart changed after preview."}
                </p>
                <div className="action-pair">
                  {cart?.items.length ? (
                    <button
                      type="button"
                      className="btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => void onReviewOrder()}
                    >
                      {busyAction === "preview" ? "Creating preview…" : "New preview"}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    disabled={busy}
                    onClick={onResetPreview}
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </aside>
  );
}

