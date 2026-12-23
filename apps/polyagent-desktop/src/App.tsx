import { useEffect, useRef, useState } from "react";
import { ApprovalDialog } from "./components/ApprovalDialog";
import { Connectors } from "./components/Connectors";
import { Confetti, Mascot } from "./components/Mascot";
import { Markdown } from "./components/Markdown";
import { parseCodeResult } from "./lib/code-exec";
import { CONTEXT_MAX_MESSAGES, CONTEXT_WARN_MESSAGES } from "./lib/context";
import { formatCreditBalance } from "./lib/hosted";
import { isDrawRequest } from "./lib/hosted-voice";
import { attachmentFromDocument, MAX_FILES, type FileAttachment } from "./lib/files";
import { attachmentFromBlob, MAX_IMAGES, type ImageAttachment } from "./lib/images";
import type { ResearchStep } from "./lib/research";
import { getProvider, PROVIDERS, formatUsd, type Citation } from "./lib/router";
import { buildCron, describeCron, type SchedulePattern } from "./lib/routines";
import { MORNING_CHECKIN_DESCRIPTION, MORNING_CHECKIN_RUNS_WHILE_NOTE, isMorningCheckin } from "./lib/morning-checkin";
import { describeTaskSchedule } from "./lib/tasks";
import { APP_VERSION } from "./lib/version";
import { AGENT_WALLET, predictWalletAddress, readWallet, type WalletView } from "./lib/wallet";
import { truncateAddress } from "./lib/wallet-display";
import { POLYPAD_MCP_VERSION, type McpServerConfig } from "./lib/mcp";
import { POLYPAD_QUICK_ACTIONS } from "./lib/polypad-actions";
import { VoicePanel } from "./components/VoicePanel";
import { WalletStrip } from "./components/WalletStrip";
import { audioConstraints } from "./lib/voice";
import { useAgent, usageOf, type ViewId } from "./state";

function NavIcon({ id }: { id: ViewId }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 16 16",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.6,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (id) {
    case "chat":
      return (<svg {...common}><path d="M2.5 3.5h11v7.5H8l-3 2.5v-2.5H2.5z" /></svg>);
    case "computer":
      return (<svg {...common}><rect x="2" y="3" width="12" height="8" rx="1" /><path d="M6 14h4M8 11v3" /></svg>);
    case "memory":
      return (<svg {...common}><path d="M4 2.5h7.5a1 1 0 0 1 1 1v10H5a1 1 0 0 1-1-1z" /><path d="M4 12.5V3.5" /><path d="M7 5.5h3M7 8h3" /></svg>);
    case "routines":
      return (<svg {...common}><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3l2 1.5" /></svg>);
    case "tasks":
      return (<svg {...common}><path d="M2.5 4l1.5 1.5L6.5 3M2.5 8.5 4 10l2.5-2.5M2.5 13 4 14.5 6.5 12" /><path d="M8.5 4H14M8.5 8.5H14M8.5 13H14" /></svg>);
    case "wallet":
      return (<svg {...common}><rect x="1.5" y="4" width="13" height="9" rx="1.5" /><path d="M1.5 7h13" /><circle cx="11.5" cy="10.5" r="0.6" fill="currentColor" /></svg>);
    case "tools":
      return (<svg {...common}><path d="M2.5 5h9M2.5 8h9M2.5 11h9" /><circle cx="11.5" cy="5" r="1.6" /><circle cx="4.5" cy="8" r="1.6" /><circle cx="11.5" cy="11" r="1.6" /></svg>);
    case "connectors":
      return (<svg {...common}><path d="M6.5 9.5l-1 1a2.8 2.8 0 0 0 4 4l1-1M9.5 6.5l1-1a2.8 2.8 0 0 0-4-4l-1 1" /></svg>);
    case "settings":
      return (<svg {...common}><circle cx="8" cy="8" r="2.2" /><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" /></svg>);
  }
}

const NAV_GROUPS: Array<{ heading: string | null; items: Array<{ id: ViewId; label: string }> }> = [
  { heading: null, items: [{ id: "chat", label: "Chat" }, { id: "computer", label: "Computer" }] },
  { heading: "Organize", items: [{ id: "memory", label: "Memory" }, { id: "routines", label: "Routines" }, { id: "tasks", label: "Tasks" }] },
  { heading: "Connect", items: [{ id: "wallet", label: "Wallet" }, { id: "tools", label: "Tools" }, { id: "connectors", label: "Connectors" }] },
];

export function App() {
  const agent = useAgent();
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatQuery, setChatQuery] = useState("");
  const searchHits = chatQuery.trim() ? agent.searchHistory(chatQuery) : [];
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    typeof localStorage !== "undefined" && localStorage.getItem("polyagent-theme") === "light" ? "light" : "dark",
  );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("polyagent-theme", theme);
    } catch {
      // Private mode or no storage: the theme just does not stick.
    }
  }, [theme]);
  if (agent.booting || !agent.bootSettled) return <div className="boot">Opening your local database…</div>;
  if (agent.bootError) {
    return (
      <div className="boot">
        <p>{agent.bootError}</p>
        <button className="primary" type="button" onClick={() => window.location.reload()}>Try again</button>
      </div>
    );
  }
  // First run: no API key saved and no hosted sign-in yet.
  const needsSetup =
    !agent.setupDone && !agent.hasSession && agent.keyStatus[agent.provider.keyAccount] !== true;
  if (needsSetup) return <Setup />;
  const go = (view: ViewId) => {
    agent.setView(view);
    setMenuOpen(false);
  };
  return (
    <div className="app">
      <div className="mobile-bar">
        <button className="ghost menu-btn" type="button" aria-label="Menu" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
          <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M2.5 4.5h13M2.5 9h13M2.5 13.5h13" />
          </svg>
          Menu
        </button>
        <span className="mobile-title">Polyagent</span>
      </div>
      <aside className={menuOpen ? "sidebar open" : "sidebar"}>
        <div className="brand">
          <div className="mark"><img src="/mascot-avatar.webp?v=2" alt="" width={44} height={44} style={{ borderRadius: "50%" }} /></div>
          <div>
            <h1>Polyagent</h1>
            <p>Live on Arbitrum and Robinhood Chain</p>
          </div>
        </div>
        <nav className="nav">
          {NAV_GROUPS.map((group) => (
            <div className="nav-group" key={group.heading ?? "main"}>
              {group.heading && <div className="nav-section">{group.heading}</div>}
              {group.items.map((item) => (
                <button key={item.id} className={agent.view === item.id ? "active" : ""} type="button" onClick={() => go(item.id)}>
                  <span className="nav-label"><NavIcon id={item.id} />{item.label}</span>
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="conv-head">
          <span>Projects</span>
          <button className="icon-btn" type="button" onClick={agent.createProject}>New</button>
        </div>
        <div className="projects">
          <button className={agent.projectFilter === "all" ? "active" : ""} type="button" onClick={() => agent.setProjectFilter("all")}>All chats</button>
          <button className={agent.projectFilter === "none" ? "active" : ""} type="button" onClick={() => agent.setProjectFilter("none")}>No project</button>
          {agent.projects.map((project) => (
            <button key={project.id} className={agent.projectFilter === project.id ? "active" : ""} type="button" onClick={() => agent.setProjectFilter(project.id)}>
              <span>{project.name}</span>
            </button>
          ))}
        </div>
        <div className="conv-head">
          <span>Chats</span>
          <button className="icon-btn" type="button" onClick={agent.newChat}>New</button>
        </div>
        <input
          className="side-search"
          value={chatQuery}
          onChange={(event) => setChatQuery(event.target.value)}
          placeholder="Search chats"
          aria-label="Search chats"
        />
        <div className="conv">
          {chatQuery.trim() ? (
            searchHits.length === 0 ? (
              <p className="side-note">No chats match that search.</p>
            ) : (
              searchHits.map((hit) => (
                <button key={hit.messageId} type="button" className="hit" onClick={() => { agent.openConversation(hit.conversationId); setChatQuery(""); }}>
                  <span>{hit.title}</span>
                  <span className="side-snippet">{hit.snippet}</span>
                </button>
              ))
            )
          ) : (
            agent.conversations.filter((conversation) => {
              if (agent.projectFilter === "all") return true;
              if (agent.projectFilter === "none") return !conversation.projectId;
              return conversation.projectId === agent.projectFilter;
            }).map((conversation) => (
              <button key={conversation.id} className={conversation.id === agent.activeId ? "active" : ""} type="button" onClick={() => agent.openConversation(conversation.id)}>
                <span>{conversation.title}</span>
                <span className="icon-btn" onClick={(event) => { event.stopPropagation(); agent.deleteConversation(conversation.id); }}>×</span>
              </button>
            ))
          )}
        </div>
        <div className="side-foot">
          <button className={agent.view === "settings" ? "active" : ""} type="button" onClick={() => go("settings")}>
            <span className="nav-label"><NavIcon id="settings" />Settings</span>
          </button>
          <button className="ghost theme-btn" type="button" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            {theme === "dark" ? "Light theme" : "Dark theme"}
          </button>
          <div className="version">Poly {APP_VERSION}</div>
        </div>
      </aside>
      <main className="main">
        {agent.preview && <div className="banner quiet">Browser preview. Keys stay in this tab’s memory. The installed app keeps them in the OS keychain and can run stdio tools, the tray, and the cloud computer.</div>}
        {agent.error && (
          <div className="banner">
            <span>{agent.error}</span>
            <button className="ghost small" type="button" disabled={agent.busy} onClick={() => { agent.clearError(); void agent.retryLast(); }}>Retry</button>
            <button className="banner-x" type="button" aria-label="Dismiss" onClick={agent.clearError}>×</button>
          </div>
        )}
        {agent.view === "chat" && <Chat />}
        {agent.view === "computer" && <Computer />}
        {agent.view === "memory" && <Memory />}
        {agent.view === "routines" && <Routines />}
        {agent.view === "tasks" && <Tasks />}
        {agent.view === "wallet" && <Wallet />}
        {agent.view === "tools" && <Tools />}
        {agent.view === "connectors" && <Connectors />}
        {agent.view === "settings" && <Settings />}
      </main>
      <Confetti token={agent.burst} />
      {agent.pending && (
        <ApprovalDialog
          decision={agent.pending.decision}
          name={agent.pending.name}
          args={agent.pending.args}
          wallet={
            agent.walletView?.policy
              ? { dailyCap: agent.walletView.policy.dailyCap, dailySpent: agent.walletView.policy.dailySpent }
              : undefined
          }
          onApprove={agent.pending.approve}
          onDeny={agent.pending.deny}
        />
      )}
    </div>
  );
}

/**
 * First run: one screen, two big choices, one button. Pick how chats are
 * paid for — Poly credits (sign in, top up) or your own API key — then
 * start chatting. Everything here can change later in Settings.
 */
function Setup() {
  const agent = useAgent();
  const provider = agent.provider;
  const [choice, setChoice] = useState<"credits" | "key" | null>(null);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [key, setKey] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const signedIn = Boolean(agent.accountEmail);
  const hasKey = agent.keyStatus[provider.keyAccount] === true;
  return (
    <div className="setup">
      <div className="setup-card">
        <Mascot mood="idle" />
        <h2>Welcome to Polyagent</h2>
        <p>Pick how chats are paid for. You can change this later in Settings.</p>
        <p>{MORNING_CHECKIN_DESCRIPTION} {MORNING_CHECKIN_RUNS_WHILE_NOTE} You can pause or delete it anytime in Routines.</p>
        <div className="cards">
          <button className={choice === "credits" ? "card on" : "card"} type="button" onClick={() => setChoice("credits")}>
            <strong>Use Poly credits</strong>
            <span>Sign in with a crypto wallet or email, then top up. No API key needed.</span>
          </button>
          <button className={choice === "key" ? "card on" : "card"} type="button" onClick={() => setChoice("key")}>
            <strong>Use my own key</strong>
            <span>Paste your {provider.label} key. It stays in this computer’s keychain.</span>
          </button>
        </div>
        {choice === "credits" && (
          <div className="panel setup-panel">
            {signedIn ? (
              <>
                <p className="ok">Signed in as {agent.accountEmail}.</p>
                <div className="row">
                  <button className="ghost" type="button" onClick={() => void agent.openTopUp()}>Top up credits</button>
                </div>
              </>
            ) : (
              <>
                <div className="row">
                  <a className="primary" href="https://polyagent.cloud/desktop-signin" target="_blank" rel="noreferrer">Connect wallet to sign in</a>
                </div>
                <p>Opens polyagent.cloud — connect your crypto wallet (or use email there), then paste the account ID and code it shows below. No emailed code needed.</p>
                <label className="field">Account ID or email (from the web page)
                  <input value={email} autoComplete="off" onChange={(event) => setEmail(event.target.value)} placeholder="Shown on polyagent.cloud/desktop-signin" />
                </label>
                <label className="field">Code
                  <input value={code} autoComplete="off" onChange={(event) => setCode(event.target.value)} placeholder="XXXX-XXXX" />
                </label>
                <div className="row">
                  <button className="primary" type="button" onClick={() => void agent.verifySignIn(email, code).then((err) => setNote(err))}>Sign in</button>
                </div>
              </>
            )}
            {(note ?? agent.syncNote) && <p>{note ?? agent.syncNote}</p>}
          </div>
        )}
        {choice === "key" && (
          <div className="panel setup-panel">
            <label className="field">{provider.label} API key
              <input type="password" value={key} autoComplete="off" onChange={(event) => setKey(event.target.value)} placeholder="Paste once. It is not shown again." />
            </label>
            <div className="row">
              <button className="primary" type="button" onClick={() => {
                void agent.saveKey(provider.keyAccount, key).then(() => { setKey(""); setKeyError(null); }).catch((err: Error) => setKeyError(err.message));
              }}>Save key</button>
              {provider.keyUrl && <a href={provider.keyUrl} target="_blank" rel="noreferrer">Get a {provider.label} key</a>}
            </div>
            {hasKey && <p className="ok">Key saved in the keychain.</p>}
            {keyError && <p className="error">{keyError}</p>}
          </div>
        )}
        <button className="primary setup-start" type="button" onClick={() => { agent.completeSetup(); agent.setView("chat"); }}>Start chatting</button>
      </div>
    </div>
  );
}

function Chat() {
  const agent = useAgent();
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [documents, setDocuments] = useState<FileAttachment[]>([]);
  const [research, setResearch] = useState(false);
  const [draw, setDraw] = useState(false);
  const [handsFree, setHandsFree] = useState(false);
  const [holding, setHolding] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showUsage, setShowUsage] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const micStartRef = useRef<number | null>(null);
  const xai = agent.provider.id === "xai";
  const historyUsage = usageOf(agent.messages);
  let lastAssistantIndex = -1;
  for (let index = agent.messages.length - 1; index >= 0; index -= 1) {
    if (agent.messages[index].role === "assistant") {
      lastAssistantIndex = index;
      break;
    }
  }
  // Chat is sendable with a BYO key, or in hosted mode (signed in, no
  // key). Research and Hands-free need a BYO key: research runs
  // against xAI directly and the realtime voice socket needs a client
  // secret minted from a key. Draw, Hold to talk, and Speak also run
  // hosted — metered through Poly credits — and say so plainly when
  // their price is not configured instead of failing silently.
  const canChat = agent.keyStatus[agent.provider.keyAccount] === true || agent.hostedMode;
  // Modes that need a BYO xAI key stay visible but say why they are off,
  // instead of silently disabling with no explanation.
  const modeReason = agent.hostedMode
    ? "Research and hands-free need your own xAI key — add it in Settings. Draw, hold-to-talk, and read-aloud run on Poly credits."
    : !xai
      ? "Research, drawing, and voice need the xAI provider — pick xAI in Settings."
      : null;
  const chatReason = !canChat ? "To chat, sign in with Poly credits or add an API key in Settings." : null;
  // A message the proxy refused for low balance comes back to the
  // composer so the person can send the same draft again after topping up.
  const blockedDraft = agent.blockedDraft;
  useEffect(() => {
    if (blockedDraft == null) return;
    setText(blockedDraft);
    agent.clearBlockedDraft();
  }, [blockedDraft, agent]);
  async function addFiles(files: File[]) {
    const next = [...attachments];
    let error: string | null = null;
    for (const file of files) {
      if (next.length >= MAX_IMAGES) {
        error = "You can attach up to 4 images.";
        break;
      }
      try {
        next.push(await attachmentFromBlob(file));
      } catch (err) {
        error = err instanceof Error ? err.message : "Could not read that image.";
      }
    }
    setAttachments(next);
    setAttachError(error);
  }
  async function addDocuments(files: File[]) {
    const next = [...documents];
    let error: string | null = null;
    for (const file of files) {
      if (next.length >= MAX_FILES) {
        error = "You can attach up to 4 files.";
        break;
      }
      try {
        next.push(await attachmentFromDocument(file));
      } catch (err) {
        error = err instanceof Error ? err.message : "Could not read that file.";
      }
    }
    setDocuments(next);
    setAttachError(error);
  }
  function submit() {
    if (agent.busy) return;
    if (!canChat) {
      setAttachError("Sign in with Poly credits or add an API key in Settings, then press Send again. Your message is still here.");
      agent.setView("settings");
      return;
    }
    const next = text;
    const images = attachments;
    const files = documents;
    if (!next.trim() && images.length === 0 && files.length === 0) return;
    if (draw && !next.trim()) return;
    setText("");
    setAttachments([]);
    setDocuments([]);
    setAttachError(null);
    // "draw me X" in plain chat is a draw in hosted mode too — the
    // proxy bills one image through Poly credits.
    const drawNow = draw || (agent.hostedMode && isDrawRequest(next));
    void agent.send(next, { images, files, research: research && !drawNow, draw: drawNow });
  }
  async function holdMic(down: boolean) {
    if (!down) {
      recorderRef.current?.stop();
      setHolding(false);
      return;
    }
    if (agent.busy || holding) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(agent.settings.micDeviceId) });
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size) chunks.push(event.data);
      };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
        // How long the person spoke — the server measures the audio
        // itself and bills ceiled minutes of the verified length
        // (see lib/credits/voice-image.ts); this is only the claim
        // it checks against.
        const startedAt = micStartRef.current;
        micStartRef.current = null;
        const durationSeconds = startedAt == null ? undefined : Math.max(1, (Date.now() - startedAt) / 1000);
        void agent.transcribe(blob, durationSeconds).then((text) => agent.send(text)).catch((err: Error) => setAttachError(err.message));
      };
      recorder.start();
      micStartRef.current = Date.now();
      recorderRef.current = recorder;
      setHolding(true);
      setAttachError(null);
    } catch (err) {
      setAttachError(err instanceof Error ? err.message : "The microphone is unavailable.");
    }
  }
  return (
    <>
      <header className="topbar">
        <div>
          <h2>{agent.conversations.find((item) => item.id === agent.activeId)?.title ?? "New chat"}</h2>
          <div className="sub">
            <select
              className="inline-select"
              aria-label="Model"
              value={agent.modelLabel}
              onChange={(event) => {
                const value = event.target.value;
                if (agent.activeId) agent.setConversationModel(agent.activeId, value);
                else agent.updateSettings({ model: value });
              }}
            >
              {agent.modelOptions.map((model) => <option key={model} value={model}>{model}</option>)}
              {!agent.modelOptions.includes(agent.modelLabel) && <option value={agent.modelLabel}>{agent.modelLabel}</option>}
            </select>
            {agent.hostedMode && (
              <>
                <span>Poly credits: {agent.creditBalanceCents == null ? "…" : formatCreditBalance(agent.creditBalanceCents)} left</span>
                <button className="ghost small" type="button" onClick={() => void agent.openTopUp()}>Top up</button>
              </>
            )}
            {agent.activeId && (
              <select
                className="inline-select"
                aria-label="Project"
                value={agent.conversations.find((item) => item.id === agent.activeId)?.projectId ?? ""}
                onChange={(event) => agent.moveConversation(agent.activeId!, event.target.value || null)}
              >
                <option value="">No project</option>
                {agent.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
            )}
          </div>
        </div>
        <button className="ghost" type="button" aria-expanded={showUsage} onClick={() => setShowUsage((value) => !value)}>Usage</button>
      </header>
      <WalletStrip />
      {showUsage && (
        <div className="usage-panel">
          <span className="pill">This reply: <b>{agent.taskUsage.promptTokens + agent.taskUsage.completionTokens}</b> tokens</span>
          <span className="pill">This chat: <b>{historyUsage.promptTokens + historyUsage.completionTokens}</b> tokens</span>
          {agent.costLabel && <span className="pill">Cost so far: <b>{agent.costLabel}</b></span>}
          {agent.lastReplyCostCents != null && <span className="pill">Last reply: <b>{formatUsd(agent.lastReplyCostCents / 100)}</b> in Poly credits</span>}
          {agent.contextInfo && (agent.contextInfo.dropped > 0 || agent.contextInfo.total >= CONTEXT_WARN_MESSAGES) && (
            <span className="pill">Context: <b>{agent.contextInfo.sent}</b> of the last {CONTEXT_MAX_MESSAGES} messages sent{agent.contextInfo.dropped > 0 ? ` · ${agent.contextInfo.dropped} older summarized` : ""}</span>
          )}
          {agent.fallbackNote && <span className="pill">{agent.fallbackNote}</span>}
        </div>
      )}
      <div className="stage">
        {agent.messages.length === 0 && !agent.draft && (
          <div className="empty">
            <Mascot mood="idle" />
            <h3>Hey. What should we do?</h3>
            <p>I can browse Polypad, search the web and X, keep notes, and run a computer. I will ask before I send, post, spend, or sign.</p>
            <div className="cards">
              <button className="card" type="button" onClick={() => agent.setView("connectors")}><strong>Connect other apps</strong><span>Link Gmail, Slack, GitHub, and more.</span></button>
              <button className="card" type="button" onClick={() => agent.setView("computer")}><strong>Your own computer in the cloud</strong><span>A private computer that runs your errands.</span></button>
              <button className="card" type="button" onClick={() => agent.setView("memory")}><strong>Notes stay on this computer</strong><span>Save notes Polyagent remembers.</span></button>
              <button className="card" type="button" onClick={() => agent.setView("wallet")}><strong>Your wallet — read-only for now</strong><span>Check a balance. Sending is off.</span></button>
            </div>
          </div>
        )}
        {agent.messages.map((message, index) => (
          <article key={message.id} className={message.role === "user" ? "msg user" : "msg"}>
            <div className="who who-row">
              {message.role === "assistant" && <Mascot size={34} />}
              <span>{message.role === "tool" ? "Tool" : message.role === "user" ? "You" : "Polyagent"}</span>
            </div>
            {message.role === "tool" ? <ToolBody content={message.content} /> : (
              <>
                {message.files && message.files.length > 0 && <FileChips files={message.files} />}
                {message.images && message.images.length > 0 && <Thumbnails images={message.images} />}
                {message.research && message.research.length > 0 && <ResearchList steps={message.research} />}
                {message.generatedImages && message.generatedImages.length > 0 && <GeneratedImages images={message.generatedImages} />}
                {message.content ? <Markdown text={message.content} /> : null}
                {message.role === "assistant" && message.content.trim() && (
                  <>
                    <button className="ghost speak" type="button" onClick={() => void agent.speak(message.id, message.content).catch((err: Error) => setAttachError(err.message))}>
                      {agent.speakingId === message.id ? "Stop" : "Speak"}
                    </button>
                    {index === lastAssistantIndex && (
                      <button className="ghost speak" type="button" disabled={agent.busy} onClick={() => void agent.regenerateLast()}>Regenerate</button>
                    )}
                  </>
                )}
                {message.stopped && <div className="stopped">Stopped</div>}
                {message.citations && message.citations.length > 0 && <Sources citations={message.citations} />}
              </>
            )}
          </article>
        ))}
        {agent.draft && (
          <article className="msg">
            <div className="who who-row"><Mascot mood="think" size={34} /><span>Polyagent</span></div>
            <Markdown text={agent.draft} />
          </article>
        )}
        {handsFree && (
          <VoicePanel
            voice={agent.settings.voiceId}
            micDeviceId={agent.settings.micDeviceId}
            instructions="You are Polyagent, a personal agent on the user's computer. Be brief. Tools that change data, spend, send, or sign wait until the user approves them. If they deny one, do not retry it."
            tools={agent.tools.map((tool) => ({ name: tool.publicName, description: tool.description, parameters: tool.inputSchema }))}
            webSearch={agent.settings.webSearch}
            mint={agent.mintVoiceSecret}
            answerTool={agent.answerVoiceTool}
            onLine={agent.appendVoiceLine}
            onClose={() => setHandsFree(false)}
          />
        )}
        {agent.busy && !agent.draft && (
          <div className="thinking">
            <Mascot mood="think" size={48} />
            <span>{draw ? "Drawing…" : research ? "Researching…" : "Thinking…"}</span>
          </div>
        )}
      </div>
      <div
        className={dragOver ? "composer drag-over" : "composer"}
        onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          const dropped = [...event.dataTransfer.files];
          if (!dropped.length) return;
          const images = dropped.filter((file) => file.type.startsWith("image/"));
          const docs = dropped.filter((file) => !file.type.startsWith("image/"));
          if (images.length) void addFiles(images);
          if (docs.length) void addDocuments(docs);
        }}
      >
        <div className="modes">
          <button type="button" className={research ? "mode on" : "mode"} aria-pressed={research} disabled={!xai || agent.busy || agent.hostedMode} onClick={() => { setResearch((value) => !value); setDraw(false); }}>Research</button>
          <button type="button" className={draw ? "mode on" : "mode"} aria-pressed={draw} disabled={!xai || agent.busy} onClick={() => { setDraw((value) => !value); setResearch(false); }}>Draw</button>
          <button type="button" className={handsFree ? "mode on" : "mode"} aria-pressed={handsFree} disabled={!xai || agent.busy || agent.hostedMode} onClick={() => setHandsFree((value) => !value)}>Hands-free</button>
          <button
            type="button"
            className="mode"
            disabled={!text.trim() || agent.busy || !canChat}
            onClick={() => {
              const err = agent.startBackground(text.trim());
              if (err) {
                setAttachError(err);
                setNotice(null);
              } else {
                setNotice("Running in the background. Open Tasks to watch it.");
                setAttachError(null);
                setText("");
              }
            }}
          >Background</button>
          <button
            type="button"
            className={holding ? "mode on" : "mode"}
            disabled={!xai || agent.busy || handsFree}
            onPointerDown={() => void holdMic(true)}
            onPointerUp={() => holdMic(false)}
            onPointerLeave={() => { if (holding) holdMic(false); }}
          >{holding ? "Listening" : "Hold to talk"}</button>
        </div>
        {/* Polypad actions in plain words: one tap fills the composer
            with an example request — pay an agent, check an agent, find
            a fund, look up a token, see the paid jobs. Nothing runs
            until the user sends it; payments still wait for approval. */}
        <div className="modes" aria-label="Polypad actions">
          {POLYPAD_QUICK_ACTIONS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className="mode"
              disabled={agent.busy || !canChat}
              title={chip.example}
              onClick={() => setText(chip.example)}
            >
              {chip.label}
            </button>
          ))}
        </div>
        {modeReason && <p className="mode-note">{modeReason}</p>}
        {chatReason && <p className="mode-note">{chatReason}</p>}
        {documents.length > 0 && (
          <div className="chips">
            {documents.map((file, index) => (
              <span className="chip" key={`${file.name}-${index}`}>
                {file.name}
                <button type="button" aria-label={`Remove ${file.name}`} onClick={() => setDocuments(documents.filter((_, item) => item !== index))}>×</button>
              </span>
            ))}
          </div>
        )}
        {attachments.length > 0 && (
          <div className="thumbs">
            {attachments.map((image, index) => (
              <div className="thumb" key={`${image.dataUrl.slice(0, 48)}-${index}`}>
                <img src={image.dataUrl} alt="" />
                <button type="button" aria-label="Remove image" onClick={() => setAttachments(attachments.filter((_, item) => item !== index))}>×</button>
              </div>
            ))}
          </div>
        )}
        <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <textarea
            value={text}
            placeholder={composerPlaceholder(agent.keyStatus[agent.provider.keyAccount] === true, agent.provider.label, draw, research, agent.hostedMode)}
            onChange={(event) => setText(event.target.value)}
            onPaste={(event) => {
              const files = filesFromClipboard(event.clipboardData);
              if (!files.length) return;
              event.preventDefault();
              void addFiles(files);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <div className="composer-actions">
            <button className="ghost" type="button" onClick={() => fileRef.current?.click()} disabled={agent.busy}>Image</button>
            <button className="ghost" type="button" onClick={() => docRef.current?.click()} disabled={agent.busy || draw}>File</button>
            {agent.busy ? (
              <button className="stop" type="button" onClick={agent.stop}>Stop</button>
            ) : (
              <button className="primary" type="submit" disabled={(!text.trim() && attachments.length === 0 && documents.length === 0) || (draw && !text.trim())}>{draw ? "Draw" : "Send"}</button>
            )}
          </div>
        </form>
        {notice && <p className="notice">{notice}</p>}
        {attachError && <p className="error">{attachError}</p>}
        <div className="hint">Enter to send. Shift+Enter for a new line. Drop images or files here to attach them.</div>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          hidden
          onChange={(event) => {
            const files = event.target.files ? [...event.target.files] : [];
            event.target.value = "";
            if (files.length) void addFiles(files);
          }}
        />
        <input
          ref={docRef}
          type="file"
          accept=".txt,.md,.markdown,.csv,.tsv,.json,.pdf,.docx,text/plain,text/markdown,text/csv,application/pdf,application/json"
          multiple
          hidden
          onChange={(event) => {
            const files = event.target.files ? [...event.target.files] : [];
            event.target.value = "";
            if (files.length) void addDocuments(files);
          }}
        />
      </div>
    </>
  );
}

function FileChips({ files }: { files: FileAttachment[] }) {
  return (
    <div className="chips">
      {files.map((file) => (
        <span className="chip" key={`${file.name}-${file.bytes}`}>{file.name}</span>
      ))}
    </div>
  );
}

function ResearchList({ steps, live = false }: { steps: ResearchStep[]; live?: boolean }) {
  return (
    <ol className={live ? "research live" : "research"}>
      {steps.map((step, index) => (
        <li key={`${step.source}-${step.title}-${index}`} className={step.status}>
          <span>{step.status === "done" ? "Done" : step.status === "running" ? "Now" : "Next"}</span>
          {step.title}
        </li>
      ))}
    </ol>
  );
}

function GeneratedImages({ images }: { images: ImageAttachment[] }) {
  return (
    <div className="generated">
      {images.map((image, index) => (
        <figure key={`${image.dataUrl.slice(0, 32)}-${index}`}>
          <img src={image.dataUrl} alt="Generated" />
          <a href={image.dataUrl} download={`polyagent-${index + 1}.${image.mediaType === "image/png" ? "png" : image.mediaType === "image/webp" ? "webp" : "jpg"}`}>Save</a>
        </figure>
      ))}
    </div>
  );
}

function ToolBody({ content }: { content: string }) {
  const result = parseCodeResult(content);
  if (!result) return <div className="tool">{content}</div>;
  return (
    <div className="code-result">
      <div className="who">{result.language} · exit {result.exitCode}</div>
      {result.stdout && <pre>{result.stdout}</pre>}
      {result.stderr && <pre className="stderr">{result.stderr}</pre>}
      {result.files.length > 0 && (
        <div className="generated">
          {result.files.map((file) => file.dataUrl ? (
            <figure key={file.name}>
              <img src={file.dataUrl} alt={file.name} />
              <a href={file.dataUrl} download={file.name}>Save {file.name}</a>
            </figure>
          ) : (
            <div key={file.name} className="file-out">
              <strong>{file.name}</strong>
              <pre>{file.text}</pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Thumbnails({ images }: { images: ImageAttachment[] }) {
  return (
    <div className="thumbs">
      {images.map((image, index) => (
        <div className="thumb" key={`${image.dataUrl.slice(0, 32)}-${index}`}>
          <img src={image.dataUrl} alt="Attached image" />
        </div>
      ))}
    </div>
  );
}

function sourceLabel(citation: Citation): string {
  const title = citation.title.trim();
  if (title && !/^\d+$/.test(title)) return title;
  try {
    const url = new URL(citation.url);
    const path = url.pathname === "/" ? "" : url.pathname;
    return `${url.host}${path}`;
  } catch {
    return citation.url;
  }
}

function Sources({ citations }: { citations: Citation[] }) {
  return (
    <details className="sources">
      <summary>{citations.length === 1 ? "1 source" : `${citations.length} sources`}</summary>
      <ul>
        {citations.map((citation) => (
          <li key={citation.url}>
            <a href={citation.url} target="_blank" rel="noreferrer">{sourceLabel(citation)}</a>
          </li>
        ))}
      </ul>
    </details>
  );
}

function MicPicker({ deviceId, onChange }: { deviceId: string; onChange: (id: string) => void }) {
  const [devices, setDevices] = useState<Array<{ deviceId: string; label: string }>>([]);
  const [micError, setMicError] = useState<string | null>(null);
  async function allow() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(deviceId) });
      stream.getTracks().forEach((track) => track.stop());
      const listed = await navigator.mediaDevices.enumerateDevices();
      setDevices(listed.filter((device) => device.kind === "audioinput").map((device) => ({
        deviceId: device.deviceId,
        label: device.label || "Microphone",
      })));
      setMicError(null);
    } catch (err) {
      setMicError(err instanceof Error ? err.message : "The microphone is unavailable.");
    }
  }
  return (
    <>
      <div className="row">
        <button className="ghost" type="button" onClick={() => void allow()}>Allow microphone</button>
        <label className="field">Microphone
          <select value={deviceId} onChange={(event) => onChange(event.target.value)}>
            <option value="">System default</option>
            {devices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
          </select>
        </label>
      </div>
      {micError && <p className="error">{micError}</p>}
    </>
  );
}

function composerPlaceholder(hasKey: boolean, providerLabel: string, draw: boolean, research: boolean, hosted = false): string {
  const mode = draw ? "Describe an image" : research ? "What should I research?" : "Message Polyagent";
  if (hasKey) return mode;
  if (hosted) return `${mode} · Poly credits`;
  return `${mode}. Add a ${providerLabel} API key in Settings`;
}

function filesFromClipboard(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = [];
  for (const item of data.items) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}

function Computer() {
  const agent = useAgent();
  const [command, setCommand] = useState("pwd");
  const [output, setOutput] = useState("");
  const status = agent.computerStatus;
  return (
    <div className="stage">
      <div className="panel">
        <h3>Your own computer in the cloud</h3>
        <p>A private computer that runs in the cloud for this install. It stays off until you start it, and it only does what you ask.</p>
        <p className={status.status === "error" ? "error" : ""}>
          {status.status === "running" ? "Running" : status.message}
        </p>
        <div className="row">
          <button className="primary" type="button" onClick={() => void agent.startComputer()}>Start</button>
          <button className="ghost" type="button" onClick={() => void agent.stopComputer()}>Stop</button>
          <button className="ghost" type="button" onClick={() => void agent.refreshComputer()}>Refresh</button>
        </div>
      </div>
      {status.status === "running" && status.liveViewUrl && (
        <div className="panel">
          <h3>Live view</h3>
          <iframe className="live" title="Cloud computer" src={status.liveViewUrl} />
        </div>
      )}
      <div className="panel">
        <h3>Run a command</h3>
        <p>Type a command, or try one of these:</p>
        <div className="row">
          <button className="ghost" type="button" onClick={() => setCommand("ls")}>List files</button>
          <button className="ghost" type="button" onClick={() => setCommand("pwd")}>Show where I am</button>
        </div>
        <form className="row" onSubmit={(event) => { event.preventDefault(); void agent.computerShell(command).then(setOutput); }}>
          <input value={command} onChange={(event) => setCommand(event.target.value)} aria-label="Command" />
          <button className="primary" type="submit">Run</button>
        </form>
        {output && <pre className="tool">{output}</pre>}
      </div>
      {agent.screenshot && (
        <div className="panel">
          <h3>Latest screenshot</h3>
          <img className="shot" alt="Cloud computer screenshot" src={`data:image/png;base64,${agent.screenshot}`} />
        </div>
      )}
    </div>
  );
}

function Tasks() {
  const agent = useAgent();
  const project = agent.projects.find((item) => item.id === agent.projectFilter) ?? null;
  const [name, setName] = useState(project?.name ?? "");
  const [instructions, setInstructions] = useState(project?.instructions ?? "");
  const [shownProject, setShownProject] = useState(project?.id ?? "");
  if ((project?.id ?? "") !== shownProject) {
    setShownProject(project?.id ?? "");
    setName(project?.name ?? "");
    setInstructions(project?.instructions ?? "");
  }
  const [taskName, setTaskName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [schedule, setSchedule] = useState<"background" | "once" | SchedulePattern | "custom">("daily");
  const [time, setTime] = useState("08:00");
  const [customCron, setCustomCron] = useState("0 8 * * *");
  const [runAt, setRunAt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const taskNameRef = useRef<HTMLInputElement>(null);
  const projectId = project?.id ?? null;
  return (
    <div className="stage">
      <div className="panel">
        <h3>{project ? project.name : "Projects"}</h3>
        {project ? (
          <>
            <p>Instructions and pinned files are added to every chat in this project. Notes saved from those chats stay in the project.</p>
            <label className="field">Name<input value={name} onChange={(event) => setName(event.target.value)} /></label>
            <label className="field">Instructions<textarea value={instructions} onChange={(event) => setInstructions(event.target.value)} /></label>
            {projectError && <p className="error">{projectError}</p>}
            <div className="row">
              <button className="primary" type="button" onClick={() => setProjectError(agent.saveProject(project.id, { name, instructions }))}>Save project</button>
              <button className="ghost" type="button" onClick={() => fileRef.current?.click()}>Pin file</button>
              <button className="danger" type="button" onClick={() => agent.deleteProject(project.id)}>Delete project</button>
            </div>
            <input
              ref={fileRef}
              type="file"
              hidden
              accept=".txt,.md,.markdown,.csv,.tsv,.json,.pdf,.docx,text/plain,text/markdown,text/csv,application/pdf,application/json"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (!file) return;
                void attachmentFromDocument(file).then((doc) => {
                  setProjectError(agent.pinProjectFile(project.id, { name: doc.name, text: doc.text, bytes: doc.bytes }));
                }).catch((err: Error) => setProjectError(err.message));
              }}
            />
            <div className="list">
              {agent.projectFiles.map((file) => (
                <div className="item" key={file.id}>
                  <div>
                    <strong>{file.name}</strong>
                    <div className="mono">{file.bytes} bytes</div>
                  </div>
                  <button className="danger" type="button" onClick={() => agent.unpinProjectFile(file.id)}>Remove</button>
                </div>
              ))}
              {agent.projectFiles.length === 0 && <p>No pinned files.</p>}
            </div>
          </>
        ) : (
          <p>Select a project in the sidebar to edit its instructions and pinned files. New project starts a blank one.</p>
        )}
      </div>
      <div className="panel">
        <h3>Task</h3>
        <p>Run a prompt in the background, once at a time, or on a schedule. Schedules run while Polyagent is open or in the tray. Tool calls still wait for approval. A cloud runner can claim the same rows later; this app only runs local tasks.</p>
        <label className="field">Name<input ref={taskNameRef} value={taskName} onChange={(event) => setTaskName(event.target.value)} /></label>
        <label className="field">When
          <select value={schedule} onChange={(event) => setSchedule(event.target.value as "background" | "once" | SchedulePattern | "custom")}>
            <option value="background">Now, in the background</option>
            <option value="once">Once, on a date</option>
            <option value="daily">Every day</option>
            <option value="weekdays">Weekdays</option>
            <option value="weekends">Weekends</option>
            <option value="custom">Custom schedule</option>
          </select>
        </label>
        {(schedule === "daily" || schedule === "weekdays" || schedule === "weekends") && (
          <label className="field">At what time?<input type="time" value={time} onChange={(event) => setTime(event.target.value)} /></label>
        )}
        {schedule === "custom" && <label className="field">Schedule<input value={customCron} onChange={(event) => setCustomCron(event.target.value)} placeholder="0 8 * * *" /></label>}
        {schedule === "once" && <label className="field">Run at<input type="datetime-local" value={runAt} onChange={(event) => setRunAt(event.target.value)} /></label>}
        <label className="field">Prompt<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Every morning, summarize the news on topic Y." /></label>
        {formError && <p className="error">{formError}</p>}
        <button className="primary" type="button" onClick={() => {
          const at = runAt ? new Date(runAt).getTime() : null;
          if (schedule === "once" && (at == null || Number.isNaN(at))) {
            setFormError("Pick a time.");
            return;
          }
          const err = agent.saveTask({
            name: taskName,
            prompt,
            kind: schedule === "background" ? "background" : schedule === "once" ? "once" : "cron",
            cron: schedule === "custom" ? customCron : schedule === "daily" || schedule === "weekdays" || schedule === "weekends" ? buildCron(schedule, time) : undefined,
            runAt: at,
            projectId,
          });
          setFormError(err);
          if (!err) {
            setPrompt("");
            setTaskName("");
          }
        }}>Save task</button>
      </div>
      <div className="panel">
        <h3>Tasks</h3>
        {agent.tasks.map((task) => (
          <div className="item" key={task.id}>
            <div>
              <strong>{task.name}</strong>
              <div>{describeTaskSchedule(task)} · {task.status}{task.enabled ? "" : " · paused"}</div>
              <div>{task.prompt}</div>
              {task.result && <div>{task.result.slice(0, 400)}</div>}
            </div>
            <div className="row">
              {task.conversationId && <button className="ghost" type="button" onClick={() => agent.openConversation(task.conversationId!)}>Open chat</button>}
              <button className="ghost" type="button" onClick={() => agent.setTaskEnabled(task.id, !task.enabled)}>{task.enabled ? "Pause" : "Resume"}</button>
              {(task.status === "running" || task.status === "waiting") ? (
                <button className="ghost" type="button" onClick={() => agent.cancelTask(task.id)}>Stop</button>
              ) : (
                <button className="ghost" type="button" onClick={() => agent.runTaskNow(task.id)}>Run now</button>
              )}
              <button className="danger" type="button" onClick={() => agent.deleteTask(task.id)}>Delete</button>
            </div>
          </div>
        ))}
        {agent.tasks.length === 0 && (
          <div>
            <p>No tasks yet — set one up above and it will run on its own.</p>
            <button className="ghost" type="button" onClick={() => taskNameRef.current?.focus()}>Add a task</button>
          </div>
        )}
      </div>
    </div>
  );
}

function Memory() {
  const agent = useAgent();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [projectId, setProjectId] = useState(agent.projectFilter !== "all" && agent.projectFilter !== "none" ? agent.projectFilter : "");
  const [editing, setEditing] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const shown = query.trim() ? agent.memories.filter((memory) => `${memory.title} ${memory.body}`.toLowerCase().includes(query.toLowerCase())) : agent.memories;
  return (
    <div className="stage">
      <div className="panel">
        <h3>{editing ? "Edit note" : "New note"}</h3>
        <p>Everything saved here is in the prompt and in this list. Nothing is hidden.</p>
        <label className="field">Title<input ref={titleRef} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="field">Project
          <select value={projectId} onChange={(event) => setProjectId(event.target.value)}>
            <option value="">Global</option>
            {agent.projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>
        <label className="field">Note<textarea value={body} onChange={(event) => setBody(event.target.value)} /></label>
        {formError && <p className="error">{formError}</p>}
        <div className="row">
          <button className="primary" type="button" onClick={() => {
            const err = agent.saveMemory({ id: editing ?? undefined, title, body, projectId: projectId || null });
            setFormError(err);
            if (err) return;
            setTitle(""); setBody(""); setProjectId(""); setEditing(null);
          }}>Save</button>
          {editing && <button className="ghost" type="button" onClick={() => { setEditing(null); setTitle(""); setBody(""); setProjectId(""); }}>Cancel</button>}
        </div>
      </div>
      <div className="panel">
        <label className="field">Search<input value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <div className="list">
          {shown.map((memory) => (
            <div className="item" key={memory.id}>
              <div>
                <strong>{memory.title}</strong>
                <div className="mono">{agent.projects.find((project) => project.id === memory.projectId)?.name ?? (memory.projectId ? "Removed project" : "Global")}</div>
                <div>{memory.body}</div>
              </div>
              <div className="row">
                <button className="ghost" type="button" onClick={() => { setEditing(memory.id); setTitle(memory.title); setBody(memory.body); setProjectId(memory.projectId ?? ""); }}>Edit</button>
                <button className="danger" type="button" onClick={() => agent.deleteMemory(memory.id)}>Delete</button>
              </div>
            </div>
          ))}
          {shown.length === 0 && (
            <div>
              <p>{query.trim() ? "No notes match that search." : "No notes yet — write your first note above."}</p>
              {!query.trim() && <button className="ghost" type="button" onClick={() => titleRef.current?.focus()}>Write a note</button>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Routines() {
  const agent = useAgent();
  const [name, setName] = useState("");
  const [pattern, setPattern] = useState<SchedulePattern | "custom">("weekdays");
  const [time, setTime] = useState("09:00");
  const [customCron, setCustomCron] = useState("0 9 * * 1-5");
  const [prompt, setPrompt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  return (
    <div className="stage">
      <div className="panel">
        <h3>Scheduled prompt</h3>
        <p>Runs on a schedule while Polyagent is open or sitting in the tray. They use the same approval dialog as chat.</p>
        <label className="field">Name<input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label className="field">When
          <select value={pattern} onChange={(event) => setPattern(event.target.value as SchedulePattern | "custom")}>
            <option value="daily">Every day</option>
            <option value="weekdays">Weekdays</option>
            <option value="weekends">Weekends</option>
            <option value="custom">Custom schedule</option>
          </select>
        </label>
        {pattern !== "custom" ? (
          <label className="field">At what time?<input type="time" value={time} onChange={(event) => setTime(event.target.value)} /></label>
        ) : (
          <label className="field">Schedule<input value={customCron} onChange={(event) => setCustomCron(event.target.value)} placeholder="0 9 * * 1-5" /></label>
        )}
        <label className="field">Prompt<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} /></label>
        {formError && <p className="error">{formError}</p>}
        <button className="primary" type="button" onClick={() => setFormError(agent.saveRoutine({ name, cron: pattern === "custom" ? customCron : buildCron(pattern, time), prompt }))}>Save routine</button>
      </div>
      <div className="panel">
        {agent.routines.map((routine) => (
          <div className="item" key={routine.id}>
            <div>
              <strong>{routine.name}</strong>
              <div>{describeCron(routine.cron)} · {routine.enabled ? "on" : "off"}</div>
              {isMorningCheckin(routine) && (
                <>
                  <div>{MORNING_CHECKIN_DESCRIPTION}</div>
                  <div>{MORNING_CHECKIN_RUNS_WHILE_NOTE}</div>
                </>
              )}
              <div>{routine.prompt}</div>
            </div>
            <div className="row">
              <button className="ghost" type="button" onClick={() => agent.setRoutineEnabled(routine.id, !routine.enabled)}>{routine.enabled ? "Pause" : "Resume"}</button>
              <button className="ghost" type="button" onClick={() => void agent.runRoutineNow(routine.id)}>Run now</button>
              <button className="danger" type="button" onClick={() => agent.deleteRoutine(routine.id)}>Delete</button>
            </div>
          </div>
        ))}
        {agent.routines.length === 0 && (
          <div>
            <p>No routines yet — add your first one above.</p>
            <button className="ghost" type="button" onClick={() => nameRef.current?.focus()}>Add a routine</button>
          </div>
        )}
      </div>
    </div>
  );
}

function Wallet() {
  const agent = useAgent();
  const [address, setAddress] = useState(agent.settings.agentWalletAddress);
  const [owner, setOwner] = useState("");
  const [salt, setSalt] = useState("0");
  const [view, setView] = useState<WalletView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="stage">
      <div className="panel">
        <h3>Agent wallet</h3>
        <p>An agent wallet on Arbitrum One. Reads use a public connection. Sending is off for now. Saving the address here also shows its balance and daily limit in the chat view.</p>
        <label className="field">Wallet address<input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="0x…" /></label>
        <button className="primary" type="button" disabled={busy} onClick={() => {
          setBusy(true);
          setNote(null);
          agent.updateSettings({ agentWalletAddress: address.trim() });
          void readWallet({ address, rpcUrl: agent.settings.arbitrumRpc }).then(setView).catch((error: Error) => setNote(error.message)).finally(() => setBusy(false));
        }}>Read wallet</button>
        {note && <p>{note}</p>}
        <details className="details">
          <summary>Advanced</summary>
          <p className="mono">Factory {AGENT_WALLET.factory}</p>
          <label className="field">Predict from owner + salt<input value={owner} onChange={(event) => setOwner(event.target.value)} placeholder="Owner 0x…" /></label>
          <label className="field">Salt<input value={salt} onChange={(event) => setSalt(event.target.value)} /></label>
          <button className="ghost" type="button" onClick={() => {
            setBusy(true);
            void predictWalletAddress({ owner, saltNonce: BigInt(salt || "0"), rpcUrl: agent.settings.arbitrumRpc })
              .then((predicted) => { setAddress(predicted); setNote(`Predicted ${predicted}. It may not be deployed yet.`); })
              .catch((error: Error) => setNote(error.message))
              .finally(() => setBusy(false));
          }}>Predict address</button>
        </details>
      </div>
      {view && (
        <div className="panel">
          <h3>{view.isPolypadWallet ? "Polypad wallet" : "Not a Polypad wallet"}</h3>
          <p>
            Balance: {view.ethBalance} ETH
            {view.capTokenBalance != null ? ` · $${Number(view.capTokenBalance).toFixed(2)} USDG` : ""}
            {view.policy ? ` · Daily limit: $${view.policy.dailyCap} · Spent today: $${view.policy.dailySpent}` : ""}
          </p>
          {!view.policy && <p>No daily limit set for this wallet.</p>}
          {view.frozen && <p>This wallet is frozen.</p>}
          <details className="details">
            <summary>Advanced</summary>
            <p className="mono">Wallet {truncateAddress(view.address)}</p>
            <p className="mono">Owners {view.owners.map((owner) => truncateAddress(owner)).join(", ") || "none (not a Safe, or the call failed)"}</p>
            <p className="mono">Agent key {view.agentKey ? truncateAddress(view.agentKey) : "none"}</p>
            <p className="mono">Threshold {view.threshold}</p>
            <p className="mono">Cap token {view.factory.capToken}</p>
            {view.identityUri && <p><a href={view.identityUri}>{view.identityUri}</a></p>}
          </details>
        </div>
      )}
      <div className="panel">
        <h3>Sending</h3>
        <p>Sending is off for now.</p>
      </div>
    </div>
  );
}

function Tools() {
  const agent = useAgent();
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<McpServerConfig>({
    id: "",
    name: "",
    transport: "http",
    url: "",
    command: "",
    args: [],
    enabled: true,
  });
  const q = query.trim().toLowerCase();
  const shownTools = q
    ? agent.tools.filter((tool) => `${tool.publicName} ${tool.description}`.toLowerCase().includes(q))
    : agent.tools;
  const grouped: Array<{ server: McpServerConfig | null; tools: typeof agent.tools }> = [];
  for (const server of agent.servers) {
    const tools = shownTools.filter((tool) => tool.serverId === server.id);
    if (tools.length) grouped.push({ server, tools });
  }
  const orphaned = shownTools.filter((tool) => !agent.servers.some((server) => server.id === tool.serverId));
  if (orphaned.length) grouped.push({ server: null, tools: orphaned });
  return (
    <div className="stage">
      <div className="panel">
        <h3>Connected services</h3>
        <p>Polypad ({POLYPAD_MCP_VERSION}) is built in. Add another service below.</p>
        {agent.toolError && <p className="error">{agent.toolError}</p>}
        <button className="ghost" type="button" onClick={() => void agent.refreshTools()}>Refresh tools</button>
        <div className="list">
          {agent.servers.map((server) => (
            <div className="item" key={server.id}>
              <div>
                <strong>{server.name}</strong>
                <div>{server.enabled ? "On" : "Off"}</div>
                <details className="details">
                  <summary>Details</summary>
                  <p className="mono">{server.transport} · {server.url || server.command || "No address yet"}</p>
                </details>
              </div>
              <div className="row">
                <button className="ghost" type="button" onClick={() => agent.saveServer({ ...server, enabled: !server.enabled })}>{server.enabled ? "Disable" : "Enable"}</button>
                {!server.builtin && <button className="danger" type="button" onClick={() => agent.deleteServer(server.id)}>Remove</button>}
              </div>
            </div>
          ))}
        </div>
      </div>
      <div className="panel">
        <h3>Add a service</h3>
        <label className="field">Name<input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
        <label className="field">Kind
          <select value={draft.transport} onChange={(event) => setDraft({ ...draft, transport: event.target.value as "http" | "stdio" })}>
            <option value="http">Remote (web address)</option>
            <option value="stdio">On this computer (command)</option>
          </select>
        </label>
        {draft.transport === "http" ? (
          <label className="field">Web address<input value={draft.url} onChange={(event) => setDraft({ ...draft, url: event.target.value })} placeholder="https://example.com/mcp" /></label>
        ) : (
          <label className="field">Command<input value={draft.command} onChange={(event) => setDraft({ ...draft, command: event.target.value })} placeholder="python" /></label>
        )}
        <button className="primary" type="button" onClick={() => {
          const id = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "server";
          agent.saveServer({ ...draft, id, args: draft.transport === "stdio" ? (draft.command?.split(" ").slice(1) ?? []) : [], command: draft.transport === "stdio" ? draft.command?.split(" ")[0] : draft.command });
          setDraft({ id: "", name: "", transport: "http", url: "", command: "", args: [], enabled: true });
        }}>Add</button>
      </div>
      <div className="panel">
        <h3>Tools ({agent.tools.length})</h3>
        <label className="field">Search<input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search tools" /></label>
        {grouped.map(({ server, tools }) => (
          <div key={server?.id ?? "other"}>
            <h4>{server?.name ?? "Other"}</h4>
            <div className="list">
              {tools.map((tool) => (
                <div key={`${tool.serverId}:${tool.name}`} className="item">
                  <div>
                    <strong className="mono">{tool.publicName}</strong>
                    <div>{tool.description.slice(0, 180)}</div>
                  </div>
                  <span>{tool.readOnlyHint ? "Reads only" : "Asks first"}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
        {shownTools.length === 0 && (
          <p>{q ? "No tools match that search." : "No tools yet. Connect a service, then refresh."}</p>
        )}
      </div>
    </div>
  );
}

function Settings() {
  const agent = useAgent();
  const provider = getProvider(agent.settings.providerId);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [accountError, setAccountError] = useState<string | null>(null);
  const [key, setKey] = useState("");
  const [polypad, setPolypad] = useState("");
  const [e2b, setE2b] = useState("");
  const [folder, setFolder] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);
  const [update, setUpdate] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  function storeKey(account: string, secret: string, clear: () => void) {
    void agent.saveKey(account, secret).then(() => {
      clear();
      setKeyError(null);
    }).catch((err: Error) => setKeyError(err.message));
  }
  return (
    <div className="stage">
      <div className="panel">
        <img className="wordmark" src="/wordmark.webp" alt="Poly" />
        <p className="about-copy">Poly {APP_VERSION} · Live on Arbitrum and Robinhood Chain. polyagent.cloud</p>
      </div>
      <div className="panel">
        <h3>Account</h3>
        <p>Polyagent works with no account. Sign in only to sync chats, projects, notes, and tasks. The sync passphrase stays in this device’s keychain. The server stores ciphertext. API keys stay here unless you opt in.</p>
        {agent.accountEmail ? <p className="ok">Signed in as {agent.accountEmail}.</p> : <p>Not signed in. Everything on this screen still stays on this computer.</p>}
        <div className="row">
          <a className="primary" href="https://polyagent.cloud/desktop-signin" target="_blank" rel="noreferrer">Connect wallet to sign in</a>
          <button className="ghost" type="button" onClick={() => void agent.openGithubSignIn().then((err) => setAccountError(err))}>GitHub</button>
        </div>
        <p>Connect your crypto wallet (or use email) on polyagent.cloud, then paste the account ID and code it shows below.</p>
        <label className="field">Account ID or email (from the web page)
          <input value={email} autoComplete="off" onChange={(event) => setEmail(event.target.value)} placeholder="Shown on polyagent.cloud/desktop-signin" />
        </label>
        <label className="field">Code
          <input value={code} autoComplete="off" onChange={(event) => setCode(event.target.value)} />
        </label>
        <div className="row">
          <button className="primary" type="button" onClick={() => void agent.verifySignIn(email, code).then((err) => setAccountError(err))}>Sign in</button>
          <button className="ghost" type="button" onClick={() => void agent.signOutAccount()}>Sign out</button>
        </div>
        <label className="field">Sync passphrase
          <input type="password" value={passphrase} autoComplete="off" onChange={(event) => setPassphrase(event.target.value)} placeholder="At least 8 characters. Same phrase on every device." />
        </label>
        <label className="row">
          <input type="checkbox" checked={agent.settings.syncSecrets} onChange={(event) => agent.updateSettings({ syncSecrets: event.target.checked })} />
          Also sync API keys
        </label>
        <div className="row">
          <button className="ghost" type="button" onClick={() => void agent.saveSyncPassphrase(passphrase).then((err) => { setAccountError(err); if (!err) setPassphrase(""); })}>Save passphrase</button>
          <button className="primary" type="button" onClick={() => void agent.syncNow().then((err) => setAccountError(err))}>Sync now</button>
          <button className="ghost" type="button" onClick={() => void agent.clearSyncedKeys().then((err) => setAccountError(err))}>Remove synced keys</button>
        </div>
        {agent.syncNote && <p>{agent.syncNote}</p>}
        {accountError && <p className="error">{accountError}</p>}
      </div>
      <div className="panel">
        <h3>Model</h3>
        <label className="field">Provider
          <select value={agent.settings.providerId} onChange={(event) => agent.updateSettings({ providerId: event.target.value })}>
            {PROVIDERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <p>Web search runs on xAI. Other providers stay on chat completions. Drawing costs about 4¢ per image. Web search is billed per search. The model picker in the chat header sets the model for that chat only — switching provider never clears it.</p>
        <label className="row">
          <input type="checkbox" checked={agent.settings.webSearch} onChange={(event) => agent.updateSettings({ webSearch: event.target.checked })} />
          Web search
        </label>
        <p>{agent.keyStatus[provider.keyAccount] ? <span className="ok">API key saved in the keychain.</span> : "No API key saved."}</p>
        <label className="field">{provider.label} API key
          <input type="password" value={key} autoComplete="off" onChange={(event) => setKey(event.target.value)} placeholder="Paste once. It is not shown again." />
        </label>
        <div className="row">
          <button className="primary" type="button" onClick={() => storeKey(provider.keyAccount, key, () => setKey(""))}>Save key</button>
          <button className="ghost" type="button" onClick={() => void agent.clearKey(provider.keyAccount)}>Remove key</button>
          {provider.keyUrl && <a href={provider.keyUrl} target="_blank" rel="noreferrer">Get a {provider.label} key</a>}
        </div>
        {keyError && <p className="error">{keyError}</p>}
      </div>
      <div className="panel">
        <h3>Voice</h3>
        <p>Push-to-talk and hands-free use your xAI key. Read-aloud costs about 1.5¢ per 1,000 characters. Hands-free chat costs about 8¢ a minute. Transcription costs about 10¢ an hour.</p>
        <label className="field">Voice
          <select value={agent.settings.voiceId} onChange={(event) => agent.updateSettings({ voiceId: event.target.value })}>
            <option value="eve">eve</option>
            <option value="ara">ara</option>
            <option value="rex">rex</option>
          </select>
        </label>
        <label className="field">Custom voice id
          <input value={["eve", "ara", "rex"].includes(agent.settings.voiceId) ? "" : agent.settings.voiceId} placeholder="optional" onChange={(event) => { if (event.target.value.trim()) agent.updateSettings({ voiceId: event.target.value.trim() }); }} />
        </label>
        <label className="field">Read-aloud speed ({agent.settings.voiceSpeed.toFixed(1)})
          <input type="range" min="0.7" max="1.5" step="0.1" value={agent.settings.voiceSpeed} onChange={(event) => agent.updateSettings({ voiceSpeed: Number(event.target.value) })} />
        </label>
        <MicPicker deviceId={agent.settings.micDeviceId} onChange={(micDeviceId) => agent.updateSettings({ micDeviceId })} />
        <label className="row">
          <input type="checkbox" checked={agent.settings.autoSpeak} onChange={(event) => agent.updateSettings({ autoSpeak: event.target.checked })} />
          Read replies aloud
        </label>
      </div>
      <div className="panel">
        <h3>Polypad and E2B</h3>
        <p>Optional. Polypad reads work without a key. A Polypad API key unlocks the keyed tools. The E2B key starts the cloud computer.</p>
        <label className="field">Polypad API key {agent.keyStatus.polypad ? "(saved)" : "(not set)"}
          <input type="password" value={polypad} autoComplete="off" onChange={(event) => setPolypad(event.target.value)} />
        </label>
        <button className="ghost" type="button" onClick={() => storeKey("polypad", polypad, () => setPolypad(""))}>Save Polypad key</button>
        <label className="field">E2B API key {agent.keyStatus.e2b ? "(saved)" : "(not set)"}
          <input type="password" value={e2b} autoComplete="off" onChange={(event) => setE2b(event.target.value)} />
        </label>
        <button className="ghost" type="button" onClick={() => storeKey("e2b", e2b, () => setE2b(""))}>Save E2B key</button>
        {keyError && <p className="error">{keyError}</p>}
      </div>
      <div className="panel">
        <h3>Your files on this computer</h3>
        <p>Polyagent can read files in the folders you choose. It will always ask before changing, deleting, or running anything. Files are never sent anywhere except to the model you are chatting with, as part of a reply. Your whole home folder and system folders can never be shared — pick one folder at a time.</p>
        {agent.localFolders.length === 0
          ? <p>No folders shared yet. Add one below and Polyagent can read the files inside it.</p>
          : (
            <ul>
              {agent.localFolders.map((shared) => (
                <li key={shared.path}>
                  <span>{shared.path}</span>
                  {" "}
                  <button className="ghost" type="button" onClick={() => agent.revokeLocalFolder(shared.path)}>Remove</button>
                </li>
              ))}
            </ul>
          )}
        <label className="field">Add a folder
          <input value={folder} autoComplete="off" placeholder="/Users/you/Documents/projects" onChange={(event) => setFolder(event.target.value)} />
        </label>
        <button className="primary" type="button" onClick={() => void agent.grantLocalFolder(folder).then((error) => { setFolderError(error); if (!error) setFolder(""); })}>Share this folder</button>
        {folderError && <p className="error">{folderError}</p>}
      </div>
      <div className="panel">
        <h3>Connectors</h3>
        <p>{agent.servers.filter((server) => server.enabled).length} connected. Connect opens the browser. Tokens stay in the keychain.</p>
        <button className="ghost" type="button" onClick={() => agent.setView("connectors")}>Open connectors</button>
      </div>
      <div className="panel">
        <h3>Updates</h3>
        <p>The installed app checks for a new version and, if one is available, downloads and installs it, then restarts.</p>
        <button className="primary" type="button" disabled={updating} onClick={() => { setUpdating(true); setUpdate("Checking for updates…"); void agent.checkUpdates().then(setUpdate).catch((error: Error) => setUpdate(error.message)).finally(() => setUpdating(false)); }}>{updating ? "Updating…" : "Update now"}</button>
        {update && <p>{update}</p>}
      </div>
      <details className="panel details-panel">
        <summary><h3>Advanced</h3></summary>
        <label className="field">Account service
          <input value={agent.settings.accountBaseUrl} onChange={(event) => agent.updateSettings({ accountBaseUrl: event.target.value })} />
        </label>
        {agent.settings.providerId === "custom" && (
          <label className="field">Base URL<input value={agent.settings.customBaseUrl} placeholder="https://host/v1" onChange={(event) => agent.updateSettings({ customBaseUrl: event.target.value })} /></label>
        )}
        <label className="field">Model override<input value={agent.settings.model} placeholder={provider.defaultModel || "model name"} onChange={(event) => agent.updateSettings({ model: event.target.value })} /></label>
        <label className="field">Arbitrum RPC<input value={agent.settings.arbitrumRpc} placeholder="https://arb1.arbitrum.io/rpc" onChange={(event) => agent.updateSettings({ arbitrumRpc: event.target.value })} /></label>
        <h3>Cost rates</h3>
        <p>{agent.rateEstimated
          ? "Estimated rates from public pricing for this model — edit them to match your bill."
          : "Your rates. Reset to go back to the estimated public rates for the model."}</p>
        <div className="row">
          <label className="field">USD / 1M input tokens<input type="number" value={agent.rate.usdPerMillionInput} onChange={(event) => agent.updateSettings({ usdPerMillionInput: Number(event.target.value), usdPerMillionOutput: agent.rate.usdPerMillionOutput })} /></label>
          <label className="field">USD / 1M output tokens<input type="number" value={agent.rate.usdPerMillionOutput} onChange={(event) => agent.updateSettings({ usdPerMillionInput: agent.rate.usdPerMillionInput, usdPerMillionOutput: Number(event.target.value) })} /></label>
        </div>
        {!agent.rateEstimated && (agent.settings.usdPerMillionInput > 0 || agent.settings.usdPerMillionOutput > 0) && (
          <button className="ghost" type="button" onClick={() => agent.updateSettings({ usdPerMillionInput: 0, usdPerMillionOutput: 0 })}>Use estimated public rates</button>
        )}
        <h3>Wallet</h3>
        <p>Sending from the wallet is off in this build.</p>
      </details>
    </div>
  );
}
