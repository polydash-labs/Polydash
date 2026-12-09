/** A small xAI Responses request for the mobile app. The desktop app keeps its own client. */

export function buildXaiResponsesBody(input) {
  const text = String(input.text ?? "").trim();
  const images = (input.images ?? []).filter((url) => typeof url === "string" && url.startsWith("data:image/"));
  const content = images.length
    ? [...images.map((url) => ({ type: "input_image", image_url: url })), { type: "input_text", text: text || "What's in this image?" }]
    : text;
  const tools = [];
  if (input.webSearch) tools.push({ type: "web_search" });
  if (input.xSearch) tools.push({ type: "x_search" });
  const history = (input.history ?? [])
    .filter((message) => message && (message.role === "user" || message.role === "assistant") && typeof message.content === "string")
    .map((message) => ({ role: message.role, content: message.content }));
  const body = {
    model: input.model || "grok-4.7",
    input: [...history, { role: "user", content }],
    stream: true,
    store: true,
  };
  if (tools.length) body.tools = tools;
  return body;
}

export function takeSseEvents(buffer) {
  const parts = String(buffer).replace(/\r\n/g, "\n").split("\n\n");
  const rest = parts.pop() ?? "";
  return { events: parts.filter((part) => part.trim().length > 0), rest };
}

export function readResponsesDelta(raw) {
  const data = String(raw)
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  if (!data) return { text: "", citations: [], done: false };
  let json;
  try {
    json = JSON.parse(data);
  } catch {
    return { text: "", citations: [], done: false };
  }
  const type = typeof json.type === "string" ? json.type : "";
  if (type === "response.output_text.delta" && typeof json.delta === "string") {
    return { text: json.delta, citations: [], done: false };
  }
  if (type === "response.output_text.annotation.added") {
    return { text: "", citations: citationsFrom(json.annotation), done: false };
  }
  if (type === "response.completed" || type === "response.incomplete" || type === "response.failed") {
    const response = json.response && typeof json.response === "object" ? json.response : json;
    return { text: "", citations: citationsFromOutput(response.output), done: true, error: type === "response.failed" };
  }
  return { text: "", citations: [], done: false };
}

function citationsFrom(value) {
  if (!value || typeof value !== "object") return [];
  if (value.type != null && value.type !== "url_citation") return [];
  if (typeof value.url !== "string" || !/^https?:\/\//.test(value.url)) return [];
  return [{ url: value.url, title: typeof value.title === "string" ? value.title : "" }];
}

function citationsFromOutput(output) {
  if (!Array.isArray(output)) return [];
  const found = [];
  for (const item of output) {
    const content = item && typeof item === "object" ? item.content : null;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      const annotations = part && typeof part === "object" ? part.annotations : null;
      if (!Array.isArray(annotations)) continue;
      for (const annotation of annotations) found.push(...citationsFrom(annotation));
    }
  }
  return found;
}
