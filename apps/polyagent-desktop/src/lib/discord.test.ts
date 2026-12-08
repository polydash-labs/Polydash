import { describe, expect, it } from "vitest";
import {
  DISCORD_TOOLS,
  discordErrorText,
  executeDiscordTool,
  isDiscordServerId,
  isDiscordTool,
} from "./discord";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const TOKEN = "MTI3.test-token-value";

describe("discord tool catalog", () => {
  it("lists reads as read-only and the send as a write", () => {
    expect(DISCORD_TOOLS.map((tool) => tool.name)).toEqual([
      "discord_list_servers",
      "discord_list_channels",
      "discord_read_messages",
      "discord_send_message",
    ]);
    for (const tool of DISCORD_TOOLS.slice(0, 3)) expect(tool.readOnlyHint).toBe(true);
    // The send has no read-only hint: the approval classifier stops it.
    expect(DISCORD_TOOLS[3].readOnlyHint).toBeUndefined();
    expect(isDiscordServerId("discord")).toBe(true);
    expect(isDiscordServerId("telegram")).toBe(false);
    expect(isDiscordTool("discord_read_messages")).toBe(true);
    expect(isDiscordTool("discord_delete")).toBe(false);
  });
});

describe("discord tools", () => {
  it("lists servers and sends the bot authorization header", async () => {
    const seen: Array<{ url: string; auth: string }> = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), auth: String((init?.headers as Record<string, string> | undefined)?.Authorization ?? "") });
      return jsonResponse([
        { id: "111", name: "Polydash" },
        { id: "222", name: "Bots" },
      ]);
    }) as typeof fetch;
    const out = JSON.parse(await executeDiscordTool("discord_list_servers", {}, TOKEN, fetchImpl)) as {
      servers: Array<{ id: string; name: string }>;
    };
    expect(out.servers).toEqual([
      { id: "111", name: "Polydash" },
      { id: "222", name: "Bots" },
    ]);
    expect(seen[0].url).toBe("https://discord.com/api/v10/users/@me/guilds");
    expect(seen[0].auth).toBe(`Bot ${TOKEN}`);
  });

  it("lists only text and announcement channels", async () => {
    const fetchImpl = (async () =>
      jsonResponse([
        { id: "c1", name: "general", type: 0, parent_id: null },
        { id: "c2", name: "voice", type: 2, parent_id: null },
        { id: "c3", name: "news", type: 5, parent_id: "p1" },
        { id: "c4", name: "forum", type: 15, parent_id: null },
      ])) as typeof fetch;
    const out = JSON.parse(await executeDiscordTool("discord_list_channels", { guildId: "111" }, TOKEN, fetchImpl)) as {
      channels: Array<{ id: string; name: string; type: string }>;
    };
    expect(out.channels).toEqual([
      { id: "c1", name: "general", type: "text", parentId: undefined },
      { id: "c3", name: "news", type: "announcement", parentId: "p1" },
    ]);
    expect(await executeDiscordTool("discord_list_channels", { guildId: "" }, TOKEN, fetchImpl)).toMatch(/guildId/);
  });

  it("reads messages oldest first", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL) => {
      seen.push(String(url));
      return jsonResponse([
        { id: "m2", content: "second", timestamp: "2026-12-07T10:01:00Z", author: { username: "bob", bot: false } },
        { id: "m1", content: "first", timestamp: "2026-12-07T10:00:00Z", author: { username: "ann", bot: false } },
      ]);
    }) as typeof fetch;
    const out = JSON.parse(await executeDiscordTool("discord_read_messages", { channelId: "c1" }, TOKEN, fetchImpl)) as {
      messages: Array<{ id: string; text: string; author: string }>;
    };
    expect(out.messages.map((message) => message.text)).toEqual(["first", "second"]);
    expect(out.messages[0]).toMatchObject({ id: "m1", author: "ann" });
    expect(seen[0]).toContain("/channels/c1/messages?limit=25");
    expect(await executeDiscordTool("discord_read_messages", { channelId: "" }, TOKEN, fetchImpl)).toMatch(/channelId/);
  });

  it("sends a message and reports its id", async () => {
    const seen: Array<{ url: string; body: string; method: string }> = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), body: String(init?.body ?? ""), method: String(init?.method ?? "") });
      return jsonResponse({ id: "m9", channel_id: "c1" });
    }) as typeof fetch;
    const out = JSON.parse(await executeDiscordTool("discord_send_message", { channelId: "c1", text: "Hello" }, TOKEN, fetchImpl)) as {
      sent: boolean;
      messageId: string;
    };
    expect(out).toEqual({ sent: true, messageId: "m9", channelId: "c1" });
    expect(seen[0].method).toBe("POST");
    expect(JSON.parse(seen[0].body)).toEqual({ content: "Hello" });
    expect(await executeDiscordTool("discord_send_message", { channelId: "", text: "x" }, TOKEN, fetchImpl)).toMatch(/channelId/);
    expect(await executeDiscordTool("discord_send_message", { channelId: "c1", text: "  " }, TOKEN, fetchImpl)).toMatch(/exact text/);
    expect(await executeDiscordTool("discord_send_message", { channelId: "c1", text: "x".repeat(2001) }, TOKEN, fetchImpl)).toMatch(/too long/);
  });

  it("turns a bad token into a plain message", async () => {
    const fetchImpl = (async () => jsonResponse({ message: "401: Unauthorized" }, 401)) as typeof fetch;
    const out = await executeDiscordTool("discord_list_servers", {}, TOKEN, fetchImpl);
    expect(out).toMatch(/rejected the bot token/);
    expect(out).not.toContain(TOKEN);
    expect(await executeDiscordTool("discord_list_servers", {}, "", fetchImpl)).toMatch(/Add a Discord bot token/);
    expect(await executeDiscordTool("discord_nope", {}, TOKEN, fetchImpl)).toMatch(/Unknown Discord tool/);
    expect(discordErrorText(403, "Missing Access")).toMatch(/403/);
    expect(discordErrorText(429, undefined)).toMatch(/rate-limiting/);
  });
});
