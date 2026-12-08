/**
 * Model router. xAI Grok is the default. xAI chat goes through the
 * Responses API in responses.ts. OpenAI, OpenRouter, and custom
 * providers stay on chat completions. No API keys live in this module.
 */

import { modelToolContent } from "./code-exec";
import { userPromptText, type FileAttachment } from "./files";
import { chatContentParts, isImageAttachment, modelAcceptsImages, type ImageAttachment } from "./images";

export interface Provider {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  /** OS keychain account name. Not a secret. */
  keyAccount: string;
  /** Where to get an API key for this provider, if it has a console page. */
  keyUrl?: string;
}

export const PROVIDERS: readonly Provider[] = [
  {
    id: "xai",
    label: "xAI Grok",
    baseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-4.7",
    keyAccount: "provider:xai",
    keyUrl: "https://console.x.ai",
  },
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-5.2",
    keyAccount: "provider:openai",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "x-ai/grok-4.7",
    keyAccount: "provider:openrouter",
    keyUrl: "https://openrouter.ai/keys",
  },
  {
    id: "custom",
    label: "OpenAI-compatible",
    baseUrl: "",
    defaultModel: "",
    keyAccount: "provider:custom",
  },
];

export function defaultProvider(): Provider {
  return PROVIDERS[0];
}

export function getProvider(id: string): Provider {
  return PROVIDERS.find((provider) => provider.id === id) ?? defaultProvider();
}

export function providerBaseUrl(provider: Provider, customBaseUrl?: string): string {
  const base = (provider.id === "custom" ? customBaseUrl : provider.baseUrl) ?? "";
  const trimmed = base.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Provider base URL is empty.");
  return trimmed;
}

export function resolveModel(provider: Provider, model?: string): string {
  const resolved = (model ?? "").trim() || provider.defaultModel;
  if (!resolved) throw new Error("Model name is empty.");
  return resolved;
}

export function mergeCitations(current: Citation[], extra: Citation[]): Citation[] {
  const seen = new Set(current.map((citation) => citation.url));
  const next = current.slice();
  for (const citation of extra) {
    if (!citation.url || seen.has(citation.url)) continue;
    seen.add(citation.url);
    next.push(citation);
  }
  return next;
}

export function isAbortError(error: unknown): boolean {
  return !!error && typeof error === "object" && "name" in error && (error as { name?: string }).name === "AbortError";
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === "string" ? error : "";
}

/**
 * True for a failure worth one automatic retry with backoff: a network
 * failure (fetch throws TypeError) or a 5xx from the provider/proxy.
 * Never true for 401/402/403 or a denial — those must not be retried.
 */
export function isRetryableError(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  const message = errorText(error);
  if (!message) return false;
  if (/\b(401|402|403)\b/.test(message)) return false;
  return /\b(500|502|503|504)\b|returned 5\d\d|unavailable|timed out|network error|failed to fetch/i.test(message);
}

/** True for a 503/5xx failure: the case for one retry on a fallback model. */
export function isServerError(error: unknown): boolean {
  const message = errorText(error);
  if (!message) return false;
  if (/\b(401|402|403)\b/.test(message)) return false;
  return /\b(500|502|503|504)\b|returned 5\d\d|unavailable/i.test(message);
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface Citation {
  url: string;
  title: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: ImageAttachment[];
  files?: FileAttachment[];
  toolCallId?: string;
  name?: string;
  toolCalls?: ToolCall[];
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export interface PriceRate {
  usdPerMillionInput: number;
  usdPerMillionOutput: number;
}

export function estimateCost(usage: Usage, rate: PriceRate): number {
  const input = (usage.promptTokens / 1_000_000) * Math.max(0, rate.usdPerMillionInput);
  const output = (usage.completionTokens / 1_000_000) * Math.max(0, rate.usdPerMillionOutput);
  if (!Number.isFinite(input + output)) return 0;
  return input + output;
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
  };
}

export const EMPTY_USAGE: Usage = { promptTokens: 0, completionTokens: 0 };

export function buildChatRequest(input: {
  provider: Provider;
  model?: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  customBaseUrl?: string;
  stream?: boolean;
}): { url: string; body: Record<string, unknown> } {
  const trimmed = providerBaseUrl(input.provider, input.customBaseUrl);
  const model = resolveModel(input.provider, input.model);
  const imagesOk = modelAcceptsImages(input.provider.id, model);

  const messages = input.messages.map((message) => {
    if (message.role === "tool") {
      return {
        role: "tool",
        content: modelToolContent(message.content),
        tool_call_id: message.toolCallId ?? "",
      };
    }
    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      return {
        role: "assistant",
        content: message.content || null,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: call.arguments },
        })),
      };
    }
    const images = (message.images ?? []).filter(isImageAttachment);
    const text = userPromptText(message.content, message.files).trim();
    if (message.role === "user" && images.length > 0 && imagesOk) {
      return { role: "user", content: chatContentParts(text || "What's in this image?", images) };
    }
    return { role: message.role, content: message.role === "user" ? text || message.content : message.content };
  });

  const body: Record<string, unknown> = {
    model,
    messages,
    stream: input.stream !== false,
  };
  if (input.stream !== false) body.stream_options = { include_usage: true };
  if (input.tools && input.tools.length > 0) {
    body.tools = input.tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
    body.tool_choice = "auto";
  }
  return { url: `${trimmed}/chat/completions`, body };
}

export interface StreamDelta {
  content: string;
  toolCalls: Array<{ index: number; id?: string; name?: string; arguments?: string }>;
  usage?: Usage;
  finishReason?: string | null;
}

export interface PartialToolCall {
  index: number;
  id: string;
  name: string;
  arguments: string;
}

/** Split a byte stream buffer into complete SSE events. The tail is incomplete. */
export function takeSseEvents(buffer: string): { events: string[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const parts = normalized.split("\n\n");
  const rest = parts.pop() ?? "";
  return { events: parts.filter((part) => part.trim().length > 0), rest };
}

export function deltaFromSseEvent(raw: string): StreamDelta | "done" | null {
  const data = raw
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (!data) return null;
  if (data === "[DONE]") return "done";
  let json: {
    choices?: Array<{
      finish_reason?: string | null;
      delta?: {
        content?: string | null;
        tool_calls?: Array<{
          index?: number;
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  };
  try {
    json = JSON.parse(data) as typeof json;
  } catch {
    return null;
  }
  const choice = json.choices?.[0];
  const delta = choice?.delta ?? {};
  const toolCalls = Array.isArray(delta.tool_calls)
    ? delta.tool_calls.map((call) => ({
        index: call.index ?? 0,
        id: call.id,
        name: call.function?.name,
        arguments: call.function?.arguments,
      }))
    : [];
  const usage = json.usage
    ? {
        promptTokens: json.usage.prompt_tokens ?? 0,
        completionTokens: json.usage.completion_tokens ?? 0,
      }
    : undefined;
  return {
    content: typeof delta.content === "string" ? delta.content : "",
    toolCalls,
    usage,
    finishReason: choice?.finish_reason ?? null,
  };
}

export function mergeToolDeltas(current: PartialToolCall[], deltas: StreamDelta["toolCalls"]): PartialToolCall[] {
  const next = current.map((call) => ({ ...call }));
  for (const delta of deltas) {
    let slot = next.find((call) => call.index === delta.index);
    if (!slot) {
      slot = { index: delta.index, id: "", name: "", arguments: "" };
      next.push(slot);
    }
    if (delta.id) slot.id = delta.id;
    if (delta.name) slot.name += delta.name;
    if (delta.arguments) slot.arguments += delta.arguments;
  }
  next.sort((a, b) => a.index - b.index);
  return next;
}

export function finalizeToolCalls(partial: PartialToolCall[]): ToolCall[] {
  return partial
    .filter((call) => call.name.trim().length > 0)
    .map((call, index) => ({
      id: call.id || `call_${index}`,
      name: call.name,
      arguments: call.arguments || "{}",
    }));
}

export interface CollectedStream {
  content: string;
  toolCalls: ToolCall[];
  usage: Usage;
  finishReason: string | null;
  aborted: boolean;
}

/** Read an OpenAI-style SSE body. `onDelta` fires for each parsed event. */
export async function readSseStream(
  stream: ReadableStream<Uint8Array>,
  onDelta?: (delta: StreamDelta) => void,
  signal?: AbortSignal,
): Promise<CollectedStream> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let partial: PartialToolCall[] = [];
  let usage: Usage = { ...EMPTY_USAGE };
  let finishReason: string | null = null;
  let done = false;
  let aborted = false;

  const stop = () => {
    aborted = true;
    partial = [];
    done = true;
  };

  const consume = (events: string[]) => {
    for (const event of events) {
      if (signal?.aborted) {
        stop();
        return;
      }
      const delta = deltaFromSseEvent(event);
      if (delta === "done") {
        done = true;
        continue;
      }
      if (!delta) continue;
      if (delta.content) content += delta.content;
      if (delta.toolCalls.length > 0) partial = mergeToolDeltas(partial, delta.toolCalls);
      if (delta.usage) usage = delta.usage;
      if (delta.finishReason) finishReason = delta.finishReason;
      onDelta?.(delta);
      if (signal?.aborted) {
        stop();
        return;
      }
    }
  };

  try {
    while (!done) {
      if (signal?.aborted) {
        stop();
        break;
      }
      const { value, done: streamDone } = await reader.read();
      if (signal?.aborted) {
        stop();
        break;
      }
      if (streamDone) break;
      buffer += decoder.decode(value, { stream: true });
      const split = takeSseEvents(buffer);
      buffer = split.rest;
      consume(split.events);
    }
    if (!aborted) {
      buffer += decoder.decode();
      if (buffer.trim()) {
        const split = takeSseEvents(`${buffer}\n\n`);
        consume(split.events);
      }
    }
    return { content, toolCalls: aborted ? [] : finalizeToolCalls(partial), usage, finishReason, aborted };
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      return { content, toolCalls: [], usage, finishReason, aborted: true };
    }
    throw error;
  } finally {
    if (signal?.aborted) reader.cancel().catch(() => undefined);
  }
}

export async function streamChat(input: {
  url: string;
  apiKey: string;
  body: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onDelta?: (delta: StreamDelta) => void;
}): Promise<CollectedStream> {
  const fetchImpl = input.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(input.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.apiKey}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(input.body),
      signal: input.signal,
    });
  } catch (error) {
    if (isAbortError(error) || input.signal?.aborted) {
      return { content: "", toolCalls: [], usage: { ...EMPTY_USAGE }, finishReason: null, aborted: true };
    }
    throw error;
  }
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => "");
    throw new Error(providerErrorMessage(response.status, text));
  }
  return readSseStream(response.body, input.onDelta, input.signal);
}

export function providerErrorMessage(status: number, body: string): string {
  const trimmed = body.replace(/\s+/g, " ").trim().slice(0, 280);
  if (status === 401 || status === 403) return "The provider rejected the API key.";
  if (status === 429) return "The provider rate-limited the request. Wait a moment and try again.";
  if (trimmed) return `The provider returned ${status}: ${trimmed}`;
  return `The provider returned ${status}.`;
}
