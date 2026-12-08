/**
 * Discord read-only tools, plus one approval-gated send.
 *
 * There is no remote MCP server for Discord, so these tools call the
 * Discord REST API directly with the bot token the user pasted in
 * Connectors (from the Discord developer portal). The token lives in
 * the OS keychain under connector:discord, is sent only as
 * `Authorization: Bot <token>` to discord.com, and is never logged,
 * stored, or sent anywhere else.
 *
 * Reads are free: list servers, list channels, read recent messages.
 * Sending a message is a write and always stops for approval (see
 * lib/approvals.ts). A bot only sees servers it was invited to, and
 * only channels it can read.
 *
 * All network I/O goes through an injectable fetch so tests can mock it.
 */
import type { McpTool } from "./mcp";

export const DISCORD_API = "https://discord.com/api/v10";
export const DISCORD_SERVER_ID = "discord";

export function isDiscordServerId(id: string): boolean {
  return id === DISCORD_SERVER_ID;
}

const READ_ONLY: Pick<McpTool, "readOnlyHint"> = { readOnlyHint: true };

export const DISCORD_TOOLS: McpTool[] = [
  {
    name: "discord_list_servers",
    description: "List the Discord servers (guilds) this bot is in (read-only). Returns server id and name for each server the bot was invited to.",
    inputSchema: { type: "object", properties: {} },
    ...READ_ONLY,
  },
  {
    name: "discord_list_channels",
    description: "List the text channels of one Discord server (read-only). Returns channel id, name, and type. Only text channels the bot can read are listed.",
    inputSchema: {
      type: "object",
      properties: {
        guildId: { type: "string", description: "The server id from discord_list_servers." },
      },
      required: ["guildId"],
    },
    ...READ_ONLY,
  },
  {
    name: "discord_read_messages",
    description: "Read recent messages from one Discord channel (read-only). Returns the author, time, and text of the latest messages, newest last. Defaults to the last 25 messages.",
    inputSchema: {
      type: "object",
      properties: {
        channelId: { type: "string", description: "The channel id from discord_list_channels." },
        maxResults: { type: "number", description: "How many recent messages to return (1-50, default 25)." },
      },
      required: ["channelId"],
    },
    ...READ_ONLY,
  },
  {
    name: "discord_send_message",
    description: "Send a Discord message from the bot. This always asks the user first — it never sends on its own. Give the channel id from discord_list_channels and the exact text to send.",
    inputSchema: {
      type: "object",
      properties: {
        channelId: { type: "string", description: "The channel id from discord_list_channels." },
        text: { type: "string", description: "The exact message text to send." },
      },
      required: ["channelId", "text"],
    },
  },
];

export function isDiscordTool(name: string): boolean {
  return DISCORD_TOOLS.some((tool) => tool.name === name);
}

export class DiscordApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "DiscordApiError";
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

/** Plain-language failure for a Discord call. A 401 means the token is dead. */
export function discordErrorText(status: number, detail: string | undefined): string {
  if (status === 401) return "Discord rejected the bot token (401). Check the token in Connectors — it comes from the Discord developer portal.";
  if (status === 403) return `Discord refused this request (403): ${detail ?? "the bot may not have access to that server or channel."}`;
  if (status === 404) return "That Discord server, channel, or message was not found (404).";
  if (status === 429) return "Discord is rate-limiting requests (429). Try again shortly.";
  return `Discord returned ${status}${detail ? `: ${detail}` : "."}`;
}

async function apiCall(
  botToken: string,
  path: string,
  method: "GET" | "POST",
  body: Record<string, unknown> | null,
  fetchImpl: FetchImpl,
): Promise<unknown> {
  const response = await fetchImpl(
    `${DISCORD_API}${path}`,
    body === null
      ? { method, headers: { Authorization: `Bot ${botToken}`, Accept: "application/json" } }
      : { method, headers: { Authorization: `Bot ${botToken}`, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) },
  );
  const text = await response.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const detail = typeof payload.message === "string" ? payload.message : undefined;
    throw new DiscordApiError(response.status, discordErrorText(response.status, detail));
  }
  return payload;
}

async function discordListServers(botToken: string, fetchImpl: FetchImpl): Promise<string> {
  const guilds = (await apiCall(botToken, "/users/@me/guilds", "GET", null, fetchImpl)) as Array<{ id?: string; name?: string }>;
  const servers = (Array.isArray(guilds) ? guilds : []).map((guild) => ({ id: guild.id, name: guild.name }));
  if (servers.length === 0) {
    return JSON.stringify({ servers: [], note: "The bot is in no servers yet — invite it to a server first, then try again." });
  }
  return JSON.stringify({ servers }, null, 2);
}

/** Discord channel types: 0 = text, 5 = announcement. Voice, forum, and the rest are not listed. */
const READABLE_CHANNEL_TYPES = new Set([0, 5]);

async function discordListChannels(botToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const guildId = argString(args, "guildId");
  if (!guildId) return "Give discord_list_channels a guildId from discord_list_servers.";
  const channels = (await apiCall(botToken, `/guilds/${encodeURIComponent(guildId)}/channels`, "GET", null, fetchImpl)) as Array<{
    id?: string;
    name?: string;
    type?: number;
    parent_id?: string | null;
  }>;
  const listed = (Array.isArray(channels) ? channels : [])
    .filter((channel) => READABLE_CHANNEL_TYPES.has(channel.type ?? -1))
    .map((channel) => ({ id: channel.id, name: channel.name, type: channel.type === 5 ? "announcement" : "text", parentId: channel.parent_id ?? undefined }));
  if (listed.length === 0) {
    return JSON.stringify({ channels: [], note: "No text channels the bot can read in that server." });
  }
  return JSON.stringify({ channels: listed }, null, 2);
}

async function discordReadMessages(botToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const channelId = argString(args, "channelId");
  if (!channelId) return "Give discord_read_messages a channelId from discord_list_channels.";
  const maxResults = argCount(args, "maxResults", 25, 50);
  const messages = (await apiCall(
    botToken,
    `/channels/${encodeURIComponent(channelId)}/messages?limit=${maxResults}`,
    "GET",
    null,
    fetchImpl,
  )) as Array<{ id?: string; content?: string; timestamp?: string; author?: { username?: string; bot?: boolean } }>;
  // Discord returns newest first; flip so the chat reads oldest first.
  const listed = (Array.isArray(messages) ? messages : [])
    .reverse()
    .map((message) => ({
      id: message.id,
      author: message.author?.username,
      fromBot: message.author?.bot ?? false,
      date: message.timestamp,
      text: message.content ?? "",
    }));
  if (listed.length === 0) return JSON.stringify({ messages: [], note: "No messages in that channel." });
  return JSON.stringify({ messages: listed }, null, 2);
}

async function discordSendMessage(botToken: string, args: Record<string, unknown>, fetchImpl: FetchImpl): Promise<string> {
  const channelId = argString(args, "channelId");
  const text = argString(args, "text");
  if (!channelId) return "Give discord_send_message a channelId from discord_list_channels.";
  if (!text) return "Give discord_send_message the exact text to send.";
  if (text.length > 2000) return "That message is too long for Discord (2000 characters max).";
  const sent = (await apiCall(botToken, `/channels/${encodeURIComponent(channelId)}/messages`, "POST", { content: text }, fetchImpl)) as {
    id?: string;
    channel_id?: string;
  };
  return JSON.stringify({ sent: true, messageId: sent.id, channelId: sent.channel_id ?? channelId });
}

/**
 * Run one Discord tool and return its result as a string for the chat.
 * Unknown tools and Discord failures come back as plain text, never
 * thrown, so a failed tool call reads as an honest failure in the turn.
 * Sending is approval-gated by the classifier, not by this function.
 */
export async function executeDiscordTool(
  name: string,
  args: Record<string, unknown>,
  botToken: string,
  fetchImpl: FetchImpl = fetch,
): Promise<string> {
  if (!botToken) return "Add a Discord bot token in Connectors first — it comes from the Discord developer portal.";
  try {
    switch (name) {
      case "discord_list_servers":
        return await discordListServers(botToken, fetchImpl);
      case "discord_list_channels":
        return await discordListChannels(botToken, args, fetchImpl);
      case "discord_read_messages":
        return await discordReadMessages(botToken, args, fetchImpl);
      case "discord_send_message":
        return await discordSendMessage(botToken, args, fetchImpl);
      default:
        return `Unknown Discord tool ${name}.`;
    }
  } catch (error) {
    if (error instanceof DiscordApiError) return error.message;
    return error instanceof Error ? error.message : "The Discord request failed.";
  }
}
