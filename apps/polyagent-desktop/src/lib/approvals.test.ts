import { describe, expect, it } from "vitest";
import {
  approvalSummary,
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

  it("summarizes an approval in plain words and redacts secrets in the summary", () => {
    const summary = approvalSummary(
      "polypad_prepare_buy",
      { to: "0x0000000000000000000000000000000000000001", amount: "10", token: "USDG", apiKey: "sk-live" },
      { kind: "spend", requiresApproval: true, reason: "This prepares a buy." },
    );
    expect(summary.title).toBe("Approve this spend?");
    expect(summary.tool).toBe("prepare buy");
    expect(summary.lines).toContainEqual({ label: "What", value: "This prepares a buy." });
    expect(summary.lines).toContainEqual({ label: "To", value: "0x0000000000000000000000000000000000000001" });
    expect(summary.lines).toContainEqual({ label: "Amount", value: "10 USDG" });
    expect(JSON.stringify(summary)).not.toContain("sk-live");

    // A Polypad prepare says plainly in the dialog that nothing moves
    // yet — approving it is not approving a completed payment.
    expect(summary.lines).toContainEqual({
      label: "Sending",
      value: "Nothing moves yet — this only prepares it. You sign it in your own wallet afterwards.",
    });
    const pay = approvalSummary(
      "polypad_pay_agent",
      { recipient: "Pilot Agent", amountUsd: "10" },
      { kind: "spend", requiresApproval: true, reason: "Pay an agent." },
    );
    expect(pay.lines).toContainEqual({ label: "To", value: "Pilot Agent" });
    expect(pay.lines).toContainEqual({
      label: "Sending",
      value: "Nothing moves yet — this only prepares it. You sign it in your own wallet afterwards.",
    });
    const read = approvalSummary(
      "polypad_get_fund",
      { fund: "Polyfund" },
      { kind: "read", requiresApproval: false, reason: "This tool is marked read-only." },
    );
    expect(read.lines).not.toContainEqual(expect.objectContaining({ label: "Sending" }));

    const shell = approvalSummary(
      "computer_shell",
      { command: "ls" },
      { kind: "read", requiresApproval: false, reason: "This is a read-only shell command." },
    );
    expect(shell.title).toBe("Approve this read?");
    expect(shell.lines).toContainEqual({ label: "Command", value: "ls" });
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
