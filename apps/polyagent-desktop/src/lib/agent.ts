import { classifyToolCall, containsKeyMaterial, type ApprovalDecision } from "./approvals";
import {
  addUsage,
  EMPTY_USAGE,
  isAbortError,
  mergeCitations,
  type ChatMessage,
  type Citation,
  type ToolCall,
  type ToolDefinition,
  type Usage,
} from "./router";

export interface CompletionChunk {
  content: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  /** What this reply cost, in cents (hosted credits only). */
  costCents?: number;
  /** Remaining hosted balance in cents (hosted credits only). */
  balanceCents?: number;
  aborted?: boolean;
  citations?: Citation[];
}

export interface TurnResult {
  messages: ChatMessage[];
  usage: Usage;
  /** Total hosted cost for the turn, in cents (0 for BYO turns). */
  costCents: number;
  /** Remaining hosted balance in cents, from the last reply that reported one. */
  balanceCents?: number;
  denied: ToolCall[];
  stopped: boolean;
  citations: Citation[];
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
  signal?: AbortSignal;
}): Promise<TurnResult> {
  const messages = [...input.messages];
  const denied: ToolCall[] = [];
  let usage = { ...EMPTY_USAGE };
  let costCents = 0;
  let balanceCents: number | undefined;
  let citations: Citation[] = [];
  const maxSteps = input.maxSteps ?? 8;

  const stopped = (): TurnResult => {
    const pending = [...messages].reverse().find((message) => message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0);
    if (pending?.toolCalls) {
      const answered = new Set(messages.filter((message) => message.role === "tool").map((message) => message.toolCallId));
      for (const call of pending.toolCalls) {
        if (answered.has(call.id)) continue;
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: "Stopped by the user before this ran.",
        });
      }
    }
    return { messages, usage, costCents, balanceCents, denied, stopped: true, citations };
  };

  for (let step = 0; step < maxSteps; step += 1) {
    if (input.signal?.aborted) return stopped();
    let chunk: CompletionChunk;
    try {
      chunk = await input.complete(messages, input.tools);
    } catch (error) {
      if (isAbortError(error) || input.signal?.aborted) return stopped();
      throw error;
    }
    if (chunk.usage) usage = addUsage(usage, chunk.usage);
    if (typeof chunk.costCents === "number") costCents += chunk.costCents;
    if (typeof chunk.balanceCents === "number") balanceCents = chunk.balanceCents;
    if (chunk.citations?.length) citations = mergeCitations(citations, chunk.citations);
    if (chunk.aborted || input.signal?.aborted) {
      messages.push({ role: "assistant", content: chunk.content });
      return stopped();
    }
    if (!chunk.toolCalls.length) {
      messages.push({ role: "assistant", content: chunk.content });
      return { messages, usage, costCents, balanceCents, denied, stopped: false, citations };
    }
    messages.push({
      role: "assistant",
      content: chunk.content,
      toolCalls: chunk.toolCalls,
    });
    for (const call of chunk.toolCalls) {
      if (input.signal?.aborted) return stopped();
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
        if (input.signal?.aborted) return stopped();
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
      if (input.signal?.aborted) return stopped();
      try {
        const result = await input.execute(call, parsed.value);
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: clipToolResult(result),
        });
      } catch (error) {
        if (isAbortError(error) || input.signal?.aborted) return stopped();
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
  return { messages, usage, costCents, balanceCents, denied, stopped: false, citations };
}
