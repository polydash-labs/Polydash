/**
 * Approval tiers. Anything that sends, posts, spends, or signs needs an
 * explicit yes. Read-only tool calls do not. Computer mutations and
 * starting a paid sandbox do too: they change state or can incur a charge.
 */
import { isPrepareTool } from "polypad-agent";
import { isApprovalClassPolypadTool } from "./polypad-actions";
import { capSummary, formatUsd, isAddressLike, leftAfterAction, truncateAddress } from "./wallet-display";

export type ApprovalKind = "read" | "send" | "post" | "spend" | "sign" | "mutate";

export interface ApprovalDecision {
  kind: ApprovalKind;
  requiresApproval: boolean;
  reason: string;
}

export interface ToolApprovalInput {
  name: string;
  description?: string;
  readOnlyHint?: boolean;
  arguments?: unknown;
}

const SEND = /\b(send|transfer|broadcast|airdrop|submit|webhook|curl|wget|nc|ncat|ssh|scp|sftp)\b/i;
const POST = /\b(post|publish|tweet|toot|email|e-mail|slack|discord|telegram|comment|message|notify)\b/i;
const SPEND = /\b(spend|pay|buy|sell|swap|mint|redeem|permit|bridge|fund|stake|unstake|withdraw|deposit|approve)\b/i;
const SIGN = /\b(sign|signature|userop|useroperation|createwallet|personal_sign|eth_sign|typed.?data)\b/i;

function textOf(input: ToolApprovalInput): string {
  return `${input.name} ${input.description ?? ""}`.replace(/[_./:-]+/g, " ");
}

function decision(kind: ApprovalKind, reason: string): ApprovalDecision {
  return { kind, requiresApproval: kind !== "read", reason };
}

export function classifyToolCall(input: ToolApprovalInput): ApprovalDecision {
  const name = input.name.trim();
  const haystack = textOf(input);

  if (name === "computer_start") {
    return decision("spend", "Starting a cloud computer can incur E2B charges.");
  }
  if (name === "computer_run_code") {
    return decision("mutate", "This runs a program on the cloud computer.");
  }
  if (name === "local_list_files" || name === "local_read_file" || name === "local_search_files") {
    return decision("read", "This only reads files inside folders the user shared.");
  }
  if (name === "local_write_file") {
    return decision("mutate", "This changes a file on this computer.");
  }
  if (name === "local_run_code") {
    return decision("mutate", "This runs a program on this computer.");
  }
  if (name === "telegram_send_message") {
    return decision("send", "This sends a Telegram message from the bot.");
  }
  if (name === "discord_send_message") {
    return decision("send", "This sends a Discord message from the bot.");
  }
  if (name === "spotify_play") {
    return decision("mutate", "This starts playback on your Spotify devices.");
  }
  if (name === "spotify_pause") {
    return decision("mutate", "This pauses playback on your Spotify devices.");
  }
  if (name === "computer_write_file" || name === "memory_write") {
    return decision("mutate", "This writes data the agent will keep.");
  }
  if (name === "computer_browser") {
    const type = argumentString(input.arguments, "type");
    if (type === "screenshot") return decision("read", "A screenshot stays on this computer.");
    return decision("mutate", "Browser actions can navigate, type, and click.");
  }
  if (name === "computer_shell") {
    return classifyShell(argumentString(input.arguments, "command"));
  }
  if (name === "wallet_sign" || name === "wallet_broadcast") {
    return decision(name === "wallet_broadcast" ? "send" : "sign", "Wallet writes move value or signatures.");
  }
  if (name === "wallet_prepare") {
    return decision("spend", "This prepares an agent-wallet transaction.");
  }

  if (isPrepareTool(name) || name === "polypad_pay_agent" || /^polypad_prepare_/.test(name) || /^polypad_pay_/.test(name)) {
    return decision("spend", "Polypad prepare tools build a transaction that can move funds once somebody signs.");
  }

  if (SIGN.test(haystack)) return decision("sign", "This action signs.");
  if (SPEND.test(haystack)) return decision("spend", "This action can spend or approve value.");
  if (SEND.test(haystack) && !/^polypad_(list|get|quote|search)/.test(name)) {
    return decision("send", "This action can send data or a transaction.");
  }
  if (POST.test(haystack) && !input.readOnlyHint) {
    return decision("post", "This action can publish or message.");
  }

  if (input.readOnlyHint === true) {
    return decision("read", "The tool is marked read-only.");
  }
  if (isObviouslyRead(name)) {
    return decision("read", "The tool name is a read.");
  }
  return decision("sign", "This tool is not marked read-only, so it needs approval.");
}

function isObviouslyRead(name: string): boolean {
  return (
    /(^|_)(list|get|search|quote|status|portfolio|stats|read|lookup|browse)(_|$)/i.test(name) ||
    name === "polypad_what_can_i_do" ||
    name === "polypad_intent" ||
    name === "polypad_token_protections" ||
    name === "memory_search" ||
    name === "computer_read_file" ||
    name === "computer_screenshot" ||
    name === "computer_status" ||
    name === "local_list_files" ||
    name === "local_read_file" ||
    name === "local_search_files"
  );
}

const READONLY_COMMAND = /^(ls|pwd|whoami|id|date|uname|which|file|stat|head|tail|wc|cat|find|rg|du|df|echo|printf|true|false|hostname)(\s|$)/;

export function classifyShell(command: string): ApprovalDecision {
  const trimmed = command.trim();
  if (!trimmed) return decision("mutate", "Refusing an empty shell command.");
  if (/[;&|><`$]/.test(trimmed) || trimmed.includes("\n")) {
    return decision("send", "Shell metacharacters can hide a send, so this needs approval.");
  }
  const lower = trimmed.toLowerCase();
  if (/^(curl|wget|nc|ncat|ssh|scp|sftp)\b/.test(lower)) {
    return decision("send", "This command can send data off the computer.");
  }
  if (/^(git\s+push|npm\s+publish|pnpm\s+publish|yarn\s+publish|gh\s+(pr|issue|release)\s+(create|comment))\b/.test(lower)) {
    return decision("post", "This command publishes.");
  }
  if (READONLY_COMMAND.test(lower)) {
    return decision("read", "This is a read-only shell command.");
  }
  return decision("mutate", "This shell command can change the computer.");
}

export function classifyWalletAction(action: "read" | "prepare" | "sign" | "broadcast"): ApprovalDecision {
  if (action === "read") return decision("read", "Wallet reads do not move funds.");
  if (action === "prepare") return decision("spend", "This prepares a wallet transaction.");
  if (action === "broadcast") return decision("send", "This broadcasts a signed transaction.");
  return decision("sign", "This signs with the owner key.");
}

const SECRET_KEY = /key|secret|token|password|mnemonic|seed|private/i;
const HEX_KEY = /^(0x)?[0-9a-fA-F]{64}$/;

/** Plain-language approval summary: what it will do, who it goes to, and how much — before any raw JSON. */

export interface ApprovalSummaryLine {
  label: string;
  value: string;
}

export interface ApprovalSummary {
  /** e.g. "Approve this spend?" */
  title: string;
  /** Tool name in plain words, e.g. "prepare buy". */
  tool: string;
  lines: ApprovalSummaryLine[];
}

const KIND_LABEL: Record<ApprovalKind, string> = {
  read: "read",
  send: "send",
  post: "post",
  spend: "spend",
  sign: "sign",
  mutate: "change",
};

function firstArgString(args: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) return String(redactArgs(value));
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
}

/**
 * Wallet context for an approval summary, when the agent wallet has
 * been read. The daily limit and spent-today come from the live wallet
 * read — never from the tool call — so the summary can say what is left
 * under the limit after this action. All three are optional: when the
 * wallet has not been read, the cap lines are simply left out.
 */
export interface ApprovalWalletContext {
  dailyCap?: string | null;
  dailySpent?: string | null;
}

/**
 * Pull the plain facts out of a tool call's arguments. Only fields that
 * are actually present are shown — a cost is never invented. Values are
 * redacted the same way as the raw JSON, so no secret can leak into the
 * summary. Addresses are shortened (0x655E…4065F), never shown in full.
 */
export function approvalSummary(
  name: string,
  args: unknown,
  decision: ApprovalDecision,
  wallet?: ApprovalWalletContext,
): ApprovalSummary {
  const lines: ApprovalSummaryLine[] = [{ label: "What", value: decision.reason }];
  const obj =
    args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : null;
  let amount: string | null = null;
  let token: string | null = null;
  if (obj) {
    const to = firstArgString(obj, ["to", "recipient", "address", "destination", "account"]);
    if (to) lines.push({ label: "To", value: isAddressLike(to) ? truncateAddress(to) : to });
    amount = firstArgString(obj, ["amount", "value", "quantity"]);
    token = firstArgString(obj, ["token", "symbol", "currency"]);
    if (amount) lines.push({ label: "Amount", value: token ? `${amount} ${token}` : amount });
    const fee = firstArgString(obj, ["fee", "feeAmount", "feeUsd", "escrowFee"]);
    if (fee) lines.push({ label: "Fee", value: fee });
    const where = firstArgString(obj, ["url", "link"]);
    if (where) lines.push({ label: "Where", value: where });
    const file = firstArgString(obj, ["path", "folder", "file"]);
    if (file) lines.push({ label: "File", value: file });
    const language = firstArgString(obj, ["language"]);
    if (language) lines.push({ label: "Language", value: language });
    const command = firstArgString(obj, ["command"]);
    if (command) lines.push({ label: "Command", value: command });
  }
  if (wallet) {
    const summary = capSummary(wallet.dailyCap ?? null, wallet.dailySpent ?? null);
    if (summary.cap != null) lines.push({ label: "Daily limit", value: formatUsd(summary.cap) });
    if (summary.spent != null) lines.push({ label: "Spent today", value: formatUsd(summary.spent) });
    if (summary.left != null) lines.push({ label: "Left today", value: formatUsd(summary.left) });
    const after = leftAfterAction(summary, amount, token);
    if (after != null) lines.push({ label: "Left after this", value: formatUsd(after) });
  }
  // A Polypad prepare is not a send: the dialog says so plainly, so
  // nobody approves one thinking the money already moved. The user
  // signs the prepared transaction in their own wallet afterwards;
  // one-click sending from the desktop's own agent wallet stays off
  // while wallet writes are off (PR #66).
  if (isApprovalClassPolypadTool(name)) {
    lines.push({ label: "Sending", value: "Nothing moves yet — this only prepares it. You sign it in your own wallet afterwards." });
  }
  // Every spend / sign / send says it in the summary itself, not just
  // in the fine print below: nothing moves until the user taps Approve.
  if (decision.kind === "spend" || decision.kind === "sign" || decision.kind === "send") {
    lines.push({ label: "Before you approve", value: "Nothing moves until you tap Approve." });
  }
  return {
    title: `Approve this ${KIND_LABEL[decision.kind]}?`,
    tool: name.replace(/^polypad_/, "").replace(/_/g, " ").trim() || name,
    lines,
  };
}

export function redactArgs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => redactArgs(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEY.test(key) ? "••••" : redactArgs(inner);
    }
    return out;
  }
  if (typeof value === "string" && HEX_KEY.test(value.trim())) return "••••";
  return value;
}

export function containsKeyMaterial(value: unknown): boolean {
  if (typeof value === "string") {
    if (HEX_KEY.test(value.trim())) return true;
    const words = value.trim().split(/\s+/);
    if ((words.length === 12 || words.length === 24) && words.every((word) => /^[a-z]+$/.test(word))) return true;
    return false;
  }
  if (Array.isArray(value)) return value.some((item) => containsKeyMaterial(item));
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).some(([key, inner]) => {
      if (SECRET_KEY.test(key) && typeof inner === "string" && inner.trim().length > 0) return true;
      return containsKeyMaterial(inner);
    });
  }
  return false;
}

function argumentString(args: unknown, key: string): string {
  if (!args || typeof args !== "object") return "";
  const value = (args as Record<string, unknown>)[key];
  return typeof value === "string" ? value : "";
}

/** Wallet-write features stay off unless the build flag is on AND the setting is on. */
export function walletWritesEnabled(buildFlag: boolean, setting: unknown): boolean {
  if (buildFlag !== true) return false;
  return setting === true || setting === "true";
}

export function readWalletBuildFlag(env: { VITE_POLYAGENT_WALLET_WRITES?: string } | undefined): boolean {
  return env?.VITE_POLYAGENT_WALLET_WRITES === "on";
}
