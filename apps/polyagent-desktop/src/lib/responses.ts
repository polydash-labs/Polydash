/**
 * xAI Responses API (POST /v1/responses).
 *
 * Web and X search are server-side tools and run inside the request.
 * Client function tools pause the response. The next request continues
 * with function_call_output and previous_response_id (stored on xAI for
 * 30 days). Event shapes follow xAI's streaming guide: response.output_text.delta
 * carries answer text, response.output_item.done finishes a tool call in one
 * chunk, and response.completed carries usage plus citation annotations.
 * There is no [DONE] sentinel.
 */

import { modelToolContent } from "./code-exec";
import { userPromptText } from "./files";
import { isImageAttachment, modelAcceptsImages, responsesContentParts, type ImageAttachment } from "./images";
import {
  EMPTY_USAGE,
  mergeCitations,
  providerBaseUrl,
  providerErrorMessage,
  resolveModel,
  takeSseEvents,
  isAbortError,
  type ChatMessage,
  type Citation,
  type Provider,
  type ToolCall,
  type ToolDefinition,
  type Usage,
} from "./router";

export interface ResponsesSnapshot {
  content: string;
  toolCalls: ToolCall[];
  citations: Citation[];
  usage: Usage;
  responseId: string | null;
  done: boolean;
  aborted: boolean;
  error?: string;
}

export function emptyResponsesSnapshot(): ResponsesSnapshot {
  return {
    content: "",
    toolCalls: [],
    citations: [],
    usage: { ...EMPTY_USAGE },
    responseId: null,
    done: false,
    aborted: false,
  };
}

function safeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function citationsFromUnknown(value: unknown): Citation[] {
  if (!Array.isArray(value)) return [];
  const citations: Citation[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      const url = safeHttpUrl(entry);
      if (url) citations.push({ url, title: "" });
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const annotation = entry as Record<string, unknown>;
    if (annotation.type != null && annotation.type !== "url_citation") continue;
    if (typeof annotation.url !== "string") continue;
    const url = safeHttpUrl(annotation.url);
    if (!url) continue;
    citations.push({ url, title: typeof annotation.title === "string" ? annotation.title : "" });
  }
  return citations;
}

function argumentsText(value: unknown): string {
  if (typeof value === "string" && value.trim()) return value;
  if (value && typeof value === "object") return JSON.stringify(value);
  return "{}";
}

function toolCallFromItem(item: Record<string, unknown>): ToolCall | null {
  if (item.type !== "function_call") return null;
  const name = typeof item.name === "string" ? item.name.trim() : "";
  if (!name) return null;
  const callId = typeof item.call_id === "string" && item.call_id
    ? item.call_id
    : typeof item.id === "string" && item.id
      ? item.id
      : "";
  return {
    id: callId || `call_${name}`,
    name,
    arguments: argumentsText(item.arguments),
  };
}

function upsertToolCall(toolCalls: ToolCall[], call: ToolCall): ToolCall[] {
  const index = toolCalls.findIndex((item) => item.id === call.id);
  if (index < 0) return [...toolCalls, call];
  const next = toolCalls.slice();
  const current = next[index];
  next[index] = {
    id: current.id,
    name: call.name || current.name,
    arguments: call.arguments && call.arguments !== "{}" ? call.arguments : current.arguments,
  };
  return next;
}

interface OutputRead {
  text: string;
  toolCalls: ToolCall[];
  citations: Citation[];
}

function readOutput(output: unknown): OutputRead {
  const read: OutputRead = { text: "", toolCalls: [], citations: [] };
  if (!Array.isArray(output)) return read;
  for (const entry of output) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const call = toolCallFromItem(item);
    if (call) {
      read.toolCalls = upsertToolCall(read.toolCalls, call);
      continue;
    }
    if (item.type !== "message" || !Array.isArray(item.content)) continue;
    for (const part of item.content) {
      if (!part || typeof part !== "object") continue;
      const content = part as Record<string, unknown>;
      if (content.type !== "output_text") continue;
      if (typeof content.text === "string") read.text += content.text;
      read.citations = mergeCitations(read.citations, citationsFromUnknown(content.annotations));
    }
  }
  return read;
}

function usageFromUnknown(value: unknown): Usage | undefined {
  if (!value || typeof value !== "object") return undefined;
  const usage = value as Record<string, unknown>;
  const prompt = typeof usage.input_tokens === "number"
    ? usage.input_tokens
    : typeof usage.prompt_tokens === "number"
      ? usage.prompt_tokens
      : null;
  const completion = typeof usage.output_tokens === "number"
    ? usage.output_tokens
    : typeof usage.completion_tokens === "number"
      ? usage.completion_tokens
      : null;
  if (prompt == null && completion == null) return undefined;
  return { promptTokens: prompt ?? 0, completionTokens: completion ?? 0 };
}

export function parseResponsesEvent(raw: string): { type: string; data: Record<string, unknown> } | null {
  let eventName = "";
  const dataLines: string[] = [];
  for (const line of raw.split("\n")) {
    if (line.startsWith("event:")) eventName = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
  }
  const data = dataLines.join("\n");
  if (!data) return null;
  if (data === "[DONE]") return { type: "done", data: {} };
  try {
    const json = JSON.parse(data) as Record<string, unknown>;
    const type = typeof json.type === "string" && json.type ? json.type : eventName;
    if (!type) return null;
    return { type, data: json };
  } catch {
    return null;
  }
}

export function applyResponsesEvent(
  snapshot: ResponsesSnapshot,
  raw: string,
  onDelta?: (text: string) => void,
): ResponsesSnapshot {
  const parsed = parseResponsesEvent(raw);
  if (!parsed || parsed.type === "done") {
    return parsed?.type === "done" ? { ...snapshot, done: true } : snapshot;
  }
  const { type, data } = parsed;
  if (type === "response.output_text.delta") {
    const delta = typeof data.delta === "string" ? data.delta : "";
    if (!delta) return snapshot;
    onDelta?.(delta);
    return { ...snapshot, content: snapshot.content + delta };
  }
  if (type === "response.output_text.annotation.added") {
    return { ...snapshot, citations: mergeCitations(snapshot.citations, citationsFromUnknown([data.annotation])) };
  }
  if (type === "response.output_item.added" || type === "response.output_item.done") {
    const item = data.item;
    if (!item || typeof item !== "object") return snapshot;
    const call = toolCallFromItem(item as Record<string, unknown>);
    if (!call) return snapshot;
    return { ...snapshot, toolCalls: upsertToolCall(snapshot.toolCalls, call) };
  }
  if (type === "response.created" || type === "response.in_progress") {
    const response = data.response;
    if (!response || typeof response !== "object") return snapshot;
    const id = (response as Record<string, unknown>).id;
    return typeof id === "string" && id ? { ...snapshot, responseId: id } : snapshot;
  }
  if (type !== "response.completed" && type !== "response.incomplete" && type !== "response.failed") {
    return snapshot;
  }
  const response = (data.response && typeof data.response === "object" ? data.response : data) as Record<string, unknown>;
  const output = readOutput(response.output);
  const citations = mergeCitations(
    mergeCitations(snapshot.citations, output.citations),
    citationsFromUnknown(response.citations),
  );
  const usage = usageFromUnknown(response.usage) ?? snapshot.usage;
  const responseId = typeof response.id === "string" && response.id ? response.id : snapshot.responseId;
  let error = "";
  if (type === "response.failed") {
    const failure = response.error;
    if (failure && typeof failure === "object" && typeof (failure as { message?: unknown }).message === "string") {
      error = (failure as { message: string }).message.replace(/\s+/g, " ").trim().slice(0, 280);
    }
  }
  return {
    content: output.text || snapshot.content,
    toolCalls: output.toolCalls.length > 0 ? output.toolCalls : snapshot.toolCalls,
    citations,
    usage,
    responseId,
    done: true,
    aborted: false,
    error: error || undefined,
  };
}

export function collectResponsesSse(raw: string): ResponsesSnapshot {
  const padded = raw.endsWith("\n\n") ? raw : `${raw}\n\n`;
  const split = takeSseEvents(padded);
  let snapshot = emptyResponsesSnapshot();
  for (const event of split.events) snapshot = applyResponsesEvent(snapshot, event);
  return snapshot;
}

function usableImages(images: ImageAttachment[] | undefined): ImageAttachment[] {
  return (images ?? []).filter(isImageAttachment);
}

export function toResponsesInput(messages: ChatMessage[], imagesOk: boolean): unknown[] {
  const items: unknown[] = [];
  for (const message of messages) {
    if (message.role === "tool") {
      items.push({
        type: "function_call_output",
        call_id: message.toolCallId ?? "",
        output: modelToolContent(message.content),
      });
      continue;
    }
    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      if (message.content) items.push({ role: "assistant", content: message.content });
      for (const call of message.toolCalls) {
        items.push({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: call.arguments,
        });
      }
      continue;
    }
    const images = imagesOk ? usableImages(message.images) : [];
    const text = message.role === "user" ? userPromptText(message.content, message.files).trim() : message.content;
    if (message.role === "user" && images.length > 0) {
      items.push({ role: "user", content: responsesContentParts(text || "What's in this image?", images) });
      continue;
    }
    items.push({ role: message.role, content: message.role === "user" ? text || message.content : message.content });
  }
  return items;
}

function pendingToolOutputs(messages: ChatMessage[]): ChatMessage[] {
  let last = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === "assistant" && message.toolCalls && message.toolCalls.length > 0) {
      last = index;
      break;
    }
  }
  if (last < 0) return [];
  return messages.slice(last + 1).filter((message) => message.role === "tool");
}

export function buildResponsesRequest(input: {
  provider: Provider;
  model?: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  customBaseUrl?: string;
  webSearch?: boolean;
  xSearch?: boolean;
  previousResponseId?: string | null;
}): { url: string; body: Record<string, unknown> } {
  const base = providerBaseUrl(input.provider, input.customBaseUrl);
  const model = resolveModel(input.provider, input.model);
  const imagesOk = modelAcceptsImages(input.provider.id, model);
  const continuing = Boolean(input.previousResponseId);
  const source = continuing ? pendingToolOutputs(input.messages) : input.messages;
  const tools: Array<Record<string, unknown>> = [];
  if (input.webSearch) tools.push({ type: "web_search" });
  if (input.xSearch) tools.push({ type: "x_search" });
  for (const tool of input.tools ?? []) {
    tools.push({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    });
  }
  const body: Record<string, unknown> = {
    model,
    input: toResponsesInput(source, imagesOk && !continuing),
    stream: true,
    store: true,
  };
  if (input.previousResponseId) body.previous_response_id = input.previousResponseId;
  if (tools.length > 0) body.tools = tools;
  return { url: `${base}/responses`, body };
}

export async function readResponsesStream(
  stream: ReadableStream<Uint8Array>,
  options?: { signal?: AbortSignal; onDelta?: (text: string) => void },
): Promise<ResponsesSnapshot> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const signal = options?.signal;
  let buffer = "";
  let snapshot = emptyResponsesSnapshot();

  const stop = () => {
    snapshot = { ...snapshot, aborted: true, toolCalls: [], done: true };
  };

  try {
    while (!snapshot.done) {
      if (signal?.aborted) {
        stop();
        break;
      }
      const { value, done } = await reader.read();
      if (signal?.aborted) {
        stop();
        break;
      }
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const split = takeSseEvents(buffer);
      buffer = split.rest;
      for (const event of split.events) {
        if (signal?.aborted) {
          stop();
          break;
        }
        snapshot = applyResponsesEvent(snapshot, event, options?.onDelta);
        if (signal?.aborted) {
          stop();
          break;
        }
      }
    }
    if (!snapshot.aborted && buffer.trim()) {
      buffer += decoder.decode();
      const split = takeSseEvents(`${buffer}\n\n`);
      for (const event of split.events) {
        if (signal?.aborted) {
          stop();
          break;
        }
        snapshot = applyResponsesEvent(snapshot, event, options?.onDelta);
        if (signal?.aborted) stop();
      }
    }
    if (snapshot.error && !snapshot.aborted) {
      throw new Error(snapshot.error || "The provider failed to complete the response.");
    }
    return snapshot;
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) {
      return { ...snapshot, aborted: true, toolCalls: [], done: true };
    }
    throw error;
  } finally {
    if (signal?.aborted) reader.cancel().catch(() => undefined);
  }
}

export async function streamResponses(input: {
  url: string;
  apiKey: string;
  body: Record<string, unknown>;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}): Promise<ResponsesSnapshot> {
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
    if (isAbortError(error) || input.signal?.aborted) return { ...emptyResponsesSnapshot(), aborted: true, done: true };
    throw error;
  }
  if (!response.ok || !response.body) {
    const text = await response.text().catch(() => "");
    throw new Error(providerErrorMessage(response.status, text));
  }
  return readResponsesStream(response.body, { signal: input.signal, onDelta: input.onDelta });
}

export function responsesCompleter(input: {
  provider: Provider;
  model?: string;
  customBaseUrl?: string;
  getApiKey: () => Promise<string | null>;
  webSearch: boolean;
  xSearch: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onDelta?: (text: string) => void;
}): (messages: ChatMessage[], tools: ToolDefinition[]) => Promise<{
  content: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  aborted?: boolean;
  citations?: Citation[];
}> {
  let previousResponseId: string | null = null;
  return async (messages, tools) => {
    const apiKey = await input.getApiKey();
    if (!apiKey) throw new Error(`Add a ${input.provider.label} API key in Settings.`);
    if (input.signal?.aborted) {
      return { content: "", toolCalls: [], aborted: true, citations: [] };
    }
    const request = buildResponsesRequest({
      provider: input.provider,
      model: input.model,
      customBaseUrl: input.customBaseUrl,
      messages,
      tools,
      webSearch: input.webSearch,
      xSearch: input.xSearch,
      previousResponseId,
    });
    const collected = await streamResponses({
      url: request.url,
      apiKey,
      body: request.body,
      fetchImpl: input.fetchImpl,
      signal: input.signal,
      onDelta: input.onDelta,
    });
    if (collected.responseId && !collected.aborted) previousResponseId = collected.responseId;
    return {
      content: collected.content,
      toolCalls: collected.aborted ? [] : collected.toolCalls,
      usage: collected.usage,
      aborted: collected.aborted,
      citations: collected.citations,
    };
  };
}
