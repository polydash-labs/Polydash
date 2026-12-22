import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { runTurn, type CompletionChunk } from "./lib/agent";
import { classifyToolCall, readWalletBuildFlag, walletWritesEnabled, type ApprovalDecision } from "./lib/approvals";
import { BUILTIN_TOOLS, executeBuiltin, isBuiltin } from "./lib/builtins";
import { COMPUTER_SETUP_MESSAGE, E2bDesktopComputer, SetupComputer, type CloudComputer, type ComputerStatus } from "./lib/computer";
import { capHistory } from "./lib/context";
import { userPromptText, type FileAttachment } from "./lib/files";
import { generateImage } from "./lib/imagine";
import type { ImageAttachment } from "./lib/images";
import { TauriLocalFilesBackend } from "./lib/local-backend";
import {
  addGrantedFolder,
  grantableFolder,
  LOCAL_FOLDERS_SETTING,
  LocalFiles,
  normalizePath,
  parseGrantedFolders,
  removeGrantedFolder,
  serializeGrantedFolders,
  type GrantedFolder,
} from "./lib/local-files";
import { deleteSyncedApiKeys, requestMagicCode, verifyMagicCode, fetchSession, githubSignInUrl } from "./lib/account-client";
import { fetchHostedBalance, hostedPayUrl, hostedResponsesCompleter, isInsufficientBalanceError } from "./lib/hosted";
import { generateHostedImage, speakHostedText, transcribeHostedAudio } from "./lib/hosted-voice";
import { MemoryStore, relevantMemories, scopedMemories, type ConversationRecord, type MemoryRecord, type MessageSearchHit, type ProjectFileRecord, type ProjectRecord, type RoutineRecord, type StoredMessage, type TaskKind, type TaskRecord } from "./lib/memory";
import { fetchProviderModels, fallbackModelFor, rateForModel, HOSTED_MODELS } from "./lib/models";
import { plainDescriptionForPolypadTool, summarizePolypadResult } from "./lib/polypad-actions";
import { connectorKeyAccount, enabledTools, persistableConfig } from "./lib/connectors";
import { executeGoogleTool, googleToolsFor, isGoogleServerId } from "./lib/google";
import { DISCORD_TOOLS, executeDiscordTool, isDiscordServerId } from "./lib/discord";
import { LINEAR_TOOLS, executeLinearTool, isLinearServerId } from "./lib/linear";
import { SPOTIFY_TOOLS, executeSpotifyTool, isSpotifyServerId } from "./lib/spotify";
import { TELEGRAM_TOOLS, executeTelegramTool, isTelegramServerId } from "./lib/telegram";
import { parseConnectorSecret, secretNeedsAuth, tokenNeedsRefresh } from "./lib/oauth";
import { refreshConnectorSecret } from "./lib/oauth-flow";
import { readWallet, type WalletView } from "./lib/wallet";
import {
  authHeaders,
  callStdioTool,
  createPolypadClient,
  defaultPolypadServer,
  HttpMcpClient,
  POLYPAD_MCP_URL,
  polypadErrorText,
  rpcMessage,
  toolsFromList,
  type McpServerConfig,
  type McpTool,
} from "./lib/mcp";
import { checkForUpdate, computerCall, inTauri, keychainDelete, keychainGet, keychainHas, keychainSet, notify, oauthListen, oauthWait, openExternal, readDatabase, backupCorruptDatabase, stdioRequest, stdioStart, stdioStop, writeDatabase } from "./lib/platform";
import { singleFlight, withTimeout } from "./lib/async-utils";
import { systemPrompt } from "./lib/prompt";
import { parseCron, routineDue } from "./lib/routines";
import { ensureMorningCheckin } from "./lib/morning-checkin";
import { taskDue, taskToolPolicy } from "./lib/tasks";
import { OPTIONAL_SECRET_ACCOUNTS, SESSION_ACCOUNT, SYNC_KEY_ACCOUNT, syncEncrypted } from "./lib/sync-engine";
import { base64ToBytes, bytesToBase64, deriveSyncKey } from "polyagent-sync";
import { runResearch, type ResearchStep } from "./lib/research";
import { buildResponsesRequest, responsesCompleter, streamResponses } from "./lib/responses";
import { buildTtsRequest, mintClientSecret, settleVoiceCall, transcribeAudio, type VoiceFunctionCall } from "./lib/voice";
import { APP_VERSION } from "./lib/version";
import {
  addUsage,
  buildChatRequest,
  defaultProvider,
  EMPTY_USAGE,
  estimateCost,
  formatUsd,
  getProvider,
  isAbortError,
  isRetryableError,
  isServerError,
  sleep,
  streamChat,
  type ChatMessage,
  type PriceRate,
  type ToolCall,
  type ToolDefinition,
  type Usage,
} from "./lib/router";

export type ViewId = "chat" | "computer" | "memory" | "routines" | "tasks" | "wallet" | "tools" | "connectors" | "settings";

export interface Settings {
  providerId: string;
  model: string;
  customBaseUrl: string;
  walletWrites: boolean;
  /** Saved agent-wallet address (Arbitrum), so the chat strip can read it without re-typing. */
  agentWalletAddress: string;
  usdPerMillionInput: number;
  usdPerMillionOutput: number;
  arbitrumRpc: string;
  webSearch: boolean;
  voiceId: string;
  voiceSpeed: number;
  micDeviceId: string;
  autoSpeak: boolean;
  accountBaseUrl: string;
  syncSecrets: boolean;
  /** True once the first-run setup screen has been completed. */
  setupDone: boolean;
}

interface CatalogTool extends McpTool {
  serverId: string;
  publicName: string;
}

interface PendingApproval {
  decision: ApprovalDecision;
  name: string;
  args: unknown;
  approve: () => void;
  deny: () => void;
}

const DEFAULT_SETTINGS: Settings = {
  providerId: defaultProvider().id,
  model: "",
  customBaseUrl: "",
  walletWrites: false,
  agentWalletAddress: "",
  usdPerMillionInput: 0,
  usdPerMillionOutput: 0,
  arbitrumRpc: "",
  webSearch: true,
  voiceId: "eve",
  voiceSpeed: 1,
  micDeviceId: "",
  autoSpeak: false,
  accountBaseUrl: "https://polyagent.cloud",
  syncSecrets: false,
  setupDone: false,
};

interface AgentApi {
  booting: boolean;
  bootError: string | null;
  /** True once the boot-time keychain and session checks have finished. */
  bootSettled: boolean;
  /** True once the first-run setup screen has been completed. */
  setupDone: boolean;
  completeSetup: () => void;
  /** True when a hosted sign-in session exists. */
  hasSession: boolean;
  clearError: () => void;
  preview: boolean;
  view: ViewId;
  setView: (view: ViewId) => void;
  conversations: ConversationRecord[];
  projects: ProjectRecord[];
  projectFiles: ProjectFileRecord[];
  projectFilter: string;
  setProjectFilter: (filter: string) => void;
  createProject: () => void;
  saveProject: (id: string, patch: { name?: string; instructions?: string }) => string | null;
  deleteProject: (id: string) => void;
  pinProjectFile: (projectId: string, file: { name: string; text: string; bytes: number }) => string | null;
  unpinProjectFile: (id: string) => void;
  moveConversation: (id: string, projectId: string | null) => void;
  tasks: TaskRecord[];
  saveTask: (input: { name: string; prompt: string; kind: TaskKind; cron?: string; runAt?: number | null; projectId?: string | null }) => string | null;
  setTaskEnabled: (id: string, enabled: boolean) => void;
  deleteTask: (id: string) => void;
  runTaskNow: (id: string) => void;
  cancelTask: (id: string) => void;
  startBackground: (prompt: string) => string | null;
  activeId: string | null;
  messages: StoredMessage[];
  draft: string;
  researchSteps: ResearchStep[] | null;
  busy: boolean;
  error: string | null;
  taskUsage: Usage;
  rate: PriceRate;
  /** True when the rate comes from the built-in estimated table, not the user's own rates. */
  rateEstimated: boolean;
  provider: ReturnType<typeof getProvider>;
  modelLabel: string;
  /** Model picked for the active chat (header picker), or null for the global default. */
  conversationModel: string | null;
  setConversationModel: (id: string, model: string) => void;
  /** Models the header picker offers for the current provider. */
  modelOptions: string[];
  refreshModels: () => Promise<void>;
  /** What the last hosted reply cost, in cents (null for BYO turns). */
  lastReplyCostCents: number | null;
  /** Context sent on the last turn (null before the first turn). */
  contextInfo: { sent: number; total: number; dropped: number } | null;
  /** Set when a turn fell back to another model after a 503/5xx. */
  fallbackNote: string | null;
  searchHistory: (query: string) => MessageSearchHit[];
  pending: PendingApproval | null;
  send: (text: string, payload?: { images?: ImageAttachment[]; files?: FileAttachment[]; research?: boolean; draw?: boolean }) => Promise<void>;
  stop: () => void;
  /** Re-run the turn for the last user message (it is already persisted). */
  retryLast: () => Promise<void>;
  /** Drop the last assistant reply and re-run the turn. */
  regenerateLast: () => Promise<void>;
  transcribe: (audio: Blob, durationSeconds?: number) => Promise<string>;
  speak: (id: string, text: string) => Promise<void>;
  stopSpeaking: () => void;
  speakingId: string | null;
  mintVoiceSecret: () => Promise<string>;
  answerVoiceTool: (call: import("./lib/voice").VoiceFunctionCall) => Promise<string>;
  appendVoiceLine: (role: "user" | "assistant", text: string) => void;
  openConversation: (id: string) => void;
  newChat: () => void;
  deleteConversation: (id: string) => void;
  memories: MemoryRecord[];
  saveMemory: (input: { id?: string; title: string; body: string; projectId?: string | null }) => string | null;
  deleteMemory: (id: string) => void;
  routines: RoutineRecord[];
  saveRoutine: (input: { id?: string; name: string; cron: string; prompt: string }) => string | null;
  setRoutineEnabled: (id: string, enabled: boolean) => void;
  deleteRoutine: (id: string) => void;
  runRoutineNow: (id: string) => Promise<void>;
  servers: McpServerConfig[];
  tools: CatalogTool[];
  toolError: string | null;
  refreshTools: () => Promise<void>;
  saveServer: (server: McpServerConfig) => void;
  deleteServer: (id: string) => void;
  computerStatus: ComputerStatus;
  screenshot: string | null;
  refreshComputer: () => Promise<void>;
  startComputer: () => Promise<void>;
  stopComputer: () => Promise<void>;
  computerShell: (command: string) => Promise<string>;
  /** Folders on this computer the user shared with Polyagent. */
  localFolders: GrantedFolder[];
  /** Share a folder. Returns a plain-language error, or null when it worked. */
  grantLocalFolder: (path: string) => Promise<string | null>;
  /** Stop sharing a folder. One click, immediate. */
  revokeLocalFolder: (path: string) => void;
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => void;
  saveKey: (account: string, secret: string) => Promise<void>;
  clearKey: (account: string) => Promise<void>;
  keyStatus: Record<string, boolean>;
  refreshKeyStatus: () => Promise<void>;
  /** True when chat is paid with hosted Poly credits: hosted provider (OpenAI proxy), no BYO key, signed in. */
  hostedMode: boolean;
  /** Remaining hosted balance in cents, when signed in and the server answers. */
  creditBalanceCents: number | null;
  refreshCreditBalance: () => Promise<void>;
  /** Open the top-up pay page in the system browser. */
  openTopUp: () => Promise<void>;
  /** Latest live read of the saved agent wallet, when one is saved. */
  walletView: WalletView | null;
  /** "none" until an address is saved; "error" when the read failed. */
  walletStatus: "none" | "loading" | "ready" | "error";
  /** Plain-language reason the last wallet read failed, when it did. */
  walletError: string | null;
  /** Re-read the saved agent wallet now. Silent when none is saved. */
  refreshWallet: () => Promise<void>;
  /** A message kept for re-send after the proxy refused the reserve. */
  blockedDraft: string | null;
  clearBlockedDraft: () => void;
  accountEmail: string | null;
  syncNote: string | null;
  requestMagicLink: (email: string) => Promise<string | null>;
  verifySignIn: (email: string, code: string) => Promise<string | null>;
  signOutAccount: () => Promise<void>;
  saveSyncPassphrase: (passphrase: string) => Promise<string | null>;
  syncNow: () => Promise<string | null>;
  clearSyncedKeys: () => Promise<string | null>;
  openGithubSignIn: () => Promise<string | null>;
  walletWrites: boolean;
  checkUpdates: () => Promise<string>;
  costLabel: string;
  burst: number;
}

const Ctx = createContext<AgentApi | null>(null);

export function useAgent(): AgentApi {
  const value = useContext(Ctx);
  if (!value) throw new Error("Polyagent is not ready.");
  return value;
}

export function PolyagentProvider({ children }: { children: ReactNode }) {
  const storeRef = useRef<MemoryStore | null>(null);
  const settingsRef = useRef<Settings>(DEFAULT_SETTINGS);
  const busyRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const taskBusyRef = useRef(false);
  const taskAbortRef = useRef<AbortController | null>(null);
  const approvalTail = useRef<Promise<void>>(Promise.resolve());
  const projectFilterRef = useRef("all");
  const toolsRef = useRef<CatalogTool[]>([]);
  const serversRef = useRef<McpServerConfig[]>([]);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const [bootSettled, setBootSettled] = useState(false);
  const [view, setView] = useState<ViewId>("chat");
  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [projectFiles, setProjectFiles] = useState<ProjectFileRecord[]>([]);
  const [projectFilter, setProjectFilterState] = useState("all");
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [researchSteps, setResearchSteps] = useState<ResearchStep[] | null>(null);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const speechRef = useRef<HTMLAudioElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taskUsage, setTaskUsage] = useState<Usage>(EMPTY_USAGE);
  const [pending, setPending] = useState<PendingApproval | null>(null);
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [routines, setRoutines] = useState<RoutineRecord[]>([]);
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [tools, setTools] = useState<CatalogTool[]>([]);
  const [toolError, setToolError] = useState<string | null>(null);
  const [computerStatus, setComputerStatus] = useState<ComputerStatus>({
    status: "needs_key",
    message: COMPUTER_SETUP_MESSAGE,
  });
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [localFolders, setLocalFolders] = useState<GrantedFolder[]>([]);
  const localFoldersRef = useRef<GrantedFolder[]>([]);
  /** Fresh grants on every call, so a revoke in Settings takes effect at once. */
  const localFiles = useMemo(
    () => new LocalFiles(new TauriLocalFilesBackend(), () => localFoldersRef.current),
    [],
  );
  const [keyStatus, setKeyStatus] = useState<Record<string, boolean>>({});
  const [hasSession, setHasSession] = useState(false);
  const [creditBalanceCents, setCreditBalanceCents] = useState<number | null>(null);
  const [blockedDraft, setBlockedDraft] = useState<string | null>(null);
  const [accountEmail, setAccountEmail] = useState<string | null>(null);
  const [syncNote, setSyncNote] = useState<string | null>(null);
  const [burst, setBurst] = useState(0);
  const [modelOptions, setModelOptions] = useState<string[]>([...HOSTED_MODELS]);
  const [lastReplyCostCents, setLastReplyCostCents] = useState<number | null>(null);
  const [contextInfo, setContextInfo] = useState<{ sent: number; total: number; dropped: number } | null>(null);
  const [fallbackNote, setFallbackNote] = useState<string | null>(null);
  const activeRef = useRef<string | null>(null);

  const persist = useCallback(() => {
    const store = storeRef.current;
    if (!store) return;
    void writeDatabase(store.export());
  }, []);

  const reloadLists = useCallback(() => {
    const store = storeRef.current;
    if (!store) return;
    setConversations(store.listConversations());
    setMemories(store.listMemories());
    setRoutines(store.listRoutines());
    setProjects(store.listProjects());
    setTasks(store.listTasks());
    const filter = projectFilterRef.current;
    setProjectFiles(filter !== "all" && filter !== "none" ? store.listProjectFiles(filter) : []);
    const parsed = store.listMcpServers().map(parseServer);
    serversRef.current = parsed;
    setServers(parsed);
    if (activeRef.current) setMessages(store.listMessages(activeRef.current));
  }, []);

  const computer = useMemo<CloudComputer>(() => {
    if (!inTauri()) return new SetupComputer(`${COMPUTER_SETUP_MESSAGE} Open the desktop app to run the sandbox host.`);
    return new E2bDesktopComputer({ call: computerCall });
  }, []);

  const refreshKeyStatus = useCallback(async () => {
    const provider = getProvider(settingsRef.current.providerId);
    const accounts = [provider.keyAccount, "polypad", "e2b", "wallet:owner", "wallet:token"];
    const pairs = await Promise.all(accounts.map(async (account) => [account, await keychainHas(account)] as const));
    setKeyStatus(Object.fromEntries(pairs));
  }, []);

  /**
   * Models for the header picker. The hosted provider without a BYO
   * key is hosted, so the list is the server allowlist; otherwise ask
   * the provider's
   * /models endpoint and fall back to the curated list.
   */
  const refreshModels = useCallback(async () => {
    const settingsNow = settingsRef.current;
    const provider = getProvider(settingsNow.providerId);
    const hasByoKey = await keychainHas(provider.keyAccount).catch(() => false);
    if (provider.id === "xai" && !hasByoKey) {
      setModelOptions([...HOSTED_MODELS]);
      return;
    }
    const key = await keychainGet(provider.keyAccount).catch(() => null);
    setModelOptions(await fetchProviderModels({ provider, apiKey: key, customBaseUrl: settingsNow.customBaseUrl }));
  }, []);

  /**
   * Refresh the hosted Poly credits balance with the session token.
   * Silent on every failure: a failed poll keeps the last known
   * balance and never signs the user out.
   */
  const refreshCreditBalance = useCallback(async () => {
    const token = await keychainGet(SESSION_ACCOUNT).catch(() => null);
    if (!token) {
      setCreditBalanceCents(null);
      return;
    }
    const balance = await fetchHostedBalance(
      settingsRef.current.accountBaseUrl || DEFAULT_SETTINGS.accountBaseUrl,
      token,
    ).catch(() => null);
    if (balance) setCreditBalanceCents(balance.balanceCents);
  }, []);

  /**
   * Live-read the saved agent wallet (Arbitrum, public RPC, read-only).
   * Silent when no address is saved; a failed read keeps the last good
   * view and records a plain-language error for the strip. Never throws.
   */
  const [walletView, setWalletView] = useState<WalletView | null>(null);
  const [walletStatus, setWalletStatus] = useState<"none" | "loading" | "ready" | "error">("none");
  const [walletError, setWalletError] = useState<string | null>(null);
  const walletBusyRef = useRef(false);
  const refreshWallet = useCallback(async () => {
    const address = settingsRef.current.agentWalletAddress.trim();
    if (!address) {
      setWalletView(null);
      setWalletStatus("none");
      setWalletError(null);
      return;
    }
    if (walletBusyRef.current) return;
    walletBusyRef.current = true;
    setWalletStatus((current) => (current === "ready" ? current : "loading"));
    try {
      const view = await readWallet({ address, rpcUrl: settingsRef.current.arbitrumRpc });
      setWalletView(view);
      setWalletStatus("ready");
      setWalletError(null);
    } catch (err) {
      setWalletStatus("error");
      setWalletError(err instanceof Error ? err.message : "Couldn't read the wallet right now.");
    } finally {
      walletBusyRef.current = false;
    }
  }, []);
  const refreshWalletRef = useRef(refreshWallet);
  refreshWalletRef.current = refreshWallet;

  /**
   * Hosted voice/image applies when chat itself is hosted: the
   * hosted provider with no stored key and a Polyagent session. A stored key
   * always wins (BYO voice/image, unmetered). The session token is
   * read fresh each call so signing out mid-session cannot reuse one.
   */
  const useHostedVoice = useCallback(async (): Promise<string | null> => {
    const provider = getProvider(settingsRef.current.providerId);
    if (provider.id !== "xai") return null;
    if (await keychainHas(provider.keyAccount).catch(() => false)) return null;
    return keychainGet(SESSION_ACCOUNT).catch(() => null);
  }, []);

  /** Open the top-up pay page in the system browser, like connector login. */
  const openTopUp = useCallback(async () => {
    const sessionToken = await keychainGet(SESSION_ACCOUNT).catch(() => null);
    const url = hostedPayUrl(settingsRef.current.accountBaseUrl || DEFAULT_SETTINGS.accountBaseUrl, sessionToken);
    try {
      await openExternal(url);
    } catch (err) {
      if (inTauri()) {
        setSyncNote(err instanceof Error ? err.message : "Could not open the top-up page in your browser.");
      } else {
        window.open(url, "_blank", "noopener");
      }
    }
  }, []);

  const clearBlockedDraft = useCallback(() => setBlockedDraft(null), []);

  const refreshComputer = useCallback(async () => {
    setComputerStatus(await computer.status());
  }, [computer]);

  const ask = useCallback((name: string, args: unknown, decision: ApprovalDecision, signal?: AbortSignal) => {
    if (!decision.requiresApproval) return Promise.resolve(true);
    if (signal?.aborted) return Promise.resolve(false);
    let resolveResult: (allowed: boolean) => void = () => {};
    const result = new Promise<boolean>((resolve) => {
      resolveResult = resolve;
    });
    const previous = approvalTail.current;
    approvalTail.current = result.then(() => undefined, () => undefined);
    void previous.then(() => {
      if (signal?.aborted) {
        resolveResult(false);
        return;
      }
      let settled = false;
      const finish = (allowed: boolean) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        setPending(null);
        resolveResult(allowed);
        // A decided approval may have moved money: re-read the wallet
        // so the strip and the next approval show fresh numbers.
        void refreshWalletRef.current();
      };
      const onAbort = () => finish(false);
      signal?.addEventListener("abort", onAbort, { once: true });
      setPending({
        decision,
        name,
        args,
        approve: () => {
          setBurst((count) => count + 1);
          finish(true);
        },
        deny: () => finish(false),
      });
      void notify("Polyagent needs approval", `${decision.kind}: ${name}`);
      setView("chat");
    });
    return result;
  }, []);

  const loadTools = useCallback(async () => {
    const catalog: CatalogTool[] = [];
    const errors: string[] = [];
    for (const server of serversRef.current.filter((item) => item.enabled)) {
      try {
        const listed = enabledTools(await listServerTools(server), server.disabledTools);
        for (const tool of listed) {
          catalog.push({ ...tool, serverId: server.id, publicName: publicToolName(server.id, tool.name) });
        }
      } catch (err) {
        errors.push(`${server.name}: ${err instanceof Error ? err.message : "unreachable"}`);
      }
    }
    toolsRef.current = catalog;
    setTools(catalog);
    setToolError(errors.length ? errors.join(" ") : null);
  }, []);

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const stopSpeaking = useCallback(() => {
    speechRef.current?.pause();
    speechRef.current = null;
    setSpeakingId(null);
  }, []);

  const speak = useCallback(async (id: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (speakingId === id) {
      stopSpeaking();
      return;
    }
    // Hosted read-aloud: metered per character through Poly credits.
    // The proxy 503s with a plain-language "isn't set up yet" message
    // when TTS pricing is not configured — surfaced as-is.
    const hostedToken = await useHostedVoice();
    if (hostedToken) {
      const spoken = await speakHostedText({
        baseUrl: settingsRef.current.accountBaseUrl || DEFAULT_SETTINGS.accountBaseUrl,
        sessionToken: hostedToken,
        text: trimmed,
        voiceId: settingsRef.current.voiceId,
        speed: settingsRef.current.voiceSpeed,
      });
      stopSpeaking();
      const bytes = Uint8Array.from(atob(spoken.audioBase64), (char) => char.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: spoken.mimeType }));
      const audio = new Audio(url);
      speechRef.current = audio;
      setSpeakingId(id);
      audio.onended = () => {
        URL.revokeObjectURL(url);
        if (speechRef.current === audio) {
          speechRef.current = null;
          setSpeakingId(null);
        }
      };
      await audio.play();
      void refreshCreditBalance();
      return;
    }
    const provider = getProvider(settingsRef.current.providerId);
    if (provider.id !== "xai") throw new Error("Read-aloud uses an xAI key. Switch the provider to xAI Grok.");
    const key = await keychainGet(provider.keyAccount);
    if (!key) throw new Error(`Add a ${provider.label} API key in Settings.`);
    const request = buildTtsRequest({
      text: trimmed,
      voiceId: settingsRef.current.voiceId,
      speed: settingsRef.current.voiceSpeed,
    });
    const response = await fetch(request.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(request.body),
    });
    if (!response.ok) throw new Error(`Read-aloud failed (${response.status}).`);
    stopSpeaking();
    const url = URL.createObjectURL(await response.blob());
    const audio = new Audio(url);
    speechRef.current = audio;
    setSpeakingId(id);
    audio.onended = () => {
      URL.revokeObjectURL(url);
      if (speechRef.current === audio) {
        speechRef.current = null;
        setSpeakingId(null);
      }
    };
    await audio.play();
  }, [speakingId, stopSpeaking, useHostedVoice, refreshCreditBalance]);

  const transcribe = useCallback(async (audio: Blob, durationSeconds?: number) => {
    // Hosted transcription: metered per minute of audio through Poly
    // credits. durationSeconds comes from the recording session; the
    // server measures the audio itself and bills the verified length
    // (see lib/credits/voice-image.ts).
    const hostedToken = await useHostedVoice();
    if (hostedToken) {
      const result = await transcribeHostedAudio({
        baseUrl: settingsRef.current.accountBaseUrl || DEFAULT_SETTINGS.accountBaseUrl,
        sessionToken: hostedToken,
        audio,
        durationSeconds,
      });
      if (!result.text) throw new Error("No speech was heard.");
      void refreshCreditBalance();
      return result.text;
    }
    const provider = getProvider(settingsRef.current.providerId);
    if (provider.id !== "xai") throw new Error("Transcription uses an xAI key. Switch the provider to xAI Grok.");
    const key = await keychainGet(provider.keyAccount);
    if (!key) throw new Error(`Add a ${provider.label} API key in Settings.`);
    const text = await transcribeAudio({ apiKey: key, audio });
    if (!text) throw new Error("No speech was heard.");
    return text;
  }, [useHostedVoice, refreshCreditBalance]);

  const mintVoiceSecret = useCallback(async () => {
    const provider = getProvider(settingsRef.current.providerId);
    if (provider.id !== "xai") throw new Error("Hands-free voice uses an xAI key. Switch the provider to xAI Grok.");
    const key = await keychainGet(provider.keyAccount);
    if (!key) throw new Error(`Add a ${provider.label} API key in Settings.`);
    return mintClientSecret({ apiKey: key });
  }, []);

  const answerVoiceTool = useCallback(async (call: VoiceFunctionCall) => {
    const store = storeRef.current;
    const settled = await settleVoiceCall({
      call,
      approve: async (name, args) => {
        const tool = toolsRef.current.find((item) => item.publicName === name);
        const decision = classifyToolCall({
          name: tool?.name ?? name,
          description: tool?.description,
          readOnlyHint: tool?.readOnlyHint,
          arguments: args,
        });
        return ask(name, args, decision);
      },
      execute: async (toolCall, args) => {
        if (!store) return "Memory is not open.";
        const voiceProject = activeRef.current
          ? store.listConversations().find((item) => item.id === activeRef.current)?.projectId ?? null
          : null;
        const builtin = await executeBuiltin(toolCall.name, args, {
          memory: store,
          computer,
          localFiles,
          projectId: voiceProject,
          onScreenshot: (image) => setScreenshot(image),
        });
        if (builtin != null) {
          reloadLists();
          persist();
          return builtin;
        }
        const tool = toolsRef.current.find((item) => item.publicName === toolCall.name);
        if (!tool) return `Unknown tool ${toolCall.name}.`;
        const server = serversRef.current.find((item) => item.id === tool.serverId);
        if (!server) return "That tool's server is gone.";
        return callServerTool(server, tool.name, args);
      },
    });
    return settled.output;
  }, [ask, computer, localFiles, persist, reloadLists]);

  const appendVoiceLine = useCallback((role: "user" | "assistant", text: string) => {
    const store = storeRef.current;
    const id = activeRef.current;
    const trimmed = text.trim();
    if (!store || !id || !trimmed) return;
    store.appendMessage({ conversationId: id, role, content: trimmed });
    reloadLists();
    persist();
  }, [persist, reloadLists]);

  const runPrompt = useCallback(async (conversationId: string, options?: { background?: boolean; onStatus?: (status: "waiting" | "running") => void }) => {
    const store = storeRef.current;
    if (!store) return;
    const background = options?.background === true;
    const controller = new AbortController();
    if (background) taskAbortRef.current = controller;
    else {
      abortRef.current = controller;
      busyRef.current = true;
      setBusy(true);
      setError(null);
      setTaskUsage(EMPTY_USAGE);
    }
    const settingsNow = settingsRef.current;
    const provider = getProvider(settingsNow.providerId);
    let streamed = "";
    let usedHosted = false;
    try {
      const prior = store.listMessages(conversationId);
      const conversation = store.listConversations().find((item) => item.id === conversationId);
      // Model for this turn: the chat's own pick first, then the global
      // override, then the provider default. A provider switch never
      // clears a chat's pick.
      const model = conversation?.model?.trim() || settingsNow.model.trim() || provider.defaultModel;
      // Context cap: only the tail of the history goes to the model.
      // Older turns become a rolling summary note, stored for the
      // next turn so the thread survives the cap.
      const plan = capHistory(prior.map(storedToChat), {
        priorSummary: store.getSetting(`contextSummary:${conversationId}`),
      });
      if (plan.summary) store.setSetting(`contextSummary:${conversationId}`, plan.summary);
      if (!background) {
        setContextInfo({ sent: plan.sentCount, total: plan.totalCount, dropped: plan.droppedCount });
        setFallbackNote(null);
      }
      const history = plan.messages;
      const toolDefs: ToolDefinition[] = [
        ...BUILTIN_TOOLS,
        // Polypad tools get the catalogue's plain-language description
        // when one exists, so the model offers them by what they do in
        // plain words instead of the raw server text.
        ...toolsRef.current.map((tool) => ({
          name: tool.publicName,
          description: plainDescriptionForPolypadTool(tool.name) ?? tool.description,
          parameters: tool.inputSchema,
        })),
      ];
      const writes = walletWritesEnabled(readWalletBuildFlag(import.meta.env), settingsNow.walletWrites);
      const project = conversation?.projectId ? store.listProjects().find((item) => item.id === conversation.projectId) ?? null : null;
      const pinned = project ? store.listProjectFiles(project.id) : [];
      const lastUser = [...history].reverse().find((message) => message.role === "user");
      // No BYO key on the hosted provider: chat is hosted and paid
      // with Poly credits. The proxy is chosen per turn, so adding a
      // key in Settings switches the next turn back to direct provider
      // calls with no restart.
      const useHosted = !(await keychainHas(provider.keyAccount)) && Boolean(await keychainGet(SESSION_ACCOUNT).catch(() => null));
      usedHosted = useHosted;
      // Hosted turns only offer read-only Polypad and local REST tools to
      // the model. Anything non-read-only is never sent, so it can never be
      // auto-run; the approval dialog still guards the execute path.
      // Local REST tools run on the desktop either way — the token never
      // leaves this machine — so hosted turns can offer them too.
      const hostedToolDefs: ToolDefinition[] = toolsRef.current
        .filter(
          (tool) =>
            (tool.serverId === "polypad" ||
              isGoogleServerId(tool.serverId) ||
              isTelegramServerId(tool.serverId) ||
              isDiscordServerId(tool.serverId) ||
              isLinearServerId(tool.serverId) ||
              isSpotifyServerId(tool.serverId)) &&
            tool.readOnlyHint === true,
        )
        .map((tool) => ({
          name: tool.publicName,
          description: plainDescriptionForPolypadTool(tool.name) ?? tool.description,
          parameters: tool.inputSchema,
        }));
      const fallbackModel = fallbackModelFor(provider.id);
      const onDelta = (text: string) => {
        streamed += text;
        if (activeRef.current === conversationId) setDraft(streamed);
      };
      // One completer per model per turn, so the BYO Responses path
      // keeps its previous_response_id chain across tool steps.
      const completers = new Map<string, (messages: ChatMessage[], tools: ToolDefinition[]) => Promise<CompletionChunk>>();
      const xaiCompleter = (modelToUse: string) => {
        const cached = completers.get(modelToUse);
        if (cached) return cached;
        const created = useHosted
          ? hostedResponsesCompleter({
              baseUrl: settingsNow.accountBaseUrl || DEFAULT_SETTINGS.accountBaseUrl,
              provider,
              model: modelToUse,
              // Same live-search toggle as the BYO path: the proxy
              // adds OpenAI's server-side search tools and meters them.
              webSearch: settingsNow.webSearch,
              signal: controller.signal,
              getSessionToken: () => keychainGet(SESSION_ACCOUNT),
              onDelta,
            })
          : responsesCompleter({
              provider,
              model: modelToUse,
              customBaseUrl: settingsNow.customBaseUrl,
              webSearch: settingsNow.webSearch,
              signal: controller.signal,
              getApiKey: () => keychainGet(provider.keyAccount),
              onDelta,
            });
        completers.set(modelToUse, created);
        return created;
      };
      const doTurn = () => runTurn({
        messages: [
          {
            role: "system",
            content: systemPrompt({
              memories: relevantMemories(scopedMemories(store.listMemories(), conversation?.projectId ?? null), lastUser?.content ?? ""),
              walletWrites: writes,
              project: project ? { name: project.name, instructions: project.instructions, files: pinned } : null,
              localFolders: localFoldersRef.current.map((folder) => folder.path),
              hosted: useHosted,
            }),
          },
          ...(plan.summary ? [{ role: "system", content: plan.summary } as ChatMessage] : []),
          ...history,
        ],
        tools: toolDefs,
        signal: controller.signal,
        complete: async (chat, toolsForModel) => {
          streamed = "";
          const tryModel = async (modelToUse: string): Promise<CompletionChunk> => {
            if (provider.id === "xai" || useHosted) {
              const hostedModel = useHosted && provider.id !== "xai" && !HOSTED_MODELS.includes(modelToUse) ? HOSTED_MODELS[0] : modelToUse;
              return xaiCompleter(hostedModel)(chat, useHosted ? hostedToolDefs : toolsForModel);
            }
            return completeChat({
              provider,
              model: modelToUse,
              customBaseUrl: settingsNow.customBaseUrl,
              messages: chat,
              tools: toolsForModel,
              signal: controller.signal,
              onDelta,
            });
          };
          try {
            const chunk = await tryModel(model);
            if (activeRef.current === conversationId) setDraft("");
            return chunk;
          } catch (err) {
            // 503/5xx: one retry on the provider's fallback model, then
            // the original failure is surfaced honestly.
            if (fallbackModel && fallbackModel !== model && isServerError(err) && !controller.signal.aborted) {
              streamed = "";
              if (activeRef.current === conversationId) setDraft("");
              try {
                const chunk = await tryModel(fallbackModel);
                if (!background) setFallbackNote(`The ${model} request failed, so this reply used ${fallbackModel}.`);
                if (activeRef.current === conversationId) setDraft("");
                return chunk;
              } catch {
                throw err;
              }
            }
            throw err;
          }
        },
        approve: async (call, decision, args) => {
          if (taskToolPolicy(decision) === "allow") return true;
          options?.onStatus?.("waiting");
          try {
            return await ask(call.name, args, decision, controller.signal);
          } finally {
            options?.onStatus?.("running");
          }
        },
        classify: (call, args) => {
          if (isBuiltin(call.name)) return classifyToolCall({ name: call.name, arguments: args });
          const tool = toolsRef.current.find((item) => item.publicName === call.name);
          return classifyToolCall({
            name: tool?.name ?? call.name,
            description: tool?.description,
            readOnlyHint: tool?.readOnlyHint,
            arguments: args,
          });
        },
        execute: async (call, args) => {
          if (controller.signal.aborted) throw abortError();
          const builtin = await executeBuiltin(call.name, args, {
            memory: store,
            computer,
            localFiles,
            projectId: conversation?.projectId ?? null,
            onScreenshot: (image) => setScreenshot(image),
          });
          if (builtin != null) {
            reloadLists();
            persist();
            return builtin;
          }
          const tool = toolsRef.current.find((item) => item.publicName === call.name);
          if (!tool) return `Unknown tool ${call.name}.`;
          const server = serversRef.current.find((item) => item.id === tool.serverId);
          if (!server) return "That tool's server is gone.";
          const result = await callServerTool(server, tool.name, args);
          // Polypad results render in place: the plain summary (amount,
          // fee, Verified status, fund value per share, job id, balances)
          // rides along with the raw result so the model shows the
          // numbers that matter instead of a JSON dump.
          if (server.id === "polypad" || server.url === POLYPAD_MCP_URL) {
            const summary = summarizePolypadResult(tool.name, result);
            if (summary) return `${result}\n\nPlain summary: ${summary}`;
          }
          return result;
        },
      });
      // One automatic retry with backoff on network/5xx errors only —
      // never on 401/402/denials. A failed turn persisted nothing, so
      // the retry is a clean re-run.
      let result: Awaited<ReturnType<typeof runTurn>> | null = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          result = await doTurn();
          break;
        } catch (err) {
          if (attempt === 0 && isRetryableError(err) && !controller.signal.aborted) {
            streamed = "";
            if (activeRef.current === conversationId) setDraft("");
            await sleep(1200);
            continue;
          }
          throw err;
        }
      }
      if (!result) throw new Error("The turn failed.");
      const added = result.messages.slice(1 + (plan.summary ? 1 : 0) + history.length);
      const lastAssistant = [...added].reverse().find((message) => message.role === "assistant");
      for (const message of added) {
        if (message.role === "system") continue;
        const role = message.role === "tool" || message.role === "assistant" || message.role === "user" ? message.role : "assistant";
        store.appendMessage({
          conversationId,
          role,
          content: message.content,
          toolCalls: message.toolCalls ? JSON.stringify(message.toolCalls) : null,
          toolCallId: message.toolCallId ?? null,
          promptTokens: message === lastAssistant ? result.usage.promptTokens : 0,
          completionTokens: message === lastAssistant ? result.usage.completionTokens : 0,
          citations: message === lastAssistant ? result.citations : undefined,
          stopped: result.stopped && message === lastAssistant,
        });
      }
      if (!background) setTaskUsage(result.usage);
      if (usedHosted) setLastReplyCostCents(result.costCents);
      if (typeof result.balanceCents === "number") setCreditBalanceCents(result.balanceCents);
      reloadLists();
      persist();
      if (!background && !usedHosted && settingsNow.autoSpeak && lastAssistant?.content.trim()) void speak("latest", lastAssistant.content);
    } catch (err) {
      if (isInsufficientBalanceError(err)) {
        // Keep the draft, stay signed in, do not call OpenAI. The last
        // user message is the draft; the person sends it again after
        // topping up. Background runs never open a browser.
        const lastUser = [...store.listMessages(conversationId)].reverse().find((message) => message.role === "user");
        if (lastUser?.content.trim()) setBlockedDraft(lastUser.content);
        if (background) throw err;
        setError("Your Poly credits balance is too low to reserve this reply. The pay page opened in your browser — top up, then send the same message again. Nothing was sent to OpenAI and you are still signed in.");
        void openTopUp();
        void refreshCreditBalance();
      } else if (!isAbortError(err) && !controller.signal.aborted) {
        const raw = err instanceof Error ? err.message : "The turn failed.";
        const message = /api key|rejected the|unauthorized|401|403/i.test(raw)
          ? "That didn't work — check your key and try again."
          : raw;
        if (!background || activeRef.current === conversationId) setError(message);
        if (background) throw err;
      }
      if (background && (isAbortError(err) || controller.signal.aborted)) throw err;
    } finally {
      if (background) {
        if (taskAbortRef.current === controller) taskAbortRef.current = null;
      } else {
        if (abortRef.current === controller) abortRef.current = null;
        busyRef.current = false;
        setBusy(false);
        setDraft("");
        setResearchSteps(null);
      }
      if (usedHosted) void refreshCreditBalance();
    }
  }, [ask, computer, localFiles, openTopUp, persist, refreshCreditBalance, reloadLists, speak]);

  /** Retry: the last user message is already persisted, so re-run the turn. */
  const retryLast = useCallback(async () => {
    const id = activeRef.current;
    const store = storeRef.current;
    if (!id || !store || busyRef.current) return;
    const lastUser = [...store.listMessages(id)].reverse().find((message) => message.role === "user");
    if (!lastUser) return;
    await runPrompt(id);
  }, [runPrompt]);

  /** Regenerate: drop the last assistant reply (and its tool calls), then re-run. */
  const regenerateLast = useCallback(async () => {
    const id = activeRef.current;
    const store = storeRef.current;
    if (!id || !store || busyRef.current) return;
    const messages = store.listMessages(id);
    const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant");
    if (!lastAssistant) {
      await runPrompt(id);
      return;
    }
    store.deleteMessagesFrom(id, lastAssistant.id);
    reloadLists();
    persist();
    await runPrompt(id);
  }, [persist, reloadLists, runPrompt]);

  const setConversationModel = useCallback((id: string, model: string) => {
    const store = storeRef.current;
    if (!store) return;
    store.setConversationModel(id, model.trim() || null);
    reloadLists();
    persist();
  }, [persist, reloadLists]);

  const searchHistory = useCallback((query: string): MessageSearchHit[] => {
    const store = storeRef.current;
    if (!store) return [];
    return store.searchMessages(query);
  }, []);

  const runDraw = useCallback(async (conversationId: string, prompt: string) => {
    const store = storeRef.current;
    if (!store) return;
    const controller = new AbortController();
    abortRef.current = controller;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const settingsNow = settingsRef.current;
    const provider = getProvider(settingsNow.providerId);
    try {
      // Hosted draw: one flat per-image price through Poly credits.
      // The proxy 503s with a plain-language "isn't set up yet"
      // message when image pricing is not configured.
      const hostedToken = await useHostedVoice();
      if (hostedToken) {
        const result = await generateHostedImage({
          baseUrl: settingsNow.accountBaseUrl || DEFAULT_SETTINGS.accountBaseUrl,
          sessionToken: hostedToken,
          prompt,
          signal: controller.signal,
        });
        store.appendMessage({
          conversationId,
          role: "assistant",
          content: `Here's your image — $${(result.costCents / 100).toFixed(2)} in Poly credits.`,
          generatedImages: [result.image],
        });
        reloadLists();
        persist();
        void refreshCreditBalance();
        return;
      }
      if (provider.id !== "xai") throw new Error("Image generation uses an xAI key. Switch the provider to xAI Grok.");
      const key = await keychainGet(provider.keyAccount);
      if (!key) throw new Error(`Add a ${provider.label} API key in Settings.`);
      const image = await generateImage({ apiKey: key, prompt, signal: controller.signal });
      store.appendMessage({
        conversationId,
        role: "assistant",
        content: "",
        generatedImages: [image],
      });
      reloadLists();
      persist();
    } catch (err) {
      if (!isAbortError(err) && !controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "Image generation failed.");
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      busyRef.current = false;
      setBusy(false);
      setDraft("");
    }
  }, [persist, reloadLists, useHostedVoice, refreshCreditBalance]);

  const runResearchTurn = useCallback(async (conversationId: string) => {
    const store = storeRef.current;
    if (!store) return;
    const controller = new AbortController();
    abortRef.current = controller;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setTaskUsage(EMPTY_USAGE);
    setResearchSteps([]);
    const settingsNow = settingsRef.current;
    const provider = getProvider(settingsNow.providerId);
    try {
      if (provider.id !== "xai") throw new Error("Research mode uses xAI web search. Switch the provider to xAI Grok.");
      const prior = store.listMessages(conversationId);
      const lastUser = [...prior].reverse().find((message) => message.role === "user");
      const question = lastUser?.content.trim() || "Research the attached files.";
      const context = userPromptText("", lastUser?.files);
      const result = await runResearch({
        question,
        context,
        signal: controller.signal,
        onProgress: (steps) => {
          if (activeRef.current === conversationId) setResearchSteps(steps);
        },
        ask: async (call) => {
          const key = await keychainGet(provider.keyAccount);
          if (!key) throw new Error(`Add a ${provider.label} API key in Settings.`);
          const request = buildResponsesRequest({
            provider,
            model: settingsNow.model,
            messages: call.messages,
            tools: [],
            webSearch: call.webSearch,
          });
          let streamed = "";
          const collected = await streamResponses({
            url: request.url,
            apiKey: key,
            body: request.body,
            signal: controller.signal,
            onDelta: call.phase === "report"
              ? (text) => {
                  streamed += text;
                  if (activeRef.current === conversationId) setDraft(streamed);
                }
              : undefined,
          });
          return {
            content: collected.content,
            citations: collected.citations,
            usage: collected.usage,
            aborted: collected.aborted,
          };
        },
      });
      store.appendMessage({
        conversationId,
        role: "assistant",
        content: result.report,
        citations: result.citations,
        research: result.steps,
        stopped: result.stopped,
        promptTokens: result.usage.promptTokens,
        completionTokens: result.usage.completionTokens,
      });
      setTaskUsage(result.usage);
      reloadLists();
      persist();
      if (settingsNow.autoSpeak && result.report.trim()) void speak("latest", result.report);
    } catch (err) {
      if (!isAbortError(err) && !controller.signal.aborted) {
        setError(err instanceof Error ? err.message : "Research failed.");
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      busyRef.current = false;
      setBusy(false);
      setDraft("");
      setResearchSteps(null);
    }
  }, [persist, reloadLists, speak]);

  const send = useCallback(async (text: string, payload: { images?: ImageAttachment[]; files?: FileAttachment[]; research?: boolean; draw?: boolean } = {}) => {
    const store = storeRef.current;
    const trimmed = text.trim();
    const images = payload.images ?? [];
    const files = payload.files ?? [];
    if (!store || busyRef.current) return;
    if (!trimmed && images.length === 0 && files.length === 0) return;
    if (payload.draw && !trimmed) return;
    let id = activeRef.current;
    if (!id) {
      const filter = projectFilterRef.current;
      const projectId = filter !== "all" && filter !== "none" ? filter : null;
      const created = store.createConversation((trimmed || (payload.draw ? "Image" : "File")).slice(0, 48), Date.now(), undefined, projectId);
      id = created.id;
      activeRef.current = id;
      setActiveId(id);
    }
    store.appendMessage({ conversationId: id, role: "user", content: trimmed, images, files });
    reloadLists();
    persist();
    if (payload.draw) await runDraw(id, trimmed);
    else if (payload.research) await runResearchTurn(id);
    else await runPrompt(id);
  }, [persist, reloadLists, runDraw, runPrompt, runResearchTurn]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Phase 1: the local database. Only a failure here is a boot error.
      let store: MemoryStore;
      try {
        const initSqlJs = (await import("sql.js")).default;
        const wasmUrl = (await import("sql.js/dist/sql-wasm.wasm?url")).default as string;
        const SQL = await initSqlJs({ locateFile: () => wasmUrl });
        const bytes = await readDatabase();
        try {
          const db = bytes ? new SQL.Database(bytes) : new SQL.Database();
          store = MemoryStore.open(db as never);
        } catch {
          // Corrupt local DB must not brick startup: preserve it, start fresh.
          if (bytes) await backupCorruptDatabase(bytes).catch(() => {});
          store = MemoryStore.open(new SQL.Database() as never);
        }
        ensurePolypad(store);
        ensureMorningCheckin(store);
        if (cancelled) return;
        storeRef.current = store;
        const loaded = readSettings(store);
        settingsRef.current = loaded;
        setSettings(loaded);
        const folders = parseGrantedFolders(store.getSetting(LOCAL_FOLDERS_SETTING));
        localFoldersRef.current = folders;
        setLocalFolders(folders);
        reloadLists();
        const existing = store.listConversations()[0];
        if (existing) {
          activeRef.current = existing.id;
          setActiveId(existing.id);
          setMessages(store.listMessages(existing.id));
        }
        setBooting(false);
      } catch (err) {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : "Could not open the local database.");
          setBooting(false);
          setBootSettled(true);
        }
        return;
      }
      // Phase 2: keychain + session. The Setup gate waits for this so a
      // signed-in user never sees Setup flash, but it is time-bounded and
      // non-fatal: a hung or failing keychain must not hang or brick an
      // app whose database opened fine.
      await withTimeout(
        (async () => {
          await refreshKeyStatus().catch(() => {
            if (!cancelled) setSyncNote("Could not read saved keys from the keychain. You can keep using Polyagent; check Settings if a key looks missing.");
          });
          const savedSession = await keychainGet(SESSION_ACCOUNT).catch(() => null);
          if (cancelled) return;
          setHasSession(Boolean(savedSession));
          if (savedSession) {
            const session = await fetchSession(settingsRef.current.accountBaseUrl || DEFAULT_SETTINGS.accountBaseUrl, savedSession).catch(() => null);
            if (session && !cancelled) {
              setAccountEmail(session.email);
              store.setSetting("syncSalt", session.syncSalt);
            }
            void refreshCreditBalance();
          }
        })(),
        6_000,
        undefined,
      );
      if (!cancelled) setBootSettled(true);
      void refreshModels().catch(() => {});
      void refreshComputer();
      void loadTools();
    })();
    return () => {
      cancelled = true;
    };
  }, [loadTools, refreshComputer, refreshCreditBalance, refreshKeyStatus, refreshModels, reloadLists]);

  // The model list follows the provider (and whether a BYO key exists).
  useEffect(() => {
    void refreshModels();
  }, [settings.providerId, refreshModels]);

  // Poll the hosted balance when the person comes back to the window
  // — e.g. after topping up in the system browser. No-ops without a
  // session and never signs the user out.
  useEffect(() => {
    const onFocus = () => {
      void refreshCreditBalance();
      void refreshWallet();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshCreditBalance, refreshWallet]);

  // Keep the chat wallet strip fresh: re-read the saved wallet every
  // 30 seconds and whenever its address changes. No-ops without one.
  useEffect(() => {
    void refreshWallet();
    const timer = window.setInterval(() => {
      void refreshWallet();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [refreshWallet, settings.agentWalletAddress]);

  const selectedProjectId = useCallback((): string | null => {
    const filter = projectFilterRef.current;
    return filter !== "all" && filter !== "none" ? filter : null;
  }, []);

  const runScheduledTask = useCallback(async (taskId: string) => {
    const store = storeRef.current;
    if (!store || taskBusyRef.current) return;
    taskBusyRef.current = true;
    const task = store.listTasks().find((item) => item.id === taskId);
    if (!task || !task.enabled || task.runner !== "local" || task.status === "running" || task.status === "waiting") {
      taskBusyRef.current = false;
      return;
    }
    store.updateTask(task.id, { status: "running" });
    const conversation = store.createConversation(task.name, Date.now(), undefined, task.projectId);
    store.updateTask(task.id, { conversationId: conversation.id, status: "running" });
    store.appendMessage({ conversationId: conversation.id, role: "user", content: task.prompt });
    reloadLists();
    persist();
    try {
      await runPrompt(conversation.id, {
        background: true,
        onStatus: (status) => {
          store.updateTask(task.id, { status });
          reloadLists();
          persist();
        },
      });
      const latest = [...store.listMessages(conversation.id)].reverse().find((message) => message.role === "assistant");
      store.updateTask(task.id, {
        status: task.kind === "cron" ? "queued" : "done",
        result: (latest?.content ?? "").slice(0, 4_000),
        lastRunAt: Date.now(),
      });
      void notify(task.name, (latest?.content || "Task finished.").slice(0, 180));
    } catch (err) {
      const stopped = isAbortError(err);
      const message = stopped ? "Stopped." : err instanceof Error ? err.message : "Task failed.";
      store.updateTask(task.id, {
        status: task.kind === "cron" ? "queued" : "failed",
        result: message,
        lastRunAt: Date.now(),
      });
      void notify(task.name, message.slice(0, 180));
    } finally {
      taskBusyRef.current = false;
      reloadLists();
      persist();
    }
  }, [persist, reloadLists, runPrompt]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const store = storeRef.current;
      if (!store) return;
      const now = new Date();
      if (!busyRef.current) {
        for (const routine of store.listRoutines()) {
          if (!routineDue(routine, now)) continue;
          store.updateRoutine(routine.id, { lastRunAt: now.getTime() });
          persist();
          reloadLists();
          const conversation = store.createConversation(routine.name);
          activeRef.current = conversation.id;
          setActiveId(conversation.id);
          store.appendMessage({ conversationId: conversation.id, role: "user", content: routine.prompt });
          reloadLists();
          void runPrompt(conversation.id).then(() => {
            const latest = store.listMessages(conversation.id).filter((message) => message.role === "assistant").at(-1);
            setBurst((count) => count + 1);
            void notify(routine.name, latest?.content || "Routine finished.");
          });
          break;
        }
      }
      if (!taskBusyRef.current) {
        const due = store.listTasks().find((task) => taskDue(task, now));
        if (due) void runScheduledTask(due.id);
      }
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [persist, reloadLists, runPrompt, runScheduledTask]);

  const accountBase = useCallback(() => settingsRef.current.accountBaseUrl || DEFAULT_SETTINGS.accountBaseUrl, []);

  const runSync = useCallback(async (): Promise<string | null> => {
    const store = storeRef.current;
    if (!store) return "Memory is not open.";
    const sessionToken = await keychainGet(SESSION_ACCOUNT);
    const encodedKey = await keychainGet(SYNC_KEY_ACCOUNT);
    if (!sessionToken) return "Sign in before syncing.";
    if (!encodedKey) return "Set a sync passphrase on this device first.";
    try {
      const since = Number(store.getSetting("syncCursor") ?? "0") || 0;
      const secrets = settingsRef.current.syncSecrets
        ? (await Promise.all(OPTIONAL_SECRET_ACCOUNTS.map(async (account) => {
            const secret = await keychainGet(account);
            return secret ? { id: account, secret, updatedAt: Date.now() } : null;
          }))).filter((item): item is { id: string; secret: string; updatedAt: number } => item != null)
        : undefined;
      const result = await syncEncrypted({
        store,
        key: base64ToBytes(encodedKey),
        baseUrl: accountBase(),
        sessionToken,
        since,
        secrets,
      });
      if (settingsRef.current.syncSecrets) {
        for (const secret of result.secrets) await keychainSet(secret.id, secret.secret);
      }
      store.setSetting("syncCursor", String(result.since));
      reloadLists();
      persist();
      let note = `Synced ${result.pushed} up and ${result.pulled} down.`;
      const conflictCount = result.conflicts.length + result.pushedConflicts;
      if (conflictCount > 0) {
        note += ` ${conflictCount} sync conflict${conflictCount === 1 ? "" : "s"} — the newer version won, and the older copy is kept on the server, not deleted.`;
      }
      setSyncNote(note);
      return null;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Sync failed.";
      setSyncNote(message);
      return message;
    }
  }, [accountBase, persist, reloadLists]);

  // The 60s timer and a manual "Sync now" must never overlap: two runs
  // pushing/pulling the same store race on the sync cursor and records.
  const syncNow = useMemo(() => singleFlight(runSync), [runSync]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void (async () => {
        if (!(await keychainGet(SESSION_ACCOUNT).catch(() => null)) || !(await keychainGet(SYNC_KEY_ACCOUNT).catch(() => null))) return;
        await syncNow();
      })();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [syncNow]);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    const next = { ...settingsRef.current, ...patch };
    settingsRef.current = next;
    setSettings(next);
    writeSettings(storeRef.current, next);
    persist();
    void refreshKeyStatus();
  }, [persist, refreshKeyStatus]);

  const verifySignIn = useCallback(async (email: string, code: string): Promise<string | null> => {
    try {
      const session = await verifyMagicCode(accountBase(), email, code);
      await keychainSet(SESSION_ACCOUNT, session.sessionToken);
      storeRef.current?.setSetting("syncSalt", session.syncSalt);
      setAccountEmail(session.email);
      setHasSession(true);
      void refreshCreditBalance();
      persist();
      setSyncNote(`Signed in as ${session.email}. Set a sync passphrase to encrypt this device.`);
      return null;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not sign in.";
      setSyncNote(message);
      return message;
    }
  }, [accountBase, persist, refreshCreditBalance]);

  /**
   * GitHub sign-in that returns to the app: listen on loopback first,
   * open the broker in the system browser, and redeem the code it sends
   * back. The old flow just opened the start page and left the user on a
   * web page with no way back into Polyagent.
   */
  const openGithubSignIn = useCallback(async (): Promise<string | null> => {
    if (!inTauri()) {
      window.open(githubSignInUrl(accountBase()), "_blank", "noopener");
      return "Finish GitHub sign-in in the browser, then enter the code it shows.";
    }
    try {
      const port = await oauthListen();
      const state = crypto.randomUUID().replaceAll("-", "");
      setSyncNote("Finish GitHub sign-in in your browser \u2014 Polyagent will pick it up from there.");
      await openExternal(githubSignInUrl(accountBase(), { port, state }));
      const back = await oauthWait(180_000);
      if (back.error) throw new Error(back.error === "access_denied" ? "GitHub sign-in was cancelled." : "GitHub declined the sign-in.");
      if (back.state !== state) throw new Error("GitHub sign-in did not match this attempt. Try again.");
      if (!back.email || !back.code) throw new Error("GitHub sign-in did not return to Polyagent. Try again, or sign in with your wallet or email.");
      return await verifySignIn(back.email, back.code);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not sign in with GitHub.";
      setSyncNote(message);
      return message;
    }
  }, [accountBase, verifySignIn]);

  /** Share one folder with Polyagent. The typed path is resolved to its real path first, so `~` and symlinks cannot smuggle in a wider folder. */
  const grantLocalFolder = useCallback(async (path: string): Promise<string | null> => {
    const store = storeRef.current;
    if (!store) return "Polyagent is still starting. Try again in a moment.";
    const typed = path.trim();
    if (!typed) return "Type the folder path first — for example /Users/you/Documents/projects.";
    try {
      const resolved = await localFiles.canonicalize(typed);
      const grantable = grantableFolder(resolved.path, resolved.home);
      if (!grantable.ok) return grantable.message;
      const next = addGrantedFolder(localFoldersRef.current, resolved.path);
      localFoldersRef.current = next;
      setLocalFolders(next);
      store.setSetting(LOCAL_FOLDERS_SETTING, serializeGrantedFolders(next));
      persist();
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : "That folder could not be opened. Check the path and try again.";
    }
  }, [localFiles, persist]);

  const revokeLocalFolder = useCallback((path: string) => {
    const store = storeRef.current;
    const next = removeGrantedFolder(localFoldersRef.current, normalizePath(path));
    localFoldersRef.current = next;
    setLocalFolders(next);
    if (store) {
      store.setSetting(LOCAL_FOLDERS_SETTING, serializeGrantedFolders(next));
      persist();
    }
  }, [persist]);

  const api = useMemo<AgentApi>(() => {
    const provider = getProvider(settings.providerId);
    const activeConversation = conversations.find((item) => item.id === activeId);
    const conversationModel = activeConversation?.model ?? null;
    // Effective model: the chat's pick, then the global override,
    // then the provider default. The label always shows what will run.
    const resolvedModel = conversationModel?.trim() || settings.model.trim() || provider.defaultModel || "custom";
    // Effective BYO rate: the user's own rates when they set them,
    // otherwise the built-in estimated table for the resolved model.
    // A 0 in Settings means "not set", not "free".
    const customRate = settings.usdPerMillionInput > 0 || settings.usdPerMillionOutput > 0;
    const tableRate = rateForModel(provider.id, resolvedModel);
    const rate = customRate
      ? { usdPerMillionInput: settings.usdPerMillionInput, usdPerMillionOutput: settings.usdPerMillionOutput }
      : tableRate ?? { usdPerMillionInput: 0, usdPerMillionOutput: 0 };
    const rateEstimated = !customRate && tableRate != null;
    const writes = walletWritesEnabled(readWalletBuildFlag(import.meta.env), settings.walletWrites);
    // Hosted chat: hosted provider (OpenAI proxy), no BYO key in the keychain, signed in.
    const hostedMode = keyStatus[provider.keyAccount] !== true && hasSession;
    return {
      booting,
      bootError,
      bootSettled,
      setupDone: settings.setupDone,
      completeSetup: () => updateSettings({ setupDone: true }),
      hasSession,
      clearError: () => setError(null),
      preview: !inTauri(),
      view,
      setView,
      conversations,
      projects,
      projectFiles,
      projectFilter,
      setProjectFilter: (filter) => {
        projectFilterRef.current = filter;
        setProjectFilterState(filter);
        const store = storeRef.current;
        setProjectFiles(store && filter !== "all" && filter !== "none" ? store.listProjectFiles(filter) : []);
      },
      createProject: () => {
        const store = storeRef.current;
        if (!store) return;
        const project = store.createProject({ name: "New project" });
        projectFilterRef.current = project.id;
        setProjectFilterState(project.id);
        reloadLists();
        persist();
        setView("tasks");
      },
      saveProject: (id, patch) => {
        const store = storeRef.current;
        if (!store) return "Memory is not open.";
        try {
          store.updateProject(id, patch);
        } catch (err) {
          return err instanceof Error ? err.message : "Could not save the project.";
        }
        reloadLists();
        persist();
        return null;
      },
      deleteProject: (id) => {
        storeRef.current?.deleteProject(id);
        if (projectFilterRef.current === id) {
          projectFilterRef.current = "all";
          setProjectFilterState("all");
        }
        reloadLists();
        persist();
      },
      pinProjectFile: (projectId, file) => {
        const store = storeRef.current;
        if (!store) return "Memory is not open.";
        try {
          store.addProjectFile({ projectId, name: file.name, text: file.text, bytes: file.bytes });
        } catch (err) {
          return err instanceof Error ? err.message : "Could not pin that file.";
        }
        reloadLists();
        persist();
        return null;
      },
      unpinProjectFile: (id) => {
        storeRef.current?.deleteProjectFile(id);
        reloadLists();
        persist();
      },
      moveConversation: (id, projectId) => {
        storeRef.current?.moveConversation(id, projectId);
        reloadLists();
        persist();
      },
      tasks,
      saveTask: (input) => {
        const store = storeRef.current;
        if (!store) return "Memory is not open.";
        try {
          if (!input.prompt.trim()) return "Prompt is required.";
          if (input.kind === "cron") parseCron(input.cron ?? "");
          const task = store.createTask({
            name: input.name || input.prompt.slice(0, 48),
            prompt: input.prompt,
            kind: input.kind,
            cron: input.cron,
            runAt: input.runAt,
            projectId: input.projectId === undefined ? selectedProjectId() : input.projectId,
          });
          reloadLists();
          persist();
          if (input.kind === "background" || (input.kind === "once" && (input.runAt == null || input.runAt <= Date.now()))) {
            void runScheduledTask(task.id);
          }
          return null;
        } catch (err) {
          return err instanceof Error ? err.message : "Could not save the task.";
        }
      },
      setTaskEnabled: (id, enabled) => {
        storeRef.current?.updateTask(id, { enabled });
        reloadLists();
        persist();
      },
      deleteTask: (id) => {
        if (storeRef.current?.listTasks().find((task) => task.id === id)?.status === "running") taskAbortRef.current?.abort();
        storeRef.current?.deleteTask(id);
        reloadLists();
        persist();
      },
      runTaskNow: (id) => {
        const store = storeRef.current;
        const task = store?.listTasks().find((item) => item.id === id);
        if (!store || !task || task.runner !== "local") return;
        store.updateTask(id, { status: "queued", enabled: true });
        reloadLists();
        persist();
        void runScheduledTask(id);
      },
      cancelTask: (id) => {
        const store = storeRef.current;
        const task = store?.listTasks().find((item) => item.id === id);
        if (!store || !task) return;
        if (task.status === "running" || task.status === "waiting") taskAbortRef.current?.abort();
        store.updateTask(id, { status: task.kind === "cron" ? "queued" : "failed", result: "Stopped.", enabled: task.kind === "cron" });
        reloadLists();
        persist();
      },
      startBackground: (prompt) => {
        const store = storeRef.current;
        if (!store) return "Memory is not open.";
        try {
          const task = store.createTask({
            name: prompt.slice(0, 48) || "Background task",
            prompt,
            kind: "background",
            projectId: selectedProjectId(),
          });
          reloadLists();
          persist();
          void runScheduledTask(task.id);
          return null;
        } catch (err) {
          return err instanceof Error ? err.message : "Could not start the task.";
        }
      },
      activeId,
      messages,
      draft,
      researchSteps,
      busy,
      error,
      taskUsage,
      rate,
      rateEstimated,
      provider,
      modelLabel: resolvedModel,
      conversationModel,
      setConversationModel,
      modelOptions,
      refreshModels,
      lastReplyCostCents,
      contextInfo,
      fallbackNote,
      searchHistory,
      pending,
      send,
      stop,
      retryLast,
      regenerateLast,
      transcribe,
      speak,
      stopSpeaking,
      speakingId,
      mintVoiceSecret,
      answerVoiceTool,
      appendVoiceLine,
      openConversation: (id) => {
        activeRef.current = id;
        setActiveId(id);
        setMessages(storeRef.current?.listMessages(id) ?? []);
        setView("chat");
      },
      newChat: () => {
        const projectId = selectedProjectId();
        const store = storeRef.current;
        if (projectId && store) {
          const conversation = store.createConversation("New chat", Date.now(), undefined, projectId);
          activeRef.current = conversation.id;
          setActiveId(conversation.id);
          setMessages([]);
          reloadLists();
          persist();
        } else {
          activeRef.current = null;
          setActiveId(null);
          setMessages([]);
        }
        setDraft("");
        setView("chat");
      },
      deleteConversation: (id) => {
        storeRef.current?.deleteConversation(id);
        if (activeRef.current === id) {
          activeRef.current = null;
          setActiveId(null);
          setMessages([]);
        }
        reloadLists();
        persist();
      },
      memories,
      saveMemory: (input) => {
        const store = storeRef.current;
        if (!store) return "Memory is not open.";
        try {
          if (input.id) store.updateMemory(input.id, { title: input.title, body: input.body, projectId: input.projectId });
          else store.createMemory(input);
        } catch (err) {
          return err instanceof Error ? err.message : "Could not save the note.";
        }
        reloadLists();
        persist();
        return null;
      },
      deleteMemory: (id) => {
        storeRef.current?.deleteMemory(id);
        reloadLists();
        persist();
      },
      routines,
      saveRoutine: (input) => {
        try {
          if (!input.name.trim()) return "Name is required.";
          if (!input.prompt.trim()) return "Prompt is required.";
          parseCron(input.cron);
          const store = storeRef.current;
          if (!store) return "Memory is not open.";
          if (input.id) store.updateRoutine(input.id, input);
          else store.createRoutine(input);
          reloadLists();
          persist();
          return null;
        } catch (err) {
          return err instanceof Error ? err.message : "Could not save the routine.";
        }
      },
      setRoutineEnabled: (id, enabled) => {
        storeRef.current?.updateRoutine(id, { enabled });
        reloadLists();
        persist();
      },
      deleteRoutine: (id) => {
        storeRef.current?.deleteRoutine(id);
        reloadLists();
        persist();
      },
      runRoutineNow: async (id) => {
        const routine = storeRef.current?.listRoutines().find((item) => item.id === id);
        if (!routine || busyRef.current) return;
        storeRef.current?.updateRoutine(id, { lastRunAt: Date.now() });
        const conversation = storeRef.current!.createConversation(routine.name);
        activeRef.current = conversation.id;
        setActiveId(conversation.id);
        setView("chat");
        storeRef.current!.appendMessage({ conversationId: conversation.id, role: "user", content: routine.prompt });
        reloadLists();
        persist();
        await runPrompt(conversation.id);
        setBurst((count) => count + 1);
      },
      servers,
      tools,
      toolError,
      refreshTools: loadTools,
      saveServer: (server) => {
        storeRef.current?.upsertMcpServer({
          id: server.id,
          name: server.name,
          transport: server.transport,
          enabled: server.enabled,
          config: persistableConfig(server),
        });
        reloadLists();
        persist();
        void loadTools();
      },
      deleteServer: (id) => {
        if (id === "polypad") return;
        dropHttpClient(id);
        storeRef.current?.deleteMcpServer(id);
        void stdioStop(id);
        reloadLists();
        persist();
      },
      computerStatus,
      screenshot,
      refreshComputer,
      localFolders,
      grantLocalFolder,
      revokeLocalFolder,
      startComputer: async () => {
        try {
          setComputerStatus({ status: "stopped", message: "Starting your cloud computer…" });
          const current = await computer.status();
          if (current.status === "needs_key") {
            setComputerStatus(current);
            setError(current.message);
            return;
          }
          const decision = classifyToolCall({ name: "computer_start" });
          const allowed = await ask("computer_start", {}, decision);
          if (!allowed) { setComputerStatus(current); return; }
          const started = await computer.start();
          setComputerStatus(started);
          if (started.status === "error" || started.status === "needs_key") setError(started.message);
        } catch (err) {
          const message = err instanceof Error ? err.message : "Could not start the cloud computer.";
          setComputerStatus({ status: "error", message });
          setError(message);
        }
      },
      stopComputer: async () => {
        try { setComputerStatus(await computer.stop()); }
        catch (err) { const message = err instanceof Error ? err.message : "Could not stop the cloud computer."; setComputerStatus({ status: "error", message }); setError(message); }
      },
      computerShell: async (command) => {
        const decision = classifyToolCall({ name: "computer_shell", arguments: { command } });
        const allowed = await ask("computer_shell", { command }, decision);
        if (!allowed) return "Denied.";
        const result = await computer.shell(command);
        return `$ ${command}\n${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}\nexit ${result.exitCode}`;
      },
      settings,
      updateSettings,
      saveKey: async (account, secret) => {
        await keychainSet(account, secret);
        await refreshKeyStatus();
        await refreshModels();
      },
      clearKey: async (account) => {
        await keychainDelete(account);
        await refreshKeyStatus();
        await refreshModels();
      },
      keyStatus,
      refreshKeyStatus,
      hostedMode,
      creditBalanceCents,
      refreshCreditBalance,
      openTopUp,
      walletView,
      walletStatus,
      walletError,
      refreshWallet,
      blockedDraft,
      clearBlockedDraft,
      accountEmail,
      syncNote,
      requestMagicLink: async (email) => {
        try {
          const result = await requestMagicCode(accountBase(), email);
          setSyncNote(result.devCode ? `Development code: ${result.devCode}` : "Check your email for the code.");
          return result.devCode;
        } catch (err) {
          const message = err instanceof Error ? err.message : "Could not send the code.";
          setSyncNote(message);
          return null;
        }
      },
      verifySignIn,
      signOutAccount: async () => {
        const token = await keychainGet(SESSION_ACCOUNT);
        if (token) {
          await fetch(`${accountBase().replace(/\/$/, "")}/api/account/session`, {
            method: "DELETE",
            headers: { authorization: `Bearer ${token}` },
          }).catch(() => undefined);
        }
        await keychainDelete(SESSION_ACCOUNT);
        setAccountEmail(null);
        setHasSession(false);
        setCreditBalanceCents(null);
        setSyncNote("Signed out. This computer keeps its local copy.");
      },
      saveSyncPassphrase: async (passphrase) => {
        const salt = storeRef.current?.getSetting("syncSalt");
        if (!salt) return "Sign in first so this device can fetch the account salt.";
        try {
          const key = deriveSyncKey(passphrase, base64ToBytes(salt));
          await keychainSet(SYNC_KEY_ACCOUNT, bytesToBase64(key));
          setSyncNote("Sync passphrase saved in the keychain on this device. It is not uploaded.");
          return null;
        } catch (err) {
          const message = err instanceof Error ? err.message : "Could not save the passphrase.";
          setSyncNote(message);
          return message;
        }
      },
      syncNow,
      clearSyncedKeys: async () => {
        const token = await keychainGet(SESSION_ACCOUNT);
        if (!token) return "Sign in before removing synced keys.";
        try {
          await deleteSyncedApiKeys(accountBase(), token);
          setSyncNote("Removed synced API keys from the account. Local keys stay in the keychain.");
          return null;
        } catch (err) {
          const message = err instanceof Error ? err.message : "Could not remove synced keys.";
          setSyncNote(message);
          return message;
        }
      },
      openGithubSignIn,
      walletWrites: writes,
      checkUpdates: checkForUpdate,
      costLabel: rate.usdPerMillionInput > 0 || rate.usdPerMillionOutput > 0 ? formatUsd(estimateCost(taskUsage, rate)) : "",
      burst,
    };
  }, [
    ask,
    booting,
    bootError,
    bootSettled,
    burst,
    busy,
    computer,
    computerStatus,
    conversations,
    projects,
    projectFiles,
    projectFilter,
    tasks,
    draft,
    researchSteps,
    error,
    keyStatus,
    hasSession,
    creditBalanceCents,
    blockedDraft,
    refreshCreditBalance,
    openTopUp,
    walletView,
    walletStatus,
    walletError,
    refreshWallet,
    clearBlockedDraft,
    accountEmail,
    syncNote,
    syncNow,
    verifySignIn,
    openGithubSignIn,
    accountBase,
    loadTools,
    memories,
    messages,
    pending,
    persist,
    refreshComputer,
    refreshKeyStatus,
    reloadLists,
    routines,
    runPrompt,
    runScheduledTask,
    retryLast,
    regenerateLast,
    setConversationModel,
    modelOptions,
    refreshModels,
    lastReplyCostCents,
    contextInfo,
    fallbackNote,
    searchHistory,
    selectedProjectId,
    screenshot,
    send,
    stop,
    transcribe,
    speak,
    stopSpeaking,
    speakingId,
    mintVoiceSecret,
    answerVoiceTool,
    appendVoiceLine,
    servers,
    settings,
    updateSettings,
    taskUsage,
    toolError,
    tools,
    view,
    activeId,
    localFiles,
    localFolders,
    grantLocalFolder,
    revokeLocalFolder,
  ]);

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

function clampStoredSpeed(raw: string | null): number {
  const value = Number(raw ?? "1");
  if (!Number.isFinite(value)) return 1;
  return Math.min(1.5, Math.max(0.7, value));
}

function readSettings(store: MemoryStore): Settings {
  const num = (key: string) => Number(store.getSetting(key) ?? "0") || 0;
  return {
    providerId: store.getSetting("providerId") || DEFAULT_SETTINGS.providerId,
    model: store.getSetting("model") || "",
    customBaseUrl: store.getSetting("customBaseUrl") || "",
    walletWrites: store.getSetting("walletWrites") === "true",
    agentWalletAddress: store.getSetting("agentWalletAddress") || "",
    usdPerMillionInput: num("usdPerMillionInput"),
    usdPerMillionOutput: num("usdPerMillionOutput"),
    arbitrumRpc: store.getSetting("arbitrumRpc") || "",
    webSearch: store.getSetting("webSearch") !== "false",
    voiceId: store.getSetting("voiceId") || "eve",
    voiceSpeed: clampStoredSpeed(store.getSetting("voiceSpeed")),
    micDeviceId: store.getSetting("micDeviceId") || "",
    autoSpeak: store.getSetting("autoSpeak") === "true",
    accountBaseUrl: store.getSetting("accountBaseUrl") || DEFAULT_SETTINGS.accountBaseUrl,
    syncSecrets: store.getSetting("syncSecrets") === "true",
    setupDone: store.getSetting("setupDone") === "true",
  };
}

function writeSettings(store: MemoryStore | null, settings: Settings) {
  if (!store) return;
  store.setSetting("providerId", settings.providerId);
  store.setSetting("model", settings.model);
  store.setSetting("customBaseUrl", settings.customBaseUrl);
  store.setSetting("walletWrites", settings.walletWrites ? "true" : "false");
  store.setSetting("agentWalletAddress", settings.agentWalletAddress);
  store.setSetting("usdPerMillionInput", String(settings.usdPerMillionInput));
  store.setSetting("usdPerMillionOutput", String(settings.usdPerMillionOutput));
  store.setSetting("arbitrumRpc", settings.arbitrumRpc);
  store.setSetting("webSearch", settings.webSearch ? "true" : "false");
  store.setSetting("voiceId", settings.voiceId);
  store.setSetting("voiceSpeed", String(settings.voiceSpeed));
  store.setSetting("micDeviceId", settings.micDeviceId);
  store.setSetting("autoSpeak", settings.autoSpeak ? "true" : "false");
  store.setSetting("accountBaseUrl", settings.accountBaseUrl);
  store.setSetting("syncSecrets", settings.syncSecrets ? "true" : "false");
  store.setSetting("setupDone", settings.setupDone ? "true" : "false");
}

function ensurePolypad(store: MemoryStore) {
  if (store.listMcpServers().some((server) => server.id === "polypad")) return;
  const server = defaultPolypadServer();
  store.upsertMcpServer({
    id: server.id,
    name: server.name,
    transport: server.transport,
    enabled: true,
    config: persistableConfig(server),
  });
}

function parseServer(row: { id: string; name: string; transport: string; config: string; enabled: boolean }): McpServerConfig {
  let config: {
    url?: string;
    command?: string;
    args?: string[];
    auth?: McpServerConfig["auth"];
    apiKeyHeader?: string;
    preset?: string;
    disabledTools?: string[];
    secretEnv?: string;
    accountLabel?: string;
    brokerProvider?: string;
  } = {};
  try {
    config = JSON.parse(row.config) as typeof config;
  } catch {
    config = {};
  }
  return {
    id: row.id,
    name: row.name,
    transport: row.transport === "stdio" ? "stdio" : "http",
    url: config.url,
    command: config.command,
    args: config.args,
    enabled: row.enabled,
    builtin: row.id === "polypad",
    auth: config.auth ?? (row.id === "polypad" ? "none" : undefined),
    apiKeyHeader: config.apiKeyHeader,
    preset: config.preset || (row.id === "polypad" ? "polypad" : undefined),
    disabledTools: Array.isArray(config.disabledTools) ? config.disabledTools : [],
    secretEnv: config.secretEnv,
    accountLabel: config.accountLabel,
    brokerProvider: config.brokerProvider,
  };
}

function storedToChat(message: StoredMessage): ChatMessage {
  let toolCalls: ToolCall[] | undefined;
  if (message.toolCalls) {
    try {
      toolCalls = JSON.parse(message.toolCalls) as ToolCall[];
    } catch {
      toolCalls = undefined;
    }
  }
  return {
    role: message.role,
    content: message.content,
    images: message.images,
    files: message.files,
    toolCallId: message.toolCallId ?? undefined,
    toolCalls,
  };
}

function abortError(): Error {
  const error = new Error("Stopped");
  error.name = "AbortError";
  return error;
}

async function completeChat(input: {
  provider: ReturnType<typeof getProvider>;
  model: string;
  customBaseUrl: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  signal: AbortSignal;
  onDelta: (text: string) => void;
}) {
  const key = await keychainGet(input.provider.keyAccount);
  if (!key) throw new Error(`Add a ${input.provider.label} API key in Settings.`);
  const request = buildChatRequest({
    provider: input.provider,
    model: input.model,
    customBaseUrl: input.customBaseUrl,
    messages: input.messages,
    tools: input.tools,
  });
  const collected = await streamChat({
    url: request.url,
    apiKey: key,
    body: request.body,
    signal: input.signal,
    onDelta: (delta) => {
      if (delta.content) input.onDelta(delta.content);
    },
  });
  return {
    content: collected.content,
    toolCalls: collected.aborted ? [] : collected.toolCalls,
    usage: collected.usage,
    aborted: collected.aborted,
  };
}

function publicToolName(serverId: string, name: string): string {
  if (serverId === "polypad") return name;
  return `${serverId}__${name}`.replace(/[^\w.-]/g, "_").slice(0, 64);
}

async function accessToken(server: McpServerConfig): Promise<string | null> {
  if (!secretNeedsAuth(server.auth)) return null;
  const secret = parseConnectorSecret(await keychainGet(connectorKeyAccount(server.id)));
  if (!secret) return null;
  if (!tokenNeedsRefresh(secret.expiresAt, Date.now())) return secret.accessToken;
  const next = await refreshConnectorSecret(secret);
  if (!next) return null;
  await keychainSet(connectorKeyAccount(server.id), JSON.stringify(next));
  return next.accessToken;
}

async function authHeadersFor(server: McpServerConfig): Promise<Record<string, string>> {
  const token = await accessToken(server);
  return authHeaders(token, server.apiKeyHeader);
}

/** One HTTP MCP client per server id, so the session survives across tool
 * calls instead of re-initializing every call. Dropped when the server is
 * removed; the client itself re-initializes if the server drops the session. */
const httpClients = new Map<string, HttpMcpClient>();

function httpClientFor(server: McpServerConfig): HttpMcpClient {
  const key = `${server.id}::${server.url ?? ""}`;
  let client = httpClients.get(key);
  if (!client) {
    client = new HttpMcpClient({ url: server.url ?? "" });
    httpClients.set(key, client);
  }
  return client;
}

export function dropHttpClient(serverId: string): void {
  for (const key of [...httpClients.keys()]) {
    if (key.startsWith(`${serverId}::`)) httpClients.delete(key);
  }
}

async function stdioEnv(server: McpServerConfig): Promise<Record<string, string>> {
  const env = { ...(server.env ?? {}) };
  if (!server.secretEnv) return env;
  const token = await accessToken(server);
  if (token) env[server.secretEnv] = token;
  return env;
}

async function listServerTools(server: McpServerConfig): Promise<McpTool[]> {
  if (isGoogleServerId(server.id)) {
    // Gmail, Drive, and Calendar have no remote MCP server: their tools
    // are local REST calls against Google, listed here so the chat can
    // offer them. The server is only listed while enabled, which needs
    // a sign-in.
    return googleToolsFor(server.id);
  }
  if (isTelegramServerId(server.id)) return TELEGRAM_TOOLS;
  if (isDiscordServerId(server.id)) return DISCORD_TOOLS;
  if (isLinearServerId(server.id)) return LINEAR_TOOLS;
  if (isSpotifyServerId(server.id)) return SPOTIFY_TOOLS;
  if (server.id === "polypad" || server.url === POLYPAD_MCP_URL) {
    const client = createPolypadClient({
      apiKey: await keychainGet("polypad"),
      walletToken: await keychainGet("wallet:token"),
    });
    const listed = (await client.listTools()) as Array<Record<string, unknown>>;
    return toolsFromList(listed);
  }
  if (server.transport === "http" && server.url) {
    return httpClientFor(server).listTools(await authHeadersFor(server));
  }
  if (server.transport === "stdio" && server.command) {
    await stdioStart(server.id, server.command, server.args ?? [], await stdioEnv(server));
    await stdioRequest(server.id, rpcMessage("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "polyagent", version: APP_VERSION },
    }));
    const listed = (await stdioRequest(server.id, rpcMessage("tools/list"))) as { result?: { tools?: Array<Record<string, unknown>> } };
    return toolsFromList(listed.result?.tools ?? []);
  }
  return [];
}

async function callServerTool(server: McpServerConfig, name: string, args: Record<string, unknown>): Promise<string> {
  if (isGoogleServerId(server.id)) {
    // Read-only Google REST call. accessToken refreshes the broker token
    // when it is expiring; the token stays in the keychain and is never
    // sent anywhere except Google's own APIs.
    const token = await accessToken(server);
    if (!token) return `Sign in to ${server.name} in Connectors first.`;
    return executeGoogleTool(name, args, token);
  }
  // Local REST connectors: the token comes from the keychain (broker
  // OAuth for Linear/Spotify, pasted bot token for Telegram/Discord)
  // and is only ever sent to that connector's own API.
  if (isTelegramServerId(server.id) || isDiscordServerId(server.id) || isLinearServerId(server.id) || isSpotifyServerId(server.id)) {
    const token = await accessToken(server);
    if (!token) return `Sign in to ${server.name} in Connectors first.`;
    if (isTelegramServerId(server.id)) return executeTelegramTool(name, args, token);
    if (isDiscordServerId(server.id)) return executeDiscordTool(name, args, token);
    if (isLinearServerId(server.id)) return executeLinearTool(name, args, token);
    return executeSpotifyTool(name, args, token);
  }
  if (server.id === "polypad" || server.url === POLYPAD_MCP_URL) {
    const client = createPolypadClient({
      apiKey: await keychainGet("polypad"),
      walletToken: await keychainGet("wallet:token"),
    });
    try {
      const result = await client.callTool(name, args);
      return JSON.stringify(result, null, 2);
    } catch (error) {
      return polypadErrorText(error);
    }
  }
  if (server.transport === "stdio") {
    if (!server.command) return "This server has no command.";
    const response = await callStdioTool({
      id: server.id,
      command: server.command,
      args: server.args ?? [],
      env: await stdioEnv(server),
      name,
      arguments: args,
      start: stdioStart,
      request: stdioRequest,
    });
    if (response.error) return response.error.message || "Tool error";
    return JSON.stringify(response.result ?? {}, null, 2);
  }
  if (!server.url) return "This server has no URL.";
  try {
    const result = await httpClientFor(server).callTool(name, args, await authHeadersFor(server));
    return JSON.stringify(result, null, 2);
  } catch (error) {
    return error instanceof Error ? error.message : "Tool error";
  }
}

export function usageOf(messages: StoredMessage[]): Usage {
  return messages.reduce(
    (total, message) => addUsage(total, { promptTokens: message.promptTokens, completionTokens: message.completionTokens }),
    EMPTY_USAGE,
  );
}
