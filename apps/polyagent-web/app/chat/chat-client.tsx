"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "@/components/markdown";
import { privyEnabled } from "@/lib/privy-config";
import { PrivySignInPanel } from "@/components/privy/privy-auth";

const SESSION_KEY = "polyagent:session";
const CONVERSATIONS_KEY = "polyagent:chat:conversations:v1";

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  costCents?: number;
  usage?: { inputTokens: number; outputTokens: number };
}

interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

interface Balance {
  balanceCents: number;
  email: string | null;
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function newConversation(): Conversation {
  return {
    id: `conv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    title: "New chat",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [],
  };
}

function loadConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem(CONVERSATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Conversation[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function ChatClient() {
  const [sessionChecked, setSessionChecked] = useState(false);
  const [token, setToken] = useState("");
  const [balance, setBalance] = useState<Balance | null>(null);
  const [loadError, setLoadError] = useState("");
  const [models, setModels] = useState<string[]>(["grok-4.7"]);
  const [model, setModel] = useState("grok-4.7");
  const [conversations, setConversations] = useState<Conversation[]>(() =>
    typeof window === "undefined" ? [] : loadConversations(),
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamError, setStreamError] = useState("");
  const [needsTopup, setNeedsTopup] = useState(false);
  const [lastFailed, setLastFailed] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const active = conversations.find((c) => c.id === activeId) ?? null;
  const signedIn = token !== "" && balance !== null;

  const loadBalance = useCallback(async (sessionToken: string) => {
    let res: Response;
    try {
      res = await fetch("/api/credits/balance", {
        headers: { authorization: `Bearer ${sessionToken}` },
      });
    } catch {
      setLoadError("Couldn't reach the server. Check your connection and try again.");
      return;
    }
    const body = (await res.json()) as Balance & { error?: string };
    if (!res.ok) {
      if (res.status === 401) {
        localStorage.removeItem(SESSION_KEY);
        setToken("");
        setBalance(null);
        setLoadError("Your session expired. Sign in again below to keep chatting.");
        return;
      }
      setLoadError(body.error ?? "Could not load your balance.");
      setBalance(null);
      return;
    }
    setLoadError("");
    setBalance({ balanceCents: body.balanceCents, email: body.email });
  }, []);

  const loadModels = useCallback(async () => {
    try {
      const res = await fetch("/api/credits/models");
      const body = (await res.json()) as { models?: string[]; default?: string };
      if (res.ok && Array.isArray(body.models) && body.models.length > 0) {
        setModels(body.models);
        setModel(body.default ?? body.models[0]);
      }
    } catch {
      // The picker keeps its grok-4.7 fallback; the server still enforces
      // the allowlist and will 400 anything it does not serve.
    }
  }, []);

  useEffect(() => {
    const saved = localStorage.getItem(SESSION_KEY) ?? "";
    if (saved) {
      setToken(saved);
      void loadBalance(saved);
    }
    void loadModels();
    setSessionChecked(true);
  }, [loadBalance, loadModels]);

  // Conversations live in this browser only — there is no server history
  // yet, and the page says so above.
  useEffect(() => {
    try {
      localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(conversations));
    } catch {
      // Storage full or unavailable: chatting still works this session.
    }
  }, [conversations]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [active?.messages.length, streaming]);

  async function handlePrivySession(sessionToken: string) {
    localStorage.setItem(SESSION_KEY, sessionToken);
    setToken(sessionToken);
    setSessionChecked(true);
    await loadBalance(sessionToken);
  }

  function updateConversation(id: string, updater: (conv: Conversation) => Conversation) {
    setConversations((prev) => prev.map((conv) => (conv.id === id ? updater(conv) : conv)));
  }

  async function send(userText: string) {
    const text = userText.trim();
    if (!text || streaming || !token) return;
    setStreamError("");
    setNeedsTopup(false);
    setLastFailed("");
    const convId = active?.id ?? newConversation().id;
    const userMessage: ChatMessage = { role: "user", content: text };
    if (!active) {
      const conv = newConversation();
      conv.id = convId;
      conv.title = text.length > 40 ? `${text.slice(0, 40)}…` : text;
      conv.messages = [userMessage];
      setConversations((prev) => [conv, ...prev]);
      setActiveId(convId);
    } else {
      updateConversation(convId, (conv) => ({
        ...conv,
        title: conv.messages.length === 0 ? userMessage.content.slice(0, 40) : conv.title,
        updatedAt: Date.now(),
        messages: [...conv.messages, userMessage],
      }));
    }
    setInput("");
    const history: ChatMessage[] = [...(active?.messages ?? []), userMessage];
    // The assistant's reply streams in as one message that grows.
    const assistantMessage: ChatMessage = { role: "assistant", content: "" };
    updateConversation(convId, (conv) => ({ ...conv, messages: [...conv.messages, assistantMessage] }));
    setStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await fetch("/api/credits/chat/stream", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          messages: history.map((m) => ({ role: m.role, content: m.content })),
          model,
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        updateConversation(convId, (conv) => ({ ...conv, messages: conv.messages.slice(0, -1) }));
        if (res.status === 401) {
          localStorage.removeItem(SESSION_KEY);
          setToken("");
          setBalance(null);
          setLoadError("Your session expired. Sign in again below to keep chatting.");
        } else if (res.status === 402) {
          setNeedsTopup(true);
          setLastFailed(text);
        } else {
          setStreamError(body.error ?? "Hosted chat did not answer. Nothing was charged.");
        }
        return;
      }
      if (!res.body) {
        updateConversation(convId, (conv) => ({ ...conv, messages: conv.messages.slice(0, -1) }));
        setStreamError("The server sent no reply stream. Nothing was charged.");
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let replyText = "";
      let settled = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const line of block.split("\n")) {
            if (!line.startsWith("data:")) continue;
            let event: Record<string, unknown>;
            try {
              event = JSON.parse(line.slice(5).trim()) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (event.type === "delta" && typeof event.text === "string") {
              replyText += event.text;
              const snapshot = replyText;
              updateConversation(convId, (conv) => ({
                ...conv,
                messages: conv.messages.map((m, i) => (i === conv.messages.length - 1 ? { ...m, content: snapshot } : m)),
              }));
            } else if (event.type === "tool_calls") {
              const calls = Array.isArray(event.calls) ? event.calls : [];
              const names = calls.map((c) => (c as { name?: string }).name ?? "a tool").join(", ");
              replyText += `\n\nThe model asked to use ${names}, which hosted chat on the web can't run yet — it has no tool servers connected. Ask it something it can answer directly.`;
              const snapshot = replyText;
              updateConversation(convId, (conv) => ({
                ...conv,
                messages: conv.messages.map((m, i) => (i === conv.messages.length - 1 ? { ...m, content: snapshot } : m)),
              }));
            } else if (event.type === "done") {
              settled = true;
              const usage = event.usage as { inputTokens?: number; outputTokens?: number } | undefined;
              const costCents = typeof event.costCents === "number" ? event.costCents : undefined;
              if (typeof event.balanceCents === "number") {
                setBalance((prev) => (prev ? { ...prev, balanceCents: event.balanceCents as number } : prev));
              }
              const snapshot = replyText;
              updateConversation(convId, (conv) => ({
                ...conv,
                updatedAt: Date.now(),
                messages: conv.messages.map((m, i) =>
                  i === conv.messages.length - 1
                    ? { ...m, content: snapshot, costCents, usage: usage ? { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 } : undefined }
                    : m,
                ),
              }));
            } else if (event.type === "error") {
              setStreamError(typeof event.message === "string" ? event.message : "The reply failed. Nothing was charged.");
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
      if (!settled && replyText === "") {
        // Stream ended with no done event and no text: drop the empty reply.
        updateConversation(convId, (conv) => ({ ...conv, messages: conv.messages.slice(0, -1) }));
        setStreamError((prev) => prev || "The reply ended before it finished. Nothing was charged.");
      }
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        // Stopping is a choice, not an error: keep the partial reply.
      } else {
        setStreamError("Couldn't reach the server. Check your connection and try again.");
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }

  function startNewChat() {
    const conv = newConversation();
    setConversations((prev) => [conv, ...prev]);
    setActiveId(conv.id);
    setStreamError("");
    setNeedsTopup(false);
  }

  function deleteConversation(id: string) {
    setConversations((prev) => prev.filter((c) => c.id !== id));
    if (activeId === id) setActiveId(null);
  }

  if (!sessionChecked) {
    return <p>Loading…</p>;
  }

  if (!signedIn) {
    return (
      <div className="pay-panel">
        <h2>Sign in to chat</h2>
        {privyEnabled ? (
          <PrivySignInPanel onSession={(sessionToken) => void handlePrivySession(sessionToken)} />
        ) : (
          <p>
            Hosted chat needs a Polyagent session, and email sign-in on this
            page isn&rsquo;t set up yet — the Polyagent team still needs to
            finish it. Open this page from the Polyagent app instead.
          </p>
        )}
        {loadError && <p className="notice">{loadError}</p>}
        <p>
          <a className="btn" href="/">Back to the homepage</a>
        </p>
      </div>
    );
  }

  return (
    <div className="chat">
      <div className="chat-top">
        <span className="balance-line">
          Balance: <strong>{dollars(balance.balanceCents)}</strong>
          {balance.email ? ` · ${balance.email}` : ""}
        </span>
        <a className="btn" href="/credits/pay">Top up</a>
        <label className="chat-model">
          Model
          <select value={model} onChange={(event) => setModel(event.target.value)} disabled={streaming}>
            {models.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
        </label>
        <button type="button" className="btn" onClick={startNewChat} disabled={streaming}>
          New chat
        </button>
      </div>
      {loadError && <p className="notice">{loadError}</p>}

      <div className="chat-layout">
        <aside className="chat-list" aria-label="Conversations">
          <h2>Chats</h2>
          {conversations.length === 0 && <p className="note">No chats yet — they&rsquo;re saved in this browser only.</p>}
          {conversations.map((conv) => (
            <div key={conv.id} className={conv.id === activeId ? "chat-conv chat-conv-on" : "chat-conv"}>
              <button type="button" onClick={() => { setActiveId(conv.id); setStreamError(""); setNeedsTopup(false); }}>
                {conv.title}
              </button>
              <button
                type="button"
                aria-label={`Delete ${conv.title}`}
                onClick={() => deleteConversation(conv.id)}
              >
                ×
              </button>
            </div>
          ))}
        </aside>

        <section className="chat-main" aria-label="Chat">
          {!active || active.messages.length === 0 ? (
            <p className="note">Ask anything. Replies stream in and show what each one costs.</p>
          ) : (
            <div className="chat-messages">
              {active.messages.map((message, i) => (
                <article key={i} className={message.role === "user" ? "msg msg-user" : "msg msg-assistant"}>
                  <p className="msg-role">{message.role === "user" ? "You" : "Polyagent"}</p>
                  {message.role === "user" ? (
                    <p className="msg-text">{message.content}</p>
                  ) : (
                    <Markdown text={message.content} />
                  )}
                  {message.role === "assistant" && message.costCents !== undefined && (
                    <p className="msg-cost">
                      Cost {dollars(message.costCents)}
                      {message.usage ? ` · ${message.usage.inputTokens + message.usage.outputTokens} tokens` : ""}
                    </p>
                  )}
                </article>
              ))}
              <div ref={messagesEndRef} />
            </div>
          )}

          {needsTopup && (
            <p className="notice">
              Not enough Poly credits for this reply — nothing was charged and
              your message is still here.{" "}
              <a href="/credits/pay">Top up your balance</a> and then{" "}
              <button type="button" onClick={() => void send(lastFailed)} disabled={!lastFailed || streaming}>
                try again
              </button>
              .
            </p>
          )}
          {streamError && <p className="notice">{streamError}</p>}

          <form
            className="chat-composer"
            onSubmit={(event) => {
              event.preventDefault();
              void send(input);
            }}
          >
            <label>
              Message
              <textarea
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="Ask Polyagent…"
                rows={3}
                disabled={streaming}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void send(input);
                  }
                }}
              />
            </label>
            {streaming ? (
              <button type="button" className="btn" onClick={() => abortRef.current?.abort()}>
                Stop
              </button>
            ) : (
              <button type="submit" className="btn btn-primary" disabled={!input.trim()}>
                Send
              </button>
            )}
          </form>
          <p className="note">
            Hosted chat is billed per reply from your Poly credit balance. Your
            chats are stored in this browser only — clearing browser data loses
            them.
          </p>
        </section>
      </div>
    </div>
  );
}
