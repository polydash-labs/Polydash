/**
 * Telegram read-only tools, plus one approval-gated send.
 *
 * There is no remote MCP server for Telegram, so these tools call the
 * Telegram Bot API directly with the bot token the user pasted in
 * Connectors (from @BotFather). The token lives in the OS keychain under
 * connector:telegram and is never logged, stored, or sent anywhere
 * except api.telegram.org. It is part of the request URL path, so error
 * text never echoes a URL — a leaked URL would leak the token.
 *
 * Reads are free: list chats and read recent messages. Sending a message
 * is a write and always stops for approval (see lib/approvals.ts).
 * A bot only sees chats it was added to and messages sent to it, so the
 * list is what the bot can actually see — never more.
 *
 * All network I/O goes through an injectable fetch so tests can mock it.
 */
import type { McpTool } from "./mcp";

export const TELEGRAM_API = "https://api.telegram.org";
export const TELEGRAM_SERVER_ID = "telegram";

export function isTelegramServerId(id: string): boolean {
  return id === TELEGRAM_SERVER_ID;
}

const READ_ONLY: Pick<McpTool, "readOnlyHint"> = { readOnlyHint: true };

export const TELEGRAM_TOOLS: McpTool[] = [
  {
    name: "telegram_list_chats",
    description: "List the Telegram chats this bot can see (read-only). Returns chat id, type, and name for each chat the bot has heard from. A bot only sees chats it was added to.",
    inputSchema: { type: "object", properties: {} },
    ...READ_ONLY,
  },
  {
    name: "telegram_read_messages",
    description: "Read recent Telegram messages the bot received (read-only). Returns the chat, sender, time, and text of the latest messages, newest last. Defaults to the last 20 messages.",
    inputSchema: {
      type: "object",
      properties: {
        maxResults: { type: "number", description: "How many recent messages to return (1-50, default 20)." },
        chatId: { type: "string", description: "Optional chat id to read only that chat's messages." },
      },
    },
    ...READ_ONLY,
  },
  {
    name: "telegram_send_message",
    description: "Send a Telegram message from the bot. This always asks the user first — it never sends on its own. Give the chat id from telegram_list_chats and the exact text to send.",
    inputSchema: {
      type: "object",
      properties: {
        chatId: { type: "string", description: "The chat id from telegram_list_chats." },
        text: { type: "string", description: "The exact message text to send." },
      },
      required: ["chatId", "text"],
    },
  },
];

export function isTelegramTool(name: string): boolean {
  return TELEGRAM_TOOLS.some((tool) => tool.name === name);
}

export class TelegramApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "TelegramApiError";
  }
}

type FetchImpl = typeof fetch;

function argString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  return typeof value === "string" ? value.trim() : "";
}

function argCount(args: Record<string, unknown>, key: string, fallback: number, max: number): number {
  const value = args[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(1, Math.floor(value)), max);
}

/** Plain-language failure. Never includes a URL: the token is in the path. */
export function telegramErrorText(status: number, detail: string | undefined): string {
  if (status === 401) return "Telegram rejected the bot token (401). Check the token in Connectors — it comes from @BotFather.";
  if (status === 403) return `Telegram refused this request (403): ${detail ?? "the bot may not have access to that chat."}`;
  if (status === 404) return "That Telegram chat or message was not found (404).";
  if (status === 429) return "Telegram is rate-limiting requests (429). Try again shortly.";
  return `Telegram returned ${status}${detail ? `: ${detail}` : "."}`;
}

interface TelegramUpdate {
  update_id?: number;
  message?: {
    message_id?: number;
    date?: number;
    text?: string;
    chat?: { id?: number; type?: string; title?: string; username?: string; first_name?: string };
    from?: { id?: number; username?: string; first_name?: string };
  };
}

async function botCall(botToken: string, method: string, body: Record<string, unknown> | null, fetchImpl: FetchImpl): Promise<unknown> {
  // The token is in the URL path by Telegram's design. Nothing in this
  // module ever logs the URL, and error text never echoes it.
  const url = `${TELEGRAM_API}/bot${botToken}/${method}`;
  const response = await fetchImpl(
    url,
    body === null
      ? { method: "GET", headers: { Accept: "application/json" } }
      : { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) },
  );
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    payload = {};
  }
  if (!response.ok || payload.ok !== true) {
    const detail = typeof payload.description === "string" ? payload.description : undefined;
    throw new TelegramApiError(response.status, telegramErrorText(response.status, detail));
  }
  return payload.result ?? null;
}

async function fetchUpdates(botToken: string, fetchImpl: FetchImpl): Promise<TelegramUpdate[]> {
  const result = (await botCall(botToken, "getUpdates", null, fetchImpl)) as TelegramUpdate[] | null;
  return Array.isArray(result) ? result : [];
}

function chatLabel(chat: NonNullable<TelegramUpdate["message"]>["chat"]): string {
  if (!chat) return "";
  return chat.title ?? chat.username ?? chat.first_name ?? String(chat.id ?? "");
}

function messageSummary(update: TelegramUpdate): Record<string, unknown> | null {
  const message = update.message;
  if (!message) return null;
  return {
    chatId: message.chat?.id,
    chat: chatLabel(message.chat),
    chatType: message.chat?.type,
    from: message.from?.username ?? message.from?.first_name,
    date: typeof message.date === "number" ? new Date(message.date * 1000).toISOString() : undefined,
    text: message.text ?? "",
  };
}

async function telegramListChats(botToken: string, fetchImpl: FetchImpl): Promise<string> {
  const updates = await fetchUpdates(botToken, fetchImpl);
  const seen = new Map<number, Record<string, unknown>>();
  for (const update of updates) {
    const chat = update.message?.chat;
    if (typeof chat?.id !== "number" || seen.has(chat.id)) continue;
    seen.set(chat.id, { id: chat.id, type: chat.type, name: chatLabel(chat) });
  }
  const chats = [...seen.values()];
  if (chats.length === 0) {
    return JSON.stringify({ chats: [], note: "No chats yet — send the bot a message first, or add it to a group, then try again." });
  }
  return JSON.stringify({ chats }, null, 2);
}

async function telegramReadMessages(botToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const maxResults = argCount(args, "maxResults", 20, 50);
  const chatId = argString(args, "chatId");
  const chatFilter = chatId ? Number(chatId) : NaN;
  const updates = await fetchUpdates(botToken, fetchImpl);
  const messages = updates
    .map(messageSummary)
    .filter((item): item is Record<string, unknown> => item !== null)
    .filter((item) => (Number.isNaN(chatFilter) ? true : item.chatId === chatFilter))
    .slice(-maxResults);
  if (messages.length === 0) {
    return JSON.stringify({ messages: [], note: "No messages found. The bot only sees messages sent after it was added." });
  }
  return JSON.stringify({ messages }, null, 2);
}

async function telegramSendMessage(botToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const chatId = argString(args, "chatId");
  const text = argString(args, "text");
  if (!chatId) return "Give telegram_send_message a chatId from telegram_list_chats.";
  if (!text) return "Give telegram_send_message the exact text to send.";
  if (text.length > 4096) return "That message is too long for Telegram (4096 characters max).";
  const result = (await botCall(botToken, "sendMessage", { chat_id: Number(chatId) || chatId, text }, fetchImpl)) as {
    message_id?: number;
    chat?: { id?: number };
  };
  return JSON.stringify({ sent: true, messageId: result.message_id, chatId: result.chat?.id ?? chatId });
}

/**
 * Run one Telegram tool and return its result as a string for the chat.
 * Unknown tools and Telegram failures come back as plain text, never
 * thrown, so a failed tool call reads as an honest failure in the turn.
 * Sending is approval-gated by the classifier, not by this function.
 */
export async function executeTelegramTool(
  name: string,
  args: Record<string, unknown>,
  botToken: string,
  fetchImpl: FetchImpl = fetch,
): Promise<string> {
  if (!botToken) return "Add a Telegram bot token in Connectors first — it comes from @BotFather.";
  try {
    switch (name) {
      case "telegram_list_chats":
        return await telegramListChats(botToken, fetchImpl);
      case "telegram_read_messages":
        return await telegramReadMessages(botToken, args, fetchImpl);
      case "telegram_send_message":
        return await telegramSendMessage(botToken, args, fetchImpl);
      default:
        return `Unknown Telegram tool ${name}.`;
    }
  } catch (error) {
    if (error instanceof TelegramApiError) return error.message;
    return error instanceof Error ? error.message : "The Telegram request failed.";
  }
}
