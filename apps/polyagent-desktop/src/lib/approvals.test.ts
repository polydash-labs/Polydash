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

  it("stops connector writes and lets connector reads through", () => {
    // Reads are free.
    expect(classifyToolCall({ name: "calendar_list_events", readOnlyHint: true }).requiresApproval).toBe(false);
    expect(classifyToolCall({ name: "telegram_read_messages", readOnlyHint: true }).requiresApproval).toBe(false);
    expect(classifyToolCall({ name: "discord_read_messages", readOnlyHint: true }).requiresApproval).toBe(false);
    expect(classifyToolCall({ name: "linear_list_issues", readOnlyHint: true }).requiresApproval).toBe(false);
    expect(classifyToolCall({ name: "spotify_current_playback", readOnlyHint: true }).requiresApproval).toBe(false);
    // Sends and playback changes always stop for approval, even with a
    // read-only hint in the description — the name decides.
    expect(classifyToolCall({ name: "telegram_send_message", description: "Send a Telegram message" })).toMatchObject({
      kind: "send",
      requiresApproval: true,
    });
    expect(classifyToolCall({ name: "discord_send_message", description: "Send a Discord message" })).toMatchObject({
      kind: "send",
      requiresApproval: true,
    });
    expect(classifyToolCall({ name: "spotify_play", description: "Start playback" })).toMatchObject({
      kind: "mutate",
      requiresApproval: true,
    });
    expect(classifyToolCall({ name: "spotify_pause", description: "Pause playback" })).toMatchObject({
      kind: "mutate",
      requiresApproval: true,
    });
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
    // Full addresses never appear in the summary — shortened form only.
    expect(summary.lines).toContainEqual({ label: "To", value: "0x0000…0001" });
    expect(summary.lines).not.toContainEqual({ label: "To", value: "0x0000000000000000000000000000000000000001" });
    expect(summary.lines).toContainEqual({ label: "Amount", value: "10 USDG" });
    expect(JSON.stringify(summary)).not.toContain("sk-live");

    // Every spend says in the summary itself that nothing moves until
    // the user taps Approve — not just in the fine print below.
    expect(summary.lines).toContainEqual({
      label: "Before you approve",
      value: "Nothing moves until you tap Approve.",
    });

    // With the wallet read alongside, the summary shows the fee, what
    // is left under the daily limit today, and what is left after this.
    const withWallet = approvalSummary(
      "polypad_prepare_buy",
      { to: "0x655E6F7B3392e20F77FFFA40Db2D755F0294065F", amount: "10", token: "USDG", fee: "0.25 USDG" },
      { kind: "spend", requiresApproval: true, reason: "This prepares a buy." },
      { dailyCap: "100", dailySpent: "9.75" },
    );
    expect(withWallet.lines).toContainEqual({ label: "To", value: "0x655E…065F" });
    expect(withWallet.lines).toContainEqual({ label: "Fee", value: "0.25 USDG" });
    expect(withWallet.lines).toContainEqual({ label: "Daily limit", value: "$100.00" });
    expect(withWallet.lines).toContainEqual({ label: "Spent today", value: "$9.75" });
    expect(withWallet.lines).toContainEqual({ label: "Left today", value: "$90.25" });
    expect(withWallet.lines).toContainEqual({ label: "Left after this", value: "$80.25" });

    // A non-USDG amount never gets a "left after this" line — the cap
    // is in dollars and no conversion is guessed.
    const otherToken = approvalSummary(
      "polypad_prepare_buy",
      { to: "0x655E6F7B3392e20F77FFFA40Db2D755F0294065F", amount: "10", token: "POLYDASH" },
      { kind: "spend", requiresApproval: true, reason: "This prepares a buy." },
      { dailyCap: "100", dailySpent: "9.75" },
    );
    expect(otherToken.lines).toContainEqual({ label: "Left today", value: "$90.25" });
    expect(otherToken.lines).not.toContainEqual(expect.objectContaining({ label: "Left after this" }));

    // No wallet context, no cap lines — and a read never gets the
    // "nothing moves" line.
    expect(summary.lines).not.toContainEqual(expect.objectContaining({ label: "Daily limit" }));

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
