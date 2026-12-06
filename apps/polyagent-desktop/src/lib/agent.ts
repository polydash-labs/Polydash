import { classifyToolCall, containsKeyMaterial, type ApprovalDecision } from "./approvals";
import { addUsage, EMPTY_USAGE, type ChatMessage, type ToolCall, type ToolDefinition, type Usage } from "./router";

export interface CompletionChunk {
  content: string;
  toolCalls: ToolCall[];
  usage?: Usage;
}

export interface TurnResult {
  messages: ChatMessage[];
  usage: Usage;
  denied: ToolCall[];
}

const MAX_TOOL_RESULT = 24_000;

export function clipToolResult(text: string): string {
  if (text.length <= MAX_TOOL_RESULT) return text;
  return `${text.slice(0, MAX_TOOL_RESULT)}\n…[truncated]`;
}

export function parseToolArguments(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const text = raw.trim() || "{}";
  try {
    const value = JSON.parse(text) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, error: "Tool arguments must be a JSON object." };
    }
    return { ok: true, value: value as Record<string, unknown> };
  } catch {
    return { ok: false, error: "Tool arguments were not valid JSON." };
  }
}

/**
 * One user turn: call the model, and for each tool either run it or stop
 * for approval. `approve` is only invoked when the decision requires it.
 */
export async function runTurn(input: {
  messages: ChatMessage[];
  tools: ToolDefinition[];
  complete: (messages: ChatMessage[], tools: ToolDefinition[]) => Promise<CompletionChunk>;
  execute: (call: ToolCall, args: Record<string, unknown>) => Promise<string>;
  approve: (call: ToolCall, decision: ApprovalDecision, args: Record<string, unknown>) => Promise<boolean>;
  classify?: (call: ToolCall, args: Record<string, unknown>) => ApprovalDecision;
  maxSteps?: number;
}): Promise<TurnResult> {
  const messages = [...input.messages];
  const denied: ToolCall[] = [];
  let usage = { ...EMPTY_USAGE };
  const maxSteps = input.maxSteps ?? 8;

  for (let step = 0; step < maxSteps; step += 1) {
    const chunk = await input.complete(messages, input.tools);
    if (chunk.usage) usage = addUsage(usage, chunk.usage);
    if (!chunk.toolCalls.length) {
      messages.push({ role: "assistant", content: chunk.content });
      return { messages, usage, denied };
    }
    messages.push({
      role: "assistant",
      content: chunk.content,
      toolCalls: chunk.toolCalls,
    });
    for (const call of chunk.toolCalls) {
      const parsed = parseToolArguments(call.arguments);
      if (!parsed.ok) {
        messages.push({ role: "tool", toolCallId: call.id, name: call.name, content: parsed.error });
        continue;
      }
      if (containsKeyMaterial(parsed.value)) {
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: "Refused: arguments looked like a private key or seed phrase. Nothing was sent.",
        });
        denied.push(call);
        continue;
      }
      const decision = (input.classify ?? ((toolCall, args) => classifyToolCall({
        name: toolCall.name,
        arguments: args,
      })))(call, parsed.value);
      if (decision.requiresApproval) {
        const allowed = await input.approve(call, decision, parsed.value);
        if (!allowed) {
          denied.push(call);
          messages.push({
            role: "tool",
            toolCallId: call.id,
            name: call.name,
            content: "The user denied this action. Do not retry it. Explain what you would have done.",
          });
          continue;
        }
      }
      try {
        const result = await input.execute(call, parsed.value);
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: clipToolResult(result),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Tool failed.";
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: `Tool error: ${message}`,
        });
      }
    }
  }
  messages.push({
    role: "assistant",
    content: "Stopped after several tool steps so this turn cannot run forever.",
  });
  return { messages, usage, denied };
}
