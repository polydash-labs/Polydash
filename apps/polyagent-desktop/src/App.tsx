import { useEffect, useRef, useState } from "react";
import { ApprovalDialog } from "./components/ApprovalDialog";
import { Connectors } from "./components/Connectors";
import { Confetti, Mascot } from "./components/Mascot";
import { Markdown } from "./components/Markdown";
import { parseCodeResult } from "./lib/code-exec";
import { formatCreditBalance } from "./lib/hosted";
import { attachmentFromDocument, MAX_FILES, type FileAttachment } from "./lib/files";
import { attachmentFromBlob, MAX_IMAGES, type ImageAttachment } from "./lib/images";
import type { ResearchStep } from "./lib/research";
import { getProvider, PROVIDERS, type Citation } from "./lib/router";
import { AGENT_WALLET, predictWalletAddress, readWallet, SESSION_KEY_FIX_PR, type WalletView } from "./lib/wallet";
import { POLYPAD_MCP_URL, POLYPAD_MCP_VERSION, type McpServerConfig } from "./lib/mcp";
import { VoicePanel } from "./components/VoicePanel";
import { audioConstraints } from "./lib/voice";
import { useAgent, usageOf, type ViewId } from "./state";

const NAV: Array<{ id: ViewId; label: string }> = [
  { id: "chat", label: "Chat" },
  { id: "computer", label: "Computer" },
  { id: "memory", label: "Memory" },
  { id: "routines", label: "Routines" },
  { id: "tasks", label: "Tasks" },
  { id: "wallet", label: "Wallet" },
  { id: "tools", label: "Tools" },
  { id: "connectors", label: "Connectors" },
  { id: "settings", label: "Settings" },
];

export function App() {
  const agent = useAgent();
  if (agent.booting) return <div className="boot">Opening your local database…</div>;
  if (agent.bootError) return <div className="boot">{agent.bootError}</div>;
  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="mark"><img src="/mascot.webp" alt="" width={40} height={40} /></div>
          <div>
            <h1>Polyagent</h1>
            <p>Live on Arbitrum and Robinhood Chain</p>
          </div>
        </div>
        <nav className="nav">
          {NAV.map((item) => (
            <button key={item.id} className={agent.view === item.id ? "active" : ""} type="button" onClick={() => agent.setView(item.id)}>
              {item.label}
            </button>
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
        <div className="conv">
          {agent.conversations.filter((conversation) => {
            if (agent.projectFilter === "all") return true;
            if (agent.projectFilter === "none") return !conversation.projectId;
            return conversation.projectId === agent.projectFilter;
          }).map((conversation) => (
            <button key={conversation.id} className={conversation.id === agent.activeId ? "active" : ""} type="button" onClick={() => agent.openConversation(conversation.id)}>
              <span>{conversation.title}</span>
              <span className="icon-btn" onClick={(event) => { event.stopPropagation(); agent.deleteConversation(conversation.id); }}>×</span>
            </button>
          ))}
        </div>
      </aside>
      <main className="main">
        {agent.preview && <div className="banner quiet">Browser preview. Keys stay in this tab’s memory. The installed app keeps them in the OS keychain and can run stdio tools, the tray, and the cloud computer.</div>}
        {agent.error && <div className="banner">{agent.error}</div>}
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
          onApprove={agent.pending.approve}
          onDeny={agent.pending.deny}
        />
      )}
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
  const fileRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const xai = agent.provider.id === "xai";
  const historyUsage = usageOf(agent.messages);
  // Chat is sendable with a BYO key, or in hosted mode (signed in, no
  // key). Research, Draw, Hands-free, and Hold to talk need a BYO key:
  // web/X search, image generation, and voice are not metered on the
  // hosted path, so they stay off there.
  const canChat = agent.keyStatus[agent.provider.keyAccount] === true || agent.hostedMode;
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
    const next = text;
    const images = attachments;
    const files = documents;
    if (!next.trim() && images.length === 0 && files.length === 0) return;
    if (draw && !next.trim()) return;
    setText("");
    setAttachments([]);
    setDocuments([]);
    setAttachError(null);
    void agent.send(next, { images, files, research: research && !draw, draw });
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
        void agent.transcribe(blob).then((text) => agent.send(text)).catch((err: Error) => setAttachError(err.message));
      };
      recorder.start();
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
            <span>{agent.provider.label} · {agent.modelLabel} · {agent.tools.length} MCP tools</span>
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
        <div className="meter">
          <span className="pill">turn <b>{agent.taskUsage.promptTokens + agent.taskUsage.completionTokens}</b> tok</span>
          <span className="pill">chat <b>{historyUsage.promptTokens + historyUsage.completionTokens}</b> tok</span>
          <span className="pill">est. <b>{agent.costLabel}</b></span>
        </div>
      </header>
      <div className="stage">
        {agent.messages.length === 0 && !agent.draft && (
          <div className="empty">
            <Mascot mood="idle" />
            <h3>Hey. What should we do?</h3>
            <p>I can browse Polypad, search the web and X, keep notes, and run a computer. I will ask before I send, post, spend, or sign.</p>
            <div className="cards">
              <div className="card"><strong>Tools</strong><span>Polypad MCP {POLYPAD_MCP_VERSION} is connected at {POLYPAD_MCP_URL}. Add any other stdio or HTTP server.</span></div>
              <div className="card"><strong>Computer</strong><span>An E2B desktop sandbox, per install. It stays off until you add a key and start it.</span></div>
              <div className="card"><strong>Memory</strong><span>Notes live in a local SQLite file you can read and edit.</span></div>
              <div className="card"><strong>Wallet</strong><span>Read an Arbitrum agent wallet. Writes are off until the session-key fix ships.</span></div>
            </div>
          </div>
        )}
        {agent.messages.map((message) => (
          <article key={message.id} className={message.role === "user" ? "msg user" : "msg"}>
            <div className="who who-row">
              {message.role === "assistant" && <Mascot size={28} />}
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
                  <button className="ghost speak" type="button" onClick={() => void agent.speak(message.id, message.content).catch((err: Error) => setAttachError(err.message))}>
                    {agent.speakingId === message.id ? "Stop" : "Speak"}
                  </button>
                )}
                {message.stopped && <div className="stopped">Stopped</div>}
                {message.citations && message.citations.length > 0 && <Sources citations={message.citations} />}
              </>
            )}
          </article>
        ))}
        {agent.draft && (
          <article className="msg">
            <div className="who who-row"><Mascot mood="think" size={28} /><span>Polyagent</span></div>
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
            xSearch={agent.settings.xSearch}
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
      <div className="composer">
        <div className="modes">
          <button type="button" className={research ? "mode on" : "mode"} aria-pressed={research} disabled={!xai || agent.busy || agent.hostedMode} onClick={() => { setResearch((value) => !value); setDraw(false); }}>Research</button>
          <button type="button" className={draw ? "mode on" : "mode"} aria-pressed={draw} disabled={!xai || agent.busy || agent.hostedMode} onClick={() => { setDraw((value) => !value); setResearch(false); }}>Draw</button>
          <button type="button" className={handsFree ? "mode on" : "mode"} aria-pressed={handsFree} disabled={!xai || agent.busy || agent.hostedMode} onClick={() => setHandsFree((value) => !value)}>Hands-free</button>
          <button
            type="button"
            className="mode"
            disabled={!text.trim() || agent.busy || !canChat}
            onClick={() => {
              const err = agent.startBackground(text.trim());
              setAttachError(err ?? "Running in the background. Open Tasks to watch it.");
              if (!err) setText("");
            }}
          >Background</button>
          <button
            type="button"
            className={holding ? "mode on" : "mode"}
            disabled={!xai || agent.busy || handsFree || agent.hostedMode}
            onPointerDown={() => void holdMic(true)}
            onPointerUp={() => holdMic(false)}
            onPointerLeave={() => { if (holding) holdMic(false); }}
          >{holding ? "Listening" : "Hold to talk"}</button>
        </div>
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
              <button className="primary" type="submit" disabled={(!text.trim() && attachments.length === 0 && documents.length === 0) || (draw && !text.trim()) || !canChat}>{draw ? "Draw" : "Send"}</button>
            )}
          </div>
        </form>
        {agent.hostedMode && (
          <div className="hint">
            Poly credits: {agent.creditBalanceCents == null ? "…" : formatCreditBalance(agent.creditBalanceCents)}
            {" · "}
            <button className="ghost" type="button" onClick={() => void agent.openTopUp()}>Top up</button>
            {" · "}chat tokens only — web/X search and voice need your own xAI key.
          </div>
        )}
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
        {attachError && <p className="error">{attachError}</p>}
        <div className="hint">
          {draw
            ? "Draw uses grok-imagine-image-2.0 on your xAI key. The listed price is $0.04 per image."
            : research
              ? "Research plans, searches the web and X, then writes a cited report. X search is billed per post and profile."
              : "Enter to send. Shift+Enter for a new line. Images up to 4 MB. Files up to 2 MB: text, Markdown, CSV, JSON, PDF, or Word. Stop keeps the partial answer."}
        </div>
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
        <h3>Cloud computer</h3>
        <p>One E2B desktop sandbox for this install. Shell, files, and a browser, plus a live view. It does not start until you approve it.</p>
        <p className={status.status === "error" ? "error" : ""}>
          {status.status === "running" ? `Running · ${status.sandboxId}` : status.message}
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
        <h3>Shell</h3>
        <form className="row" onSubmit={(event) => { event.preventDefault(); void agent.computerShell(command).then(setOutput); }}>
          <input value={command} onChange={(event) => setCommand(event.target.value)} aria-label="Shell command" />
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
  const [when, setWhen] = useState<"background" | "once" | "cron">("cron");
  const [cron, setCron] = useState("0 8 * * *");
  const [runAt, setRunAt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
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
        <p>Run a prompt in the background, once at a time, or on a five-field cron. Schedules run while Polyagent is open or in the tray. Tool calls still wait for approval. A cloud runner can claim the same rows later; this app only runs local tasks.</p>
        <label className="field">Name<input value={taskName} onChange={(event) => setTaskName(event.target.value)} /></label>
        <label className="field">When
          <select value={when} onChange={(event) => setWhen(event.target.value as "background" | "once" | "cron")}>
            <option value="background">Now, in the background</option>
            <option value="once">Once, at a time</option>
            <option value="cron">On a schedule</option>
          </select>
        </label>
        {when === "cron" && <label className="field">Cron<input value={cron} onChange={(event) => setCron(event.target.value)} placeholder="0 8 * * *" /></label>}
        {when === "once" && <label className="field">Run at<input type="datetime-local" value={runAt} onChange={(event) => setRunAt(event.target.value)} /></label>}
        <label className="field">Prompt<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Every morning, summarize the news on topic Y." /></label>
        {formError && <p className="error">{formError}</p>}
        <button className="primary" type="button" onClick={() => {
          const at = runAt ? new Date(runAt).getTime() : null;
          if (when === "once" && (at == null || Number.isNaN(at))) {
            setFormError("Pick a time.");
            return;
          }
          const err = agent.saveTask({
            name: taskName,
            prompt,
            kind: when,
            cron,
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
              <div className="mono">{task.kind}{task.cron ? ` · ${task.cron}` : ""} · {task.status} · {task.runner}{task.enabled ? "" : " · paused"}</div>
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
        {agent.tasks.length === 0 && <p>No tasks yet.</p>}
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
  const shown = query.trim() ? agent.memories.filter((memory) => `${memory.title} ${memory.body}`.toLowerCase().includes(query.toLowerCase())) : agent.memories;
  return (
    <div className="stage">
      <div className="panel">
        <h3>{editing ? "Edit note" : "New note"}</h3>
        <p>Everything saved here is in the prompt and in this list. Nothing is hidden.</p>
        <label className="field">Title<input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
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
          {shown.length === 0 && <p>No notes yet.</p>}
        </div>
      </div>
    </div>
  );
}

function Routines() {
  const agent = useAgent();
  const [name, setName] = useState("");
  const [cron, setCron] = useState("0 9 * * 1-5");
  const [prompt, setPrompt] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  return (
    <div className="stage">
      <div className="panel">
        <h3>Scheduled prompt</h3>
        <p>Five-field cron, local time. Routines run while Polyagent is open or sitting in the tray. They use the same approval dialog as chat.</p>
        <label className="field">Name<input value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label className="field">Cron<input value={cron} onChange={(event) => setCron(event.target.value)} /></label>
        <label className="field">Prompt<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} /></label>
        {formError && <p className="error">{formError}</p>}
        <button className="primary" type="button" onClick={() => setFormError(agent.saveRoutine({ name, cron, prompt }))}>Save routine</button>
      </div>
      <div className="panel">
        {agent.routines.map((routine) => (
          <div className="item" key={routine.id}>
            <div>
              <strong>{routine.name}</strong>
              <div className="mono">{routine.cron} · {routine.enabled ? "on" : "off"}</div>
              <div>{routine.prompt}</div>
            </div>
            <div className="row">
              <button className="ghost" type="button" onClick={() => agent.setRoutineEnabled(routine.id, !routine.enabled)}>{routine.enabled ? "Pause" : "Resume"}</button>
              <button className="ghost" type="button" onClick={() => void agent.runRoutineNow(routine.id)}>Run now</button>
              <button className="danger" type="button" onClick={() => agent.deleteRoutine(routine.id)}>Delete</button>
            </div>
          </div>
        ))}
        {agent.routines.length === 0 && <p>No routines yet.</p>}
      </div>
    </div>
  );
}

function Wallet() {
  const agent = useAgent();
  const [address, setAddress] = useState("");
  const [owner, setOwner] = useState("");
  const [salt, setSalt] = useState("0");
  const [view, setView] = useState<WalletView | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="stage">
      <div className="panel">
        <h3>Agent wallet</h3>
        <p>ERC-4337 wallet on Arbitrum One. Polypad launches and staking stay on Robinhood Chain. Reads use a public RPC. Writes are {agent.walletWrites ? "enabled for this build" : "off"}.</p>
        <p className="mono">Factory {AGENT_WALLET.factory}</p>
        <label className="field">Safe address<input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="0x…" /></label>
        <button className="primary" type="button" disabled={busy} onClick={() => {
          setBusy(true);
          setNote(null);
          void readWallet({ address, rpcUrl: agent.settings.arbitrumRpc }).then(setView).catch((error: Error) => setNote(error.message)).finally(() => setBusy(false));
        }}>Read wallet</button>
        <label className="field">Predict from owner + salt<input value={owner} onChange={(event) => setOwner(event.target.value)} placeholder="Owner 0x…" /></label>
        <label className="field">Salt nonce<input value={salt} onChange={(event) => setSalt(event.target.value)} /></label>
        <button className="ghost" type="button" onClick={() => {
          setBusy(true);
          void predictWalletAddress({ owner, saltNonce: BigInt(salt || "0"), rpcUrl: agent.settings.arbitrumRpc })
            .then((predicted) => { setAddress(predicted); setNote(`Predicted ${predicted}. It may not be deployed yet.`); })
            .catch((error: Error) => setNote(error.message))
            .finally(() => setBusy(false));
        }}>Predict address</button>
        {note && <p>{note}</p>}
      </div>
      {view && (
        <div className="panel">
          <h3>{view.isPolypadWallet ? "Polypad wallet" : "Not a factory wallet"}</h3>
          <p>{view.ethBalance} ETH · threshold {view.threshold}</p>
          <p className="mono">Owners {view.owners.join(", ") || "none (not a Safe, or the call failed)"}</p>
          <p className="mono">Agent key {view.agentKey ?? "none"} · frozen {String(view.frozen)}</p>
          {view.policy && (
            <p>Daily cap ${view.policy.dailyCap} · spent ${view.policy.dailySpent} · active {String(view.policy.active)} · hours {view.policy.startHour}-{view.policy.endHour}</p>
          )}
          {view.identityUri && <p><a href={view.identityUri}>{view.identityUri}</a></p>}
          <p className="mono">Cap token {view.factory.capToken}</p>
        </div>
      )}
      <div className="panel">
        <h3>Writes</h3>
        <p>PR <a href={SESSION_KEY_FIX_PR}>#66</a> fixes a session-key spend-cap bypass and is not deployed. Creating or signing a wallet stays off in normal builds. A local build can turn the gate on with <span className="mono">VITE_POLYAGENT_WALLET_WRITES=on</span> and the Settings toggle. Even then, sign and broadcast wait for the approval dialog.</p>
      </div>
    </div>
  );
}

function Tools() {
  const agent = useAgent();
  const [draft, setDraft] = useState<McpServerConfig>({
    id: "",
    name: "",
    transport: "http",
    url: "",
    command: "",
    args: [],
    enabled: true,
  });
  return (
    <div className="stage">
      <div className="panel">
        <h3>MCP servers</h3>
        <p>Polypad ({POLYPAD_MCP_VERSION}) is built in via the polypad-agent SDK. Add another HTTP or stdio server below. The tool list is whatever the server returns.</p>
        {agent.toolError && <p className="error">{agent.toolError}</p>}
        <button className="ghost" type="button" onClick={() => void agent.refreshTools()}>Refresh tools</button>
        <div className="list">
          {agent.servers.map((server) => (
            <div className="item" key={server.id}>
              <div>
                <strong>{server.name}</strong>
                <div className="mono">{server.transport} · {server.url || server.command} · {server.enabled ? "on" : "off"}</div>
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
        <h3>Add a server</h3>
        <label className="field">Name<input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
        <label className="field">Transport
          <select value={draft.transport} onChange={(event) => setDraft({ ...draft, transport: event.target.value as "http" | "stdio" })}>
            <option value="http">HTTP</option>
            <option value="stdio">stdio</option>
          </select>
        </label>
        {draft.transport === "http" ? (
          <label className="field">URL<input value={draft.url} onChange={(event) => setDraft({ ...draft, url: event.target.value })} placeholder="https://example.com/mcp" /></label>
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
        <h3>Tools in the prompt ({agent.tools.length})</h3>
        <div className="list">
          {agent.tools.slice(0, 40).map((tool) => (
            <div key={`${tool.serverId}:${tool.name}`} className="item">
              <div>
                <strong className="mono">{tool.publicName}</strong>
                <div>{tool.description.slice(0, 180)}</div>
              </div>
              <span className="mono">{tool.readOnlyHint ? "read" : "ask"}</span>
            </div>
          ))}
          {agent.tools.length > 40 && <p>And {agent.tools.length - 40} more.</p>}
        </div>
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
  const [update, setUpdate] = useState<string | null>(null);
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
        <img className="wordmark" src="/wordmark.webp" alt="Polyagent" />
        <p className="about-copy">Live on Arbitrum and Robinhood Chain. polyagent.cloud</p>
      </div>
      <div className="panel">
        <h3>Account</h3>
        <p>Polyagent works with no account. Sign in only to sync chats, projects, notes, and tasks. The sync passphrase stays in this device’s keychain. The server stores ciphertext. API keys stay here unless you opt in.</p>
        <label className="field">Account service
          <input value={agent.settings.accountBaseUrl} onChange={(event) => agent.updateSettings({ accountBaseUrl: event.target.value })} />
        </label>
        {agent.accountEmail ? <p className="ok">Signed in as {agent.accountEmail}.</p> : <p>Not signed in. Everything on this screen still stays on this computer.</p>}
        <label className="field">Email
          <input value={email} autoComplete="off" onChange={(event) => setEmail(event.target.value)} />
        </label>
        <div className="row">
          <button className="primary" type="button" onClick={() => void agent.requestMagicLink(email).then(() => setAccountError(null))}>Email a code</button>
          <button className="ghost" type="button" onClick={() => void agent.openGithubSignIn()}>GitHub</button>
        </div>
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
          <select value={agent.settings.providerId} onChange={(event) => agent.updateSettings({ providerId: event.target.value, model: "" })}>
            {PROVIDERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <label className="field">Model override<input value={agent.settings.model} placeholder={provider.defaultModel || "model name"} onChange={(event) => agent.updateSettings({ model: event.target.value })} /></label>
        <p>Web search and X search run on xAI. Other providers stay on chat completions.</p>
        <label className="row">
          <input type="checkbox" checked={agent.settings.webSearch} onChange={(event) => agent.updateSettings({ webSearch: event.target.checked })} />
          Web search
        </label>
        <label className="row">
          <input type="checkbox" checked={agent.settings.xSearch} onChange={(event) => agent.updateSettings({ xSearch: event.target.checked })} />
          X search
        </label>
        <h3>Voice</h3>
        <p>Push-to-talk and hands-free use your xAI key. Read-aloud is $15 per million characters. Hands-free speech-to-speech is $0.08 per minute. Transcription of a recording is $0.10 per hour.</p>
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
        {agent.settings.providerId === "custom" && (
          <label className="field">Base URL<input value={agent.settings.customBaseUrl} placeholder="https://host/v1" onChange={(event) => agent.updateSettings({ customBaseUrl: event.target.value })} /></label>
        )}
        <p>{agent.keyStatus[provider.keyAccount] ? <span className="ok">API key saved in the keychain.</span> : "No API key saved."}</p>
        <label className="field">{provider.label} API key
          <input type="password" value={key} autoComplete="off" onChange={(event) => setKey(event.target.value)} placeholder="Paste once. It is not shown again." />
        </label>
        <div className="row">
          <button className="primary" type="button" onClick={() => storeKey(provider.keyAccount, key, () => setKey(""))}>Save key</button>
          <button className="ghost" type="button" onClick={() => void agent.clearKey(provider.keyAccount)}>Remove key</button>
        </div>
        {keyError && <p className="error">{keyError}</p>}
      </div>
      <div className="panel">
        <h3>Cost meter</h3>
        <p>Token counts are from the provider. Dollars are an estimate from the rates you type here. Polyagent does not invent a price.</p>
        <div className="row">
          <label className="field">USD / 1M input tokens<input type="number" value={agent.settings.usdPerMillionInput} onChange={(event) => agent.updateSettings({ usdPerMillionInput: Number(event.target.value) })} /></label>
          <label className="field">USD / 1M output tokens<input type="number" value={agent.settings.usdPerMillionOutput} onChange={(event) => agent.updateSettings({ usdPerMillionOutput: Number(event.target.value) })} /></label>
        </div>
      </div>
      <div className="panel">
        <h3>Connectors</h3>
        <p>{agent.servers.filter((server) => server.enabled).length} connected. Connect opens the browser. Tokens stay in the keychain.</p>
        <button className="ghost" type="button" onClick={() => agent.setView("connectors")}>Open connectors</button>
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
        <h3>Wallet writes</h3>
        <p>Default off. The in-app toggle does nothing unless this build was started with the compile flag. See the Wallet panel for why.</p>
        <label className="row">
          <input type="checkbox" checked={agent.settings.walletWrites} onChange={(event) => agent.updateSettings({ walletWrites: event.target.checked })} />
          Allow wallet writes in this app
        </label>
        <p>{agent.walletWrites ? "Writes are on." : "Writes are off."}</p>
        <label className="field">Arbitrum RPC override<input value={agent.settings.arbitrumRpc} placeholder="https://arb1.arbitrum.io/rpc" onChange={(event) => agent.updateSettings({ arbitrumRpc: event.target.value })} /></label>
      </div>
      <div className="panel">
        <h3>Updates</h3>
        <p>The installed app checks the Polyagent updater manifest. If that file is not published yet, the check stays quiet.</p>
        <button className="ghost" type="button" onClick={() => { void agent.checkUpdates().then(setUpdate).catch((error: Error) => setUpdate(error.message)); }}>Check for updates</button>
        {update && <p>{update}</p>}
      </div>
    </div>
  );
}
