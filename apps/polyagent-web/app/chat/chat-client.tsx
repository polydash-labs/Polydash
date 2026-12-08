"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Markdown } from "@/components/markdown";
import { privyEnabled } from "@/lib/privy-config";
import { PrivySignInPanel } from "@/components/privy/privy-auth";

const SESSION_KEY = "polyagent:session";
const CONVERSATIONS_KEY = "polyagent:chat:conversations:v1";

interface SearchCounts {
  webCalls: number;
  xPosts: number;
  xProfiles: number;
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  costCents?: number;
  usage?: { inputTokens: number; outputTokens: number };
  /** Sources xAI cited for this reply (xAI live search). */
  citations?: { url: string; title: string }[];
  /** What the reply's searches cost, in cents, when search was on. */
  searchCents?: number;
  search?: SearchCounts;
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

/** "2 web searches ($0.01)" / "20 X posts + 2 profiles ($0.12)" for the cost line. */
function searchLabel(search: SearchCounts, searchCents: number): string {
  const parts: string[] = [];
  if (search.webCalls > 0) parts.push(`${search.webCalls} web search${search.webCalls === 1 ? "" : "es"}`);
  if (search.xPosts > 0 || search.xProfiles > 0) {
    const xParts: string[] = [];
    if (search.xPosts > 0) xParts.push(`${search.xPosts} X post${search.xPosts === 1 ? "" : "s"}`);
    if (search.xProfiles > 0) xParts.push(`${search.xProfiles} X profile${search.xProfiles === 1 ? "" : "s"}`);
    parts.push(xParts.join(" + "));
  }
  if (parts.length === 0) return "";
  return `${parts.join(", ")} (${dollars(searchCents)})`;
}

type SearchChoice = "off" | "web" | "x" | "both";

/** The metered search on a done / tool_calls event, if the server sent one. */
function parseSearchEvent(event: Record<string, unknown>): { searchCents: number; search: SearchCounts } | null {
  const search = event.search as Record<string, unknown> | undefined;
  if (!search || typeof search !== "object") return null;
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0);
  return {
    searchCents: typeof event.searchCents === "number" ? Math.trunc(event.searchCents) : 0,
    search: { webCalls: num(search.webCalls), xPosts: num(search.xPosts), xProfiles: num(search.xProfiles) },
  };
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
  // Live search rides on the hosted xAI key and is billed per search
  // on top of the reply (see lib/credits/hosted.ts). Web is on by
  // default, matching the desktop's default; turn it off to keep a
  // reply to token cost only.
  const [search, setSearch] = useState<SearchChoice>("web");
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
          ...(search !== "off" ? { search } : {}),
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
            } else if (event.type === "citations" && Array.isArray(event.citations)) {
              // Sources xAI cited, with their links — rendered under the
              // reply so every searched fact can be checked.
              const citations = (event.citations as Array<Record<string, unknown>>)
                .filter((c) => typeof c.url === "string" && /^https?:\/\//.test(c.url))
                .map((c) => ({ url: c.url as string, title: typeof c.title === "string" ? c.title : "" }));
              if (citations.length > 0) {
                const snapshot = citations;
                updateConversation(convId, (conv) => ({
                  ...conv,
                  messages: conv.messages.map((m, i) => (i === conv.messages.length - 1 ? { ...m, citations: snapshot } : m)),
                }));
              }
            } else if (event.type === "tool_calls") {
              const calls = Array.isArray(event.calls) ? event.calls : [];
              const names = calls.map((c) => (c as { name?: string }).name ?? "a tool").join(", ");
              replyText += `\n\nThe model asked to use ${names}, which hosted chat on the web can't run yet — it has no tool servers connected. Ask it something it can answer directly.`;
              const snapshot = replyText;
              const search = parseSearchEvent(event);
              updateConversation(convId, (conv) => ({
                ...conv,
                messages: conv.messages.map((m, i) =>
                  i === conv.messages.length - 1
                    ? { ...m, content: snapshot, ...(search ?? {}) }
                    : m,
                ),
              }));
            } else if (event.type === "done") {
              settled = true;
              const usage = event.usage as { inputTokens?: number; outputTokens?: number } | undefined;
              const costCents = typeof event.costCents === "number" ? event.costCents : undefined;
              if (typeof event.balanceCents === "number") {
                setBalance((prev) => (prev ? { ...prev, balanceCents: event.balanceCents as number } : prev));
              }
              const snapshot = replyText;
              const search = parseSearchEvent(event);
              updateConversation(convId, (conv) => ({
                ...conv,
                updatedAt: Date.now(),
                messages: conv.messages.map((m, i) =>
                  i === conv.messages.length - 1
                    ? { ...m, content: snapshot, costCents, usage: usage ? { inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 } : undefined, ...(search ?? {}) }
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
        <label className="chat-model">
          Search
          <select value={search} onChange={(event) => setSearch(event.target.value as SearchChoice)} disabled={streaming}>
            <option value="off">Off</option>
            <option value="web">Web</option>
            <option value="x">X</option>
            <option value="both">Web + X</option>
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
                  {message.role === "assistant" && message.citations && message.citations.length > 0 && (
                    <details className="msg-sources">
                      <summary>
                        {message.citations.length === 1 ? "1 source" : `${message.citations.length} sources`} (xAI live search)
                      </summary>
                      <ul>
                        {message.citations.map((citation) => (
                          <li key={citation.url}>
                            <a href={citation.url} target="_blank" rel="noreferrer">
                              {citation.title || citation.url.replace(/^https?:\/\//, "").split("/")[0]}
                            </a>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  {message.role === "assistant" && message.costCents !== undefined && (
                    <p className="msg-cost">
                      Cost {dollars(message.costCents)}
                      {message.search && message.searchCents !== undefined && searchLabel(message.search, message.searchCents)
                        ? ` · ${searchLabel(message.search, message.searchCents)}`
                        : ""}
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
            Hosted chat is billed per reply from your Poly credit balance.
            Web or X search, when on, is billed per search on top of the
            reply — the cost line under each reply shows it. Your chats
            are stored in this browser only — clearing browser data loses
            them.
          </p>
        </section>
      </div>
    </div>
  );
}
