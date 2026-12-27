import React, { useEffect, useRef, useState } from "react";
import type { AgentToolEvent, ChatMessage, Preview, Profile } from "../types";
import { formatMoney, formatTime, humanizeToolName } from "../utils/format";

type ChatPanelProps = {
  profile: Profile;
  conversationId: string | null;
  messages: ChatMessage[];
  busy: boolean;
  aiUnavailable: { code: string; message: string } | null;
  onSend: (text: string) => Promise<void>;
  onNewConversation: () => void;
  onSwitchToBrowse: () => void;
  onRetryChat: () => void;
  onLoadPreviewFromTool: (preview: Preview) => Promise<void>;
};

const QUICK_PROMPTS = [
  "Find open restaurants matching my diet and budget",
  "Show me a quick breakfast option and add it to my cart",
  "What is currently in my cart?",
  "Preview my order total and delivery time",
];

function formatToolResultPreview(result: unknown): string {
  if (result === undefined) return "";
  try {
    const rec = result as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = rec.content?.find((item) => item.type === "text")?.text;
    if (text) return text;
    return JSON.stringify(result, null, 2);
  } catch {
    return String(result);
  }
}

function ToolActivity({ events }: { events: AgentToolEvent[] }) {
  const [expanded, setExpanded] = useState(false);

  const completed = events.filter((e) => e.type === "tool_complete");
  const started = events.filter((e) => e.type === "tool_start");

  if (!started.length && !completed.length) return null;

  return (
    <div className="tool-trace">
      <button
        type="button"
        className="tool-trace-toggle"
        onClick={() => setExpanded((prev) => !prev)}
        aria-expanded={expanded}
      >
        <span className="tool-dot" aria-hidden="true" />
        <span>
          AI tool activity ·{" "}
          <strong>
            {completed.length || started.length} step
            {(completed.length || started.length) === 1 ? "" : "s"}
          </strong>
        </span>
        <span className="tool-names">
          {started.map((e) => humanizeToolName(e.name)).join(" → ")}
        </span>
        <span className="chevron" aria-hidden="true">
          {expanded ? "▲" : "▼"}
        </span>
      </button>

      {expanded && (
        <div className="tool-trace-body">
          {events.map((event, idx) => {
            const isError = Boolean(
              (event.result as { isError?: boolean } | undefined)?.isError,
            );
            return (
              <div
                key={`${event.name}-${event.type}-${idx}`}
                className={`tool-step ${event.type} ${isError ? "is-error" : ""}`}
              >
                <div className="tool-step-head">
                  <span className="badge badge-sage">
                    {event.type === "tool_start"
                      ? "Calling"
                      : isError
                        ? "Error"
                        : "Done"}
                  </span>
                  <code>{event.name}</code>
                </div>
                {event.type === "tool_complete" && event.result !== undefined && (
                  <pre className="tool-output">
                    {formatToolResultPreview(event.result).slice(0, 1200)}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ChatPanel({
  profile,
  conversationId,
  messages,
  busy,
  aiUnavailable,
  onSend,
  onNewConversation,
  onSwitchToBrowse,
  onRetryChat,
  onLoadPreviewFromTool,
}: ChatPanelProps) {
  const [input, setInput] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, busy]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || busy) return;
    setInput("");
    await onSend(trimmed);
  }

  return (
    <section className="chat-panel" aria-label="Genie conversation">
      <div className="panel-head">
        <div>
          <p className="eyebrow">Genie Assistant · Natural Language</p>
          <h1>What are you craving in {profile.city}?</h1>
        </div>
        <div className="conversation-meta">
          {aiUnavailable && (
            <span className="badge badge-gold" title={aiUnavailable.code}>
              AI unavailable
            </span>
          )}
          {conversationId ? (
            <span className="conv-pill" title={conversationId}>
              Session {conversationId.slice(0, 8)}
            </span>
          ) : (
            <span className="conv-pill muted-pill">New session</span>
          )}
          <button
            type="button"
            className="btn-ghost btn-sm"
            onClick={onNewConversation}
            disabled={busy || (!messages.length && !conversationId)}
          >
            New chat
          </button>
        </div>
      </div>

      <p className="muted chat-subtitle">
        Powered by <code>POST /api/agent/chat</code>. Genie can search, check menus,
        update your cart, and preview totals—it can never autonomously place an order.
      </p>

      <div className="messages-scroll" role="log" aria-live="polite">
        {aiUnavailable && (
          <div className="ai-unavailable-card" role="alert">
            <div className="ai-unavailable-head">
              <span className="badge badge-gold">{aiUnavailable.code}</span>
              <h3>AI chat is currently unavailable</h3>
            </div>
            <p className="ai-unavailable-text">
              The Agent server returned <code>{aiUnavailable.code}</code> because{" "}
              <code>GEMINI_API_KEY</code> is not configured. Your message was not
              answered by Gemini and no order actions were run.
            </p>
            <p className="ai-unavailable-sub">
              You can keep ordering right now using real Commerce API menus, live
              cart controls, checkout preview, explicit approval, and order
              tracking.
            </p>
            <div className="ai-unavailable-actions">
              <button
                type="button"
                className="btn-primary btn-sm"
                onClick={onSwitchToBrowse}
              >
                Browse Menus →
              </button>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={busy}
                onClick={onRetryChat}
              >
                Enable / retry chat
              </button>
            </div>
          </div>
        )}

        {!messages.length && !aiUnavailable && (
          <div className="empty-chat">
            <div className="empty-emblem" aria-hidden="true">✦</div>
            <h3>Start a guided order</h3>
            <p className="muted">
              Ask in plain English. Your {profile.diet} preference,{" "}
              {profile.allergens.length
                ? `${profile.allergens.join(", ")} allergen filter`
                : "allergen checks"}
              , and ₹{profile.budget} budget stay enforced server-side.
            </p>
            <div className="prompt-grid">
              {QUICK_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="prompt-chip"
                  disabled={busy}
                  onClick={() => void onSend(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((message) => (
          <article
            key={message.id}
            className={`msg-row ${message.role} ${message.error ? "is-error" : ""}`}
          >
            <div className="msg-bubble">
              <div className="msg-meta">
                <span>
                  {message.role === "user"
                    ? "You"
                    : message.role === "system"
                      ? "System notice"
                      : message.error
                        ? "Chat error"
                        : "Twiggy Genie"}
                </span>
                {message.timestamp && <time>{formatTime(message.timestamp)}</time>}
              </div>
              <p className="msg-text">{message.text}</p>

              {message.events && message.events.length > 0 && (
                <ToolActivity events={message.events} />
              )}

              {message.previewFromTool && (
                <div className="inline-preview-cta">
                  <div>
                    <strong>Preview ready from {message.previewFromTool.restaurant.name}</strong>
                    <span className="tabular">
                      Total {formatMoney(message.previewFromTool.total)} ·{" "}
                      {message.previewFromTool.estimatedDeliveryMinutes} min
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn-gold btn-sm"
                    disabled={busy}
                    onClick={() =>
                      void onLoadPreviewFromTool(message.previewFromTool!)
                    }
                  >
                    Open approval →
                  </button>
                </div>
              )}
            </div>
          </article>
        ))}

        {busy && (
          <div className="msg-row assistant" role="status" aria-live="polite">
            <div className="msg-bubble typing-bubble">
              <span className="spinner" aria-hidden="true" />
              <span>Genie is consulting the Commerce tools…</span>
            </div>
          </div>
        )}

        <div ref={endRef} />
      </div>

      <form className="composer" onSubmit={submit}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            aiUnavailable
              ? "AI chat unavailable — click “Enable / retry chat” after configuring GEMINI_API_KEY"
              : "Ask Genie for restaurants, dishes, cart updates, or a preview…"
          }
          disabled={busy || Boolean(aiUnavailable)}
          aria-label="Message to Twiggy Genie"
        />
        <button
          className="btn-primary"
          disabled={busy || Boolean(aiUnavailable) || !input.trim()}
        >
          {busy ? "Sending…" : "Send"}
        </button>
      </form>
    </section>
  );
}

