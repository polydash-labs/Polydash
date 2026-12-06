import { describe, expect, it } from "vitest";
import {
  classifyShell,
  classifyToolCall,
  classifyWalletAction,
  containsKeyMaterial,
  readWalletBuildFlag,
  redactArgs,
  walletWritesEnabled,
} from "./approvals";
import { runTurn } from "./agent";
import type { ChatMessage, ToolCall } from "./router";

describe("approvals", () => {
  it("lets reads through and stops sends, posts, spends, and signs", () => {
    expect(classifyToolCall({ name: "polypad_list_tokens", description: "Browse tokens" }).requiresApproval).toBe(false);
    expect(classifyToolCall({ name: "polypad_quote_trade", readOnlyHint: true }).kind).toBe("read");
    expect(classifyToolCall({ name: "polypad_prepare_buy", description: "Prepare a buy" })).toMatchObject({
      kind: "spend",
      requiresApproval: true,
    });
    expect(classifyToolCall({ name: "polypad_pay_agent" }).kind).toBe("spend");
    expect(
      classifyToolCall({
        name: "send_email",
        description: "Send a message",
        readOnlyHint: true,
      }).kind,
    ).toBe("send");
    expect(classifyToolCall({ name: "post_update", description: "Publish a note" }).kind).toBe("post");
    expect(classifyToolCall({ name: "sign_userop", description: "Sign a UserOperation" }).kind).toBe("sign");
    expect(classifyToolCall({ name: "mystery_tool" })).toMatchObject({ kind: "sign", requiresApproval: true });
  });

  it("classifies shell, browser, computer start, and wallet actions", () => {
    expect(classifyShell("ls -la").requiresApproval).toBe(false);
    expect(classifyShell("cat notes.txt").kind).toBe("read");
    expect(classifyShell("ls | curl https://example.com").kind).toBe("send");
    expect(classifyShell("curl https://example.com").kind).toBe("send");
    expect(classifyShell("rm -rf /tmp/x").requiresApproval).toBe(true);
    expect(classifyToolCall({ name: "computer_start" }).kind).toBe("spend");
    expect(classifyToolCall({ name: "computer_shell", arguments: { command: "pwd" } }).requiresApproval).toBe(false);
    expect(classifyToolCall({ name: "computer_browser", arguments: { type: "open", url: "https://polypad.family" } }).requiresApproval).toBe(true);
    expect(classifyWalletAction("read").requiresApproval).toBe(false);
    expect(classifyWalletAction("sign").kind).toBe("sign");
    expect(classifyWalletAction("broadcast").kind).toBe("send");
  });

  it("keeps wallet writes off unless the build flag and the setting are both on", () => {
    expect(walletWritesEnabled(false, true)).toBe(false);
    expect(walletWritesEnabled(false, "true")).toBe(false);
    expect(walletWritesEnabled(true, false)).toBe(false);
    expect(walletWritesEnabled(true, "false")).toBe(false);
    expect(walletWritesEnabled(true, undefined)).toBe(false);
    expect(walletWritesEnabled(true, true)).toBe(true);
    expect(walletWritesEnabled(true, "true")).toBe(true);
    expect(readWalletBuildFlag(undefined)).toBe(false);
    expect(readWalletBuildFlag({})).toBe(false);
    expect(readWalletBuildFlag({ VITE_POLYAGENT_WALLET_WRITES: "on" })).toBe(true);
    expect(readWalletBuildFlag({ VITE_POLYAGENT_WALLET_WRITES: "true" })).toBe(false);
  });

  it("redacts secrets and refuses key material", () => {
    expect(redactArgs({ apiKey: "sk-live", note: "hi", nested: { privateKey: "abc" } })).toEqual({
      apiKey: "••••",
      note: "hi",
      nested: { privateKey: "••••" },
    });
    const hex = `0x${"ab".repeat(32)}`;
    expect(containsKeyMaterial({ data: hex })).toBe(true);
    expect(containsKeyMaterial({ note: "hello" })).toBe(false);
    expect(containsKeyMaterial("legal winner thank year wave sausage worth useful legal winner thank yellow")).toBe(true);
  });

  it("does not execute a spend the user denies, and does execute an allowed read", async () => {
    const calls: string[] = [];
    const tools = [
      { name: "polypad_prepare_buy", description: "Prepare a buy", parameters: { type: "object" } },
      { name: "polypad_list_tokens", description: "Browse tokens", parameters: { type: "object" } },
    ];
    let step = 0;
    const denied = await runTurn({
      messages: [{ role: "user", content: "buy" }],
      tools,
      approve: async () => false,
      execute: async (call: ToolCall) => {
        calls.push(call.name);
        return "ran";
      },
      complete: async (): Promise<{ content: string; toolCalls: ToolCall[] }> => {
        step += 1;
        if (step === 1) {
          return {
            content: "",
            toolCalls: [{ id: "c1", name: "polypad_prepare_buy", arguments: "{\"token\":\"POLY\"}" }],
          };
        }
        return { content: "I did not buy anything.", toolCalls: [] };
      },
    });
    expect(calls).toEqual([]);
    expect(denied.denied.map((call) => call.name)).toEqual(["polypad_prepare_buy"]);
    expect(denied.messages.at(-1)?.content).toBe("I did not buy anything.");

    const allowed = await runTurn({
      messages: [{ role: "user", content: "list" }],
      tools,
      approve: async () => {
        throw new Error("reads should not ask");
      },
      execute: async () => "tokens: []",
      complete: async (messages: ChatMessage[]) => {
        const last = messages.at(-1);
        if (last?.role === "tool") return { content: "No tokens.", toolCalls: [] };
        return {
          content: "",
          toolCalls: [{ id: "c2", name: "polypad_list_tokens", arguments: "{}" }],
        };
      },
    });
    expect(allowed.messages.some((message) => message.role === "tool" && message.content === "tokens: []")).toBe(true);
    expect(allowed.denied).toEqual([]);
  });
});
