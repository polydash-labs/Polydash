import { describe, expect, it } from "vitest";
import { capHistory, CONTEXT_MAX_MESSAGES, summarizeDropped } from "./context";
import type { ChatMessage } from "./router";

function history(count: number): ChatMessage[] {
  const messages: ChatMessage[] = [];
  for (let index = 0; index < count; index += 1) {
    messages.push({
      role: index % 2 === 0 ? "user" : "assistant",
      content: `message ${index}`,
    });
  }
  return messages;
}

describe("context cap", () => {
  it("sends the whole history when it fits", () => {
    const plan = capHistory(history(10));
    expect(plan.messages).toHaveLength(10);
    expect(plan.summary).toBeNull();
    expect(plan.droppedCount).toBe(0);
    expect(plan.sentCount).toBe(10);
  });

  it("keeps only the last N messages and summarizes the rest", () => {
    const plan = capHistory(history(50));
    expect(plan.messages).toHaveLength(CONTEXT_MAX_MESSAGES);
    expect(plan.messages[0].content).toBe("message 10");
    expect(plan.messages.at(-1)?.content).toBe("message 49");
    expect(plan.droppedCount).toBe(10);
    expect(plan.sentCount).toBe(CONTEXT_MAX_MESSAGES + 1);
    expect(plan.summary).toContain("10 messages");
    expect(plan.summary).toContain("message 0");
  });

  it("carries a prior summary into the new summary", () => {
    const plan = capHistory(history(45), { priorSummary: "Earlier summary: the user likes concise answers." });
    expect(plan.summary).toContain("the user likes concise answers");
    expect(plan.droppedCount).toBe(5);
  });

  it("summarizes dropped turns in plain language", () => {
    const summary = summarizeDropped([
      { role: "user", content: "What is the Polyfund?" },
      { role: "assistant", content: "It is a tokenized fund." },
    ]);
    expect(summary).toContain("2 messages");
    expect(summary).toContain("What is the Polyfund?");
    expect(summary).toContain("It is a tokenized fund.");
  });
});
