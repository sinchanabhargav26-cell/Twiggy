import React, { useState } from "react";
import type { Order } from "../types";
import { formatMoney } from "../utils/format";

const ORDER_STAGES = [
  { key: "placed", label: "Placed" },
  { key: "accepted", label: "Accepted" },
  { key: "preparing", label: "Preparing" },
  { key: "out_for_delivery", label: "Out for delivery" },
  { key: "delivered", label: "Delivered" },
] as const;

const CANCELLABLE = new Set(["placed", "accepted", "preparing"]);

type OrdersPanelProps = {
  orders: Order[];
  selectedOrderId: string | null;
  loading: boolean;
  busyOrderId: string | null;
  onSelectOrder: (id: string) => void;
  onRefresh: () => Promise<void>;
  onCancelOrder: (id: string) => Promise<void>;
  onAdvanceStatus: (id: string) => Promise<void>;
};

function statusLabel(status: string): string {
  return status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function statusBadgeClass(status: string): string {
  if (status === "delivered") return "badge-emerald";
  if (status === "cancelled") return "badge-danger";
  if (status === "out_for_delivery") return "badge-gold";
  return "badge-sage";
}

export function OrdersPanel({
  orders,
  selectedOrderId,
  loading,
  busyOrderId,
  onSelectOrder,
  onRefresh,
  onCancelOrder,
  onAdvanceStatus,
}: OrdersPanelProps) {
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);

  return (
    <section className="orders-panel" aria-label="Order tracking">
      <div className="panel-head">
        <div>
          <p className="eyebrow">Live Fulfillment</p>
          <h1>Your orders &amp; tracking</h1>
        </div>
        <button
          type="button"
          className="btn-secondary btn-sm"
          disabled={loading}
          onClick={() => void onRefresh()}
        >
          {loading ? "Refreshing…" : "Refresh orders"}
        </button>
      </div>

      {loading && orders.length > 0 && (
        <p className="muted refresh-note" role="status">
          <span className="spinner" aria-hidden="true" /> Syncing latest order statuses…
        </p>
      )}

      {loading && orders.length === 0 ? (
        <div className="loading-box" role="status">
          <span className="spinner" aria-hidden="true" /> Loading your orders…
        </div>
      ) : orders.length === 0 ? (
        <div className="card empty-card">
          <h3>No orders placed yet</h3>
          <p className="muted">
            Once you approve and place an order, real-time tracking and status
            controls will appear here.
          </p>
        </div>
      ) : (
        <div className="orders-list">
          {orders.map((order) => {
            const stageIdx = ORDER_STAGES.findIndex((s) => s.key === order.status);
            const isCancelled = order.status === "cancelled";
            const isDelivered = order.status === "delivered";
            const canCancel = CANCELLABLE.has(order.status);
            const isBusy = busyOrderId === order.id;
            const isHighlighted = selectedOrderId === order.id;

            return (
              <article
                key={order.id}
                className={`card order-card ${isHighlighted ? "highlighted" : ""}`}
                onClick={() => onSelectOrder(order.id)}
              >
                <div className="order-top">
                  <div>
                    <p className="order-id">
                      Order <code>{order.id.slice(0, 8)}</code> ·{" "}
                      <span className="muted">
                        {new Date(order.createdAt).toLocaleString([], {
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </p>
                    <h3>{order.restaurant?.name ?? "Restaurant"}</h3>
                    <p className="muted order-address">
                      {order.deliveryAddress} · ETA ~{order.estimatedDeliveryTime} min
                    </p>
                  </div>
                  <div className="order-right">
                    <span className={`badge ${statusBadgeClass(order.status)}`}>
                      {statusLabel(order.status)}
                    </span>
                    <strong className="tabular order-total">
                      {formatMoney(order.total)}
                    </strong>
                  </div>
                </div>

                {!isCancelled ? (
                  <ol className="stepper" aria-label="Order progress">
                    {ORDER_STAGES.map((stage, idx) => {
                      const done = stageIdx >= idx;
                      const current = stageIdx === idx;
                      return (
                        <li
                          key={stage.key}
                          className={`step ${done ? "done" : ""} ${current ? "current" : ""}`}
                        >
                          <span className="step-dot" aria-hidden="true" />
                          <span className="step-label">{stage.label}</span>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <div className="alert alert-error cancelled-banner">
                    This order was cancelled.
                  </div>
                )}

                <div className="order-items">
                  {order.items.map((item) => (
                    <div className="summary-line" key={item.id}>
                      <span>
                        {item.quantity} × {item.dishNameSnapshot}
                      </span>
                      <span className="tabular muted">
                        {formatMoney(item.quantity * item.unitPriceSnapshot)}
                      </span>
                    </div>
                  ))}
                  <div className="order-fees muted">
                    <span>Subtotal {formatMoney(order.subtotal)}</span>
                    <span>Delivery {formatMoney(order.deliveryFee)}</span>
                    <span>Platform {formatMoney(order.platformFee)}</span>
                    <span>Tax {formatMoney(order.taxes)}</span>
                  </div>
                </div>

                <div className="order-actions" onClick={(e) => e.stopPropagation()}>
                  {!isCancelled && !isDelivered && (
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={isBusy}
                      onClick={() => void onAdvanceStatus(order.id)}
                    >
                      {isBusy ? "Updating…" : "Advance status (MVP sim) →"}
                    </button>
                  )}

                  {canCancel && confirmCancelId !== order.id && (
                    <button
                      type="button"
                      className="btn-outline-danger btn-sm"
                      disabled={isBusy}
                      onClick={() => setConfirmCancelId(order.id)}
                    >
                      Cancel order
                    </button>
                  )}

                  {canCancel && confirmCancelId === order.id && (
                    <div className="cancel-confirm">
                      <span>Confirm cancel?</span>
                      <button
                        type="button"
                        className="btn-outline-danger btn-sm"
                        disabled={isBusy}
                        onClick={async () => {
                          await onCancelOrder(order.id);
                          setConfirmCancelId(null);
                        }}
                      >
                        Yes, cancel
                      </button>
                      <button
                        type="button"
                        className="btn-ghost btn-sm"
                        disabled={isBusy}
                        onClick={() => setConfirmCancelId(null)}
                      >
                        Keep
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

