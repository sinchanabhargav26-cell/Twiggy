import React, { useCallback, useEffect, useState } from "react";
import { BrowsePanel } from "./components/BrowsePanel";
import { CartAndApprovalPanel } from "./components/CartAndApprovalPanel";
import { ChatPanel } from "./components/ChatPanel";
import { OrdersPanel } from "./components/OrdersPanel";
import { SetupView } from "./components/SetupView";
import {
  ApiError,
  addCartItem,
  advanceOrderStatus,
  approveApproval,
  cancelApproval,
  cancelOrder,
  clearSession,
  createApproval,
  getApproval,
  getCart,
  getOrders,
  getSavedActiveApprovalId,
  getSavedAddress,
  getSavedConversationId,
  getSavedProfile,
  getSessionToken,
  previewOrder,
  processApproval,
  reconcileApproval,
  removeCartItem,
  saveActiveApprovalId,
  saveAddress,
  saveConversationId,
  sendAgentChat,
  updateCartItem,
  verifySession,
} from "./services/api";
import type {
  AgentApproval,
  Cart,
  ChatMessage,
  Dish,
  Order,
  Preview,
  Profile,
} from "./types";
import { extractPreviewFromEvents } from "./utils/format";

type ActiveTab = "chat" | "browse" | "orders";
type MobileView = "chat" | "browse" | "cart" | "orders";

function newId(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function App() {
  const [booting, setBooting] = useState(true);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [activeTab, setActiveTab] = useState<ActiveTab>("chat");
  const [mobileView, setMobileView] = useState<MobileView>("chat");

  const [conversationId, setConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatBusy, setChatBusy] = useState(false);
  const [aiUnavailable, setAiUnavailable] = useState<{
    code: string;
    message: string;
  } | null>(null);

  const [cart, setCart] = useState<Cart>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewStale, setPreviewStale] = useState(false);
  const [approval, setApproval] = useState<AgentApproval | null>(null);
  const [railBusyAction, setRailBusyAction] = useState<string | null>(null);

  const [orders, setOrders] = useState<Order[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);

  const [banner, setBanner] = useState<{
    tone: "error" | "success" | "gold";
    text: string;
  } | null>(null);

  const showError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401 && err.code === "UNAUTHORIZED") {
      clearSession();
      setProfile(null);
      setCart(null);
      setPreview(null);
      setApproval(null);
      setOrders([]);
      setMessages([]);
      setConversationId(null);
    }
    const text =
      err instanceof Error ? err.message : "An unexpected error occurred.";
    setBanner({ tone: "error", text });
  }, []);

  const refreshCart = useCallback(async () => {
    try {
      const res = await getCart();
      setCart(res.data);
    } catch (err) {
      showError(err);
    }
  }, [showError]);

  const refreshOrders = useCallback(async () => {
    setOrdersLoading(true);
    try {
      const res = await getOrders();
      setOrders(res.data);
    } catch (err) {
      showError(err);
    } finally {
      setOrdersLoading(false);
    }
  }, [showError]);

  const hydrateSession = useCallback(
    async (savedProfile: Profile, savedAddr: string) => {
      setProfile(savedProfile);
      setDeliveryAddress(savedAddr);
      setConversationId(getSavedConversationId());

      await Promise.all([
        getCart()
          .then((r) => setCart(r.data))
          .catch(() => setCart(null)),
        getOrders()
          .then((r) => setOrders(r.data))
          .catch(() => setOrders([])),
      ]);

      const activeId = getSavedActiveApprovalId();
      if (activeId) {
        try {
          const res = await getApproval(activeId);
          setApproval(res.data);
        } catch {
          saveActiveApprovalId(null);
        }
      }
    },
    [],
  );

  useEffect(() => {
    let active = true;
    async function boot() {
      const token = getSessionToken();
      const savedProfile = getSavedProfile();
      if (!token || !savedProfile) {
        if (active) setBooting(false);
        return;
      }

      try {
        await verifySession();
        if (active) {
          await hydrateSession(savedProfile, getSavedAddress());
        }
      } catch {
        clearSession();
      } finally {
        if (active) setBooting(false);
      }
    }
    void boot();
    return () => {
      active = false;
    };
  }, [hydrateSession]);

  function handleAddressChange(next: string) {
    setDeliveryAddress(next);
    saveAddress(next);
  }

  function handleResetSession() {
    clearSession();
    setProfile(null);
    setCart(null);
    setPreview(null);
    setPreviewStale(false);
    setApproval(null);
    setOrders([]);
    setMessages([]);
    setConversationId(null);
    setAiUnavailable(null);
    setBanner(null);
    setActiveTab("chat");
    setMobileView("chat");
  }

  async function handleReady(nextProfile: Profile, nextAddress: string) {
    setBanner(null);
    setMessages([]);
    setPreview(null);
    setPreviewStale(false);
    setApproval(null);
    setConversationId(null);
    setAiUnavailable(null);
    setActiveTab("chat");
    setMobileView("chat");
    await hydrateSession(nextProfile, nextAddress);
  }

  function handleNewConversation() {
    saveConversationId(null);
    setConversationId(null);
    setMessages([]);
    setBanner(null);
  }

  async function handleSendChat(text: string) {
    setBanner(null);
    const userMessage: ChatMessage = {
      id: newId(),
      role: "user",
      text,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMessage]);
    setChatBusy(true);

    try {
      const res = await sendAgentChat({
        conversationId,
        message: text,
      });
      setAiUnavailable(null);
      setConversationId(res.conversationId);

      const extractedPreview = extractPreviewFromEvents(res.events);
      const replyText = res.answer?.text?.trim();
      if (!replyText) {
        throw new Error(
          res.events?.length
            ? "The Agent completed tool activity but returned no final answer. Please retry."
            : "The Agent returned an empty response. No action was completed; please retry.",
        );
      }

      setMessages((prev) => [
        ...prev,
        {
          id: newId(),
          role: "assistant",
          text: replyText,
          events: res.events,
          timestamp: new Date().toISOString(),
          previewFromTool: extractedPreview,
        },
      ]);

      // Keep cart and orders synchronized after any tool calls.
      if (res.events?.some((e) => e.type === "tool_complete")) {
        const cartChanged = res.events.some(
          (e) =>
            e.type === "tool_complete" &&
            ["add_to_cart", "view_cart"].includes(e.name),
        );
        if (cartChanged) {
          await refreshCart();
        }
        const ordersChanged = res.events.some(
          (e) =>
            e.type === "tool_complete" &&
            ["cancel_order", "track_order"].includes(e.name),
        );
        if (ordersChanged) {
          await refreshOrders();
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "PROVIDER_NOT_CONFIGURED") {
        setAiUnavailable({ code: err.code, message: err.message });
        setMessages((prev) => [
          ...prev,
          {
            id: newId(),
            role: "system",
            text: "Not sent to Gemini — the Agent server returned PROVIDER_NOT_CONFIGURED. Use Browse Menus to continue ordering directly.",
            timestamp: new Date().toISOString(),
            error: true,
          },
        ]);
        return;
      }

      const msg =
        err instanceof Error ? err.message : "Agent request failed.";
      setMessages((prev) => [
        ...prev,
        {
          id: newId(),
          role: "assistant",
          text: msg,
          timestamp: new Date().toISOString(),
          error: true,
        },
      ]);
      showError(err);
    } finally {
      setChatBusy(false);
    }
  }

  async function handleLoadPreviewFromTool(toolPreview: Preview) {
    setBanner(null);
    setRailBusyAction("preview");
    try {
      const convId = conversationId ?? newId();
      if (!conversationId) {
        setConversationId(convId);
        saveConversationId(convId);
      }

      const approvalRes = await createApproval({
        conversationId: convId,
        confirmationToken: toolPreview.confirmationToken,
      });

      setPreview(toolPreview);
      setPreviewStale(false);
      setApproval(approvalRes.data);
      setMobileView("cart");
      setBanner({
        tone: "gold",
        text: "Order preview loaded. Review the total and explicitly approve or reject before placing.",
      });
    } catch (err) {
      showError(err);
    } finally {
      setRailBusyAction(null);
    }
  }

  async function handleAddDish(dish: Dish) {
    setBanner(null);
    setRailBusyAction("cart");
    try {
      const res = await addCartItem(dish.id, 1);
      setCart(res.data);
      if (preview || approval) {
        setPreviewStale(true);
      }
      setBanner({
        tone: "success",
        text: `Added ${dish.name} to your cart.`,
      });
    } catch (err) {
      showError(err);
    } finally {
      setRailBusyAction(null);
    }
  }

  async function handleUpdateQty(itemId: string, quantity: number) {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) return;
    setBanner(null);
    setRailBusyAction("cart");
    try {
      const res = await updateCartItem(itemId, quantity);
      setCart(res.data);
      if (preview || approval) {
        setPreviewStale(true);
      }
    } catch (err) {
      showError(err);
    } finally {
      setRailBusyAction(null);
    }
  }

  async function handleRemoveItem(itemId: string) {
    setBanner(null);
    setRailBusyAction("cart");
    try {
      const res = await removeCartItem(itemId);
      setCart(res.data);
      if (preview || approval) {
        setPreviewStale(true);
      }
    } catch (err) {
      showError(err);
    } finally {
      setRailBusyAction(null);
    }
  }

  async function handleReviewOrder() {
    setBanner(null);
    const trimmedAddress = deliveryAddress.trim();
    if (trimmedAddress.length < 5) {
      setBanner({
        tone: "error",
        text: "Please enter a delivery address (at least 5 characters) before previewing checkout.",
      });
      setMobileView("cart");
      return;
    }

    setRailBusyAction("preview");
    try {
      const previewRes = await previewOrder(trimmedAddress);
      const convId = conversationId ?? newId();
      if (!conversationId) {
        setConversationId(convId);
        saveConversationId(convId);
      }

      const approvalRes = await createApproval({
        conversationId: convId,
        confirmationToken: previewRes.data.confirmationToken,
      });

      setPreview(previewRes.data);
      setPreviewStale(false);
      setApproval(approvalRes.data);
      setMobileView("cart");
    } catch (err) {
      showError(err);
    } finally {
      setRailBusyAction(null);
    }
  }

  async function handleApprove() {
    if (!approval) return;
    setBanner(null);
    setRailBusyAction("approve");
    try {
      const res = await approveApproval(approval.id);
      setApproval(res.data);
      setBanner({
        tone: "gold",
        text: "Approval recorded. Click “Place approved order” to complete checkout.",
      });
    } catch (err) {
      showError(err);
      await getApproval(approval.id)
        .then((r) => setApproval(r.data))
        .catch(() => undefined);
    } finally {
      setRailBusyAction(null);
    }
  }

  async function handleProcess() {
    if (!approval) return;
    setBanner(null);
    setRailBusyAction("process");
    try {
      const res = await processApproval(approval.id);
      if (res.approval) {
        setApproval(res.approval);
      } else {
        const refreshed = await getApproval(approval.id);
        setApproval(refreshed.data);
      }

      const orderId = res.approval?.orderId ?? null;
      if (orderId) {
        setSelectedOrderId(orderId);
      }

      await Promise.all([refreshCart(), refreshOrders()]);
      setPreview(null);
      setPreviewStale(false);
      setBanner({
        tone: "success",
        text: orderId
          ? `Order ${orderId.slice(0, 8)}… placed successfully.`
          : "Order placed successfully.",
      });
    } catch (err) {
      showError(err);
      await getApproval(approval.id)
        .then((r) => setApproval(r.data))
        .catch(() => undefined);
    } finally {
      setRailBusyAction(null);
    }
  }

  async function handleReject() {
    if (!approval) return;
    setBanner(null);
    setRailBusyAction("cancel");
    try {
      const res = await cancelApproval(approval.id);
      setApproval(res.data);
      setBanner({
        tone: "gold",
        text: "Approval rejected and cancelled. No order was placed.",
      });
    } catch (err) {
      showError(err);
      await getApproval(approval.id)
        .then((r) => setApproval(r.data))
        .catch(() => undefined);
    } finally {
      setRailBusyAction(null);
    }
  }

  async function handleReconcile() {
    if (!approval) return;
    setBanner(null);
    setRailBusyAction("reconcile");
    try {
      const res = await reconcileApproval(approval.id);
      setApproval(res.data.approval);
      setSelectedOrderId(res.data.order.id);
      await Promise.all([refreshCart(), refreshOrders()]);
      setBanner({
        tone: "success",
        text: `Reconciled safely: Order ${res.data.order.id.slice(0, 8)}… was confirmed without placing a duplicate.`,
      });
    } catch (err) {
      showError(err);
      await getApproval(approval.id)
        .then((r) => setApproval(r.data))
        .catch(() => undefined);
    } finally {
      setRailBusyAction(null);
    }
  }

  async function handleRefreshApproval() {
    if (!approval) return;
    setRailBusyAction("refresh");
    try {
      const res = await getApproval(approval.id);
      setApproval(res.data);
      if (res.data.status === "CONSUMED" && res.data.orderId) {
        await Promise.all([refreshCart(), refreshOrders()]);
      }
    } catch (err) {
      showError(err);
    } finally {
      setRailBusyAction(null);
    }
  }

  function handleResetPreview() {
    setPreview(null);
    setPreviewStale(false);
    setApproval(null);
    saveActiveApprovalId(null);
  }

  function handleViewOrder(orderId: string) {
    setSelectedOrderId(orderId);
    setActiveTab("orders");
    setMobileView("orders");
    void refreshOrders();
  }

  async function handleCancelOrder(orderId: string) {
    setBanner(null);
    setBusyOrderId(orderId);
    try {
      const res = await cancelOrder(orderId);
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? res.data : o)),
      );
      setBanner({
        tone: "gold",
        text: `Order ${orderId.slice(0, 8)}… cancelled.`,
      });
    } catch (err) {
      showError(err);
    } finally {
      setBusyOrderId(null);
    }
  }

  async function handleAdvanceStatus(orderId: string) {
    setBanner(null);
    setBusyOrderId(orderId);
    try {
      const res = await advanceOrderStatus(orderId);
      setOrders((prev) =>
        prev.map((o) => (o.id === orderId ? res.data : o)),
      );
    } catch (err) {
      showError(err);
    } finally {
      setBusyOrderId(null);
    }
  }

  if (booting) {
    return (
      <main className="boot-screen">
        <div className="brand">
          twiggy<span className="brand-dot">·</span>genie
        </div>
        <p className="muted">Verifying secure session…</p>
      </main>
    );
  }

  if (!profile) {
    return (
      <SetupView
        initialAddress={deliveryAddress}
        onReady={handleReady}
      />
    );
  }

  const cartBadgeCount = cart?.itemCount ?? 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand brand-light">
            twiggy<span className="brand-dot">·</span>genie
          </div>
          <nav className="desktop-nav" aria-label="Primary">
            <button
              type="button"
              className={`nav-link ${activeTab === "chat" ? "active" : ""}`}
              onClick={() => {
                setActiveTab("chat");
                setMobileView("chat");
              }}
            >
              Genie Chat
            </button>
            <button
              type="button"
              className={`nav-link ${activeTab === "browse" ? "active" : ""}`}
              onClick={() => {
                setActiveTab("browse");
                setMobileView("browse");
              }}
            >
              Browse Menus
            </button>
            <button
              type="button"
              className={`nav-link ${activeTab === "orders" ? "active" : ""}`}
              onClick={() => {
                setActiveTab("orders");
                setMobileView("orders");
                void refreshOrders();
              }}
            >
              Orders
              {orders.length > 0 && (
                <span className="nav-count tabular">{orders.length}</span>
              )}
            </button>
          </nav>
        </div>

        <div className="topbar-right">
          <span className="profile-pill" title="Active demo profile">
            <span className="pill-diet">{profile.diet}</span>
            <span aria-hidden="true">·</span>
            <span>{profile.city}</span>
            <span aria-hidden="true">·</span>
            <span className="tabular">₹{profile.budget}</span>
            {profile.allergens.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="pill-allergen">
                  No {profile.allergens.join(", ")}
                </span>
              </>
            )}
          </span>
          <button
            type="button"
            className="btn-header"
            onClick={handleResetSession}
          >
            New profile
          </button>
        </div>
      </header>

      {banner && (
        <div
          className={`global-banner banner-${banner.tone}`}
          role={banner.tone === "error" ? "alert" : "status"}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            className="banner-close"
            aria-label="Dismiss notification"
            onClick={() => setBanner(null)}
          >
            ×
          </button>
        </div>
      )}

      <main className={`workspace mobile-${mobileView}`}>
        <div className="primary-column">
          <div className="desktop-slot" data-visible={activeTab === "chat"}>
            <ChatPanel
              profile={profile}
              conversationId={conversationId}
              messages={messages}
              busy={chatBusy}
              aiUnavailable={aiUnavailable}
              onSend={handleSendChat}
              onNewConversation={handleNewConversation}
              onSwitchToBrowse={() => {
                setActiveTab("browse");
                setMobileView("browse");
              }}
              onRetryChat={() => {
                setAiUnavailable(null);
                setBanner(null);
              }}
              onLoadPreviewFromTool={handleLoadPreviewFromTool}
            />
          </div>
          <div className="desktop-slot" data-visible={activeTab === "browse"}>
            <BrowsePanel
              profile={profile}
              busy={railBusyAction !== null}
              onAddToCart={handleAddDish}
            />
          </div>
          <div className="desktop-slot" data-visible={activeTab === "orders"}>
            <OrdersPanel
              orders={orders}
              selectedOrderId={selectedOrderId}
              loading={ordersLoading}
              busyOrderId={busyOrderId}
              onSelectOrder={setSelectedOrderId}
              onRefresh={refreshOrders}
              onCancelOrder={handleCancelOrder}
              onAdvanceStatus={handleAdvanceStatus}
            />
          </div>
        </div>

        <div className="rail-slot">
          <CartAndApprovalPanel
            profile={profile}
            cart={cart}
            deliveryAddress={deliveryAddress}
            onAddressChange={handleAddressChange}
            preview={preview}
            previewStale={previewStale}
            approval={approval}
            busyAction={railBusyAction}
            onUpdateQty={handleUpdateQty}
            onRemoveItem={handleRemoveItem}
            onReviewOrder={handleReviewOrder}
            onApprove={handleApprove}
            onProcess={handleProcess}
            onReject={handleReject}
            onReconcile={handleReconcile}
            onRefreshApproval={handleRefreshApproval}
            onResetPreview={handleResetPreview}
            onViewOrder={handleViewOrder}
          />
        </div>
      </main>

      <nav className="mobile-tabbar" aria-label="Mobile navigation">
        <button
          type="button"
          className={mobileView === "chat" ? "active" : ""}
          onClick={() => {
            setMobileView("chat");
            setActiveTab("chat");
          }}
        >
          <span>Chat</span>
        </button>
        <button
          type="button"
          className={mobileView === "browse" ? "active" : ""}
          onClick={() => {
            setMobileView("browse");
            setActiveTab("browse");
          }}
        >
          <span>Browse</span>
        </button>
        <button
          type="button"
          className={mobileView === "cart" ? "active" : ""}
          onClick={() => setMobileView("cart")}
        >
          <span>
            Cart{cartBadgeCount > 0 ? ` (${cartBadgeCount})` : ""}
          </span>
        </button>
        <button
          type="button"
          className={mobileView === "orders" ? "active" : ""}
          onClick={() => {
            setMobileView("orders");
            setActiveTab("orders");
            void refreshOrders();
          }}
        >
          <span>Orders{orders.length > 0 ? ` (${orders.length})` : ""}</span>
        </button>
      </nav>
    </div>
  );
}

