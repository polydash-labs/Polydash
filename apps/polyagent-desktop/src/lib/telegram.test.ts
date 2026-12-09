import { describe, expect, it } from "vitest";
import {
  TELEGRAM_TOOLS,
  executeTelegramTool,
  isTelegramServerId,
  isTelegramTool,
  telegramErrorText,
} from "./telegram";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const TOKEN = "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11";

const UPDATES = {
  ok: true,
  result: [
    {
      update_id: 1,
      message: {
        message_id: 10,
        date: 1796700000,
        text: "hello bot",
        chat: { id: -1001, type: "group", title: "Team" },
        from: { id: 7, username: "ann", first_name: "Ann" },
      },
    },
    {
      update_id: 2,
      message: {
        message_id: 11,
        date: 1796700100,
        text: "second message",
        chat: { id: 42, type: "private", username: "bob", first_name: "Bob" },
        from: { id: 8, username: "bob", first_name: "Bob" },
      },
    },
    {
      update_id: 3,
      message: {
        message_id: 12,
        date: 1796700200,
        text: "another one",
        chat: { id: -1001, type: "group", title: "Team" },
        from: { id: 7, username: "ann", first_name: "Ann" },
      },
    },
  ],
};

describe("telegram tool catalog", () => {
  it("lists reads as read-only and the send as a write", () => {
    expect(TELEGRAM_TOOLS.map((tool) => tool.name)).toEqual([
      "telegram_list_chats",
      "telegram_read_messages",
      "telegram_send_message",
    ]);
    expect(TELEGRAM_TOOLS[0].readOnlyHint).toBe(true);
    expect(TELEGRAM_TOOLS[1].readOnlyHint).toBe(true);
    // The send has no read-only hint: the approval classifier stops it.
    expect(TELEGRAM_TOOLS[2].readOnlyHint).toBeUndefined();
    expect(isTelegramServerId("telegram")).toBe(true);
    expect(isTelegramServerId("discord")).toBe(false);
    expect(isTelegramTool("telegram_send_message")).toBe(true);
    expect(isTelegramTool("telegram_delete")).toBe(false);
  });
});

describe("telegram tools", () => {
  it("lists each chat once, with its name", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seen.push(String(url));
      expect(init?.method ?? "GET").toBe("GET");
      return jsonResponse(UPDATES);
    }) as typeof fetch;
    const out = JSON.parse(await executeTelegramTool("telegram_list_chats", {}, TOKEN, fetchImpl)) as {
      chats: Array<{ id: number; type: string; name: string }>;
    };
    expect(out.chats).toEqual([
      { id: -1001, type: "group", name: "Team" },
      { id: 42, type: "private", name: "bob" },
    ]);
    // The token is in the URL path: the test asserts the call shape but
    // never prints the URL anywhere a log could keep it.
    expect(seen[0]).toContain("/getUpdates");
  });

  it("reads recent messages, oldest first, optionally filtered to one chat", async () => {
    const fetchImpl = (async () => jsonResponse(UPDATES)) as typeof fetch;
    const all = JSON.parse(await executeTelegramTool("telegram_read_messages", {}, TOKEN, fetchImpl)) as {
      messages: Array<{ text: string; chat: string }>;
    };
    expect(all.messages.map((message) => message.text)).toEqual(["hello bot", "second message", "another one"]);
    expect(all.messages[0]).toMatchObject({ chat: "Team", from: "ann" });
    const one = JSON.parse(await executeTelegramTool("telegram_read_messages", { chatId: "-1001", maxResults: 1 }, TOKEN, fetchImpl)) as {
      messages: Array<{ text: string; chatId: number }>;
    };
    expect(one.messages).toHaveLength(1);
    expect(one.messages[0]).toMatchObject({ text: "another one", chatId: -1001 });
  });

  it("says so plainly when there are no chats or messages", async () => {
    const fetchImpl = (async () => jsonResponse({ ok: true, result: [] })) as typeof fetch;
    const chats = JSON.parse(await executeTelegramTool("telegram_list_chats", {}, TOKEN, fetchImpl)) as { chats: unknown[]; note: string };
    expect(chats.chats).toEqual([]);
    expect(chats.note).toMatch(/send the bot a message first/);
    const messages = JSON.parse(await executeTelegramTool("telegram_read_messages", {}, TOKEN, fetchImpl)) as { messages: unknown[]; note: string };
    expect(messages.messages).toEqual([]);
    expect(messages.note).toMatch(/No messages found/);
  });

  it("sends a message and reports its id", async () => {
    const seen: Array<{ url: string; body: string }> = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seen.push({ url: String(url), body: String(init?.body ?? "") });
      return jsonResponse({ ok: true, result: { message_id: 99, chat: { id: 42 } } });
    }) as typeof fetch;
    const out = JSON.parse(await executeTelegramTool("telegram_send_message", { chatId: "42", text: "Hi there" }, TOKEN, fetchImpl)) as {
      sent: boolean;
      messageId: number;
    };
    expect(out).toEqual({ sent: true, messageId: 99, chatId: 42 });
    expect(seen[0].url).toContain("/sendMessage");
    expect(JSON.parse(seen[0].body)).toEqual({ chat_id: 42, text: "Hi there" });
    expect(await executeTelegramTool("telegram_send_message", { chatId: "", text: "x" }, TOKEN, fetchImpl)).toMatch(/chatId/);
    expect(await executeTelegramTool("telegram_send_message", { chatId: "42", text: "  " }, TOKEN, fetchImpl)).toMatch(/exact text/);
    expect(await executeTelegramTool("telegram_send_message", { chatId: "42", text: "x".repeat(4097) }, TOKEN, fetchImpl)).toMatch(/too long/);
  });

  it("turns a bad token into a plain message and never echoes the URL", async () => {
    const fetchImpl = (async () => jsonResponse({ ok: false, description: "Unauthorized" }, 401)) as typeof fetch;
    const out = await executeTelegramTool("telegram_list_chats", {}, TOKEN, fetchImpl);
    expect(out).toMatch(/rejected the bot token/);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain("api.telegram.org");
    expect(await executeTelegramTool("telegram_list_chats", {}, "", fetchImpl)).toMatch(/Add a Telegram bot token/);
    expect(await executeTelegramTool("telegram_nope", {}, TOKEN, fetchImpl)).toMatch(/Unknown Telegram tool/);
    expect(telegramErrorText(403, "Forbidden")).toMatch(/403/);
    expect(telegramErrorText(429, undefined)).toMatch(/rate-limiting/);
  });
});
