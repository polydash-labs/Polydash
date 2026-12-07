import { buildXaiResponsesBody, readResponsesDelta, takeSseEvents, type XaiCitation } from "polyagent-sync";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export async function streamXaiReply(input: {
  apiKey: string;
  text: string;
  history: ChatTurn[];
  images?: string[];
  onDelta?: (text: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<{ text: string; citations: XaiCitation[] }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const body = buildXaiResponsesBody({
    text: input.text,
    history: input.history,
    images: input.images,
    webSearch: true,
    xSearch: true,
  });
  const response = await fetchImpl("https://api.x.ai/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${input.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`xAI returned ${response.status}.`);
  const reader = response.body?.getReader?.();
  let raw = "";
  if (reader) {
    const decoder = new TextDecoder();
    let pending = "";
    let text = "";
    const citations: XaiCitation[] = [];
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      pending += decoder.decode(chunk.value, { stream: true });
      const split = takeSseEvents(pending);
      pending = split.rest;
      for (const event of split.events) {
        const piece = readResponsesDelta(event);
        if (piece.text) {
          text += piece.text;
          input.onDelta?.(text);
        }
        citations.push(...piece.citations);
      }
    }
    return { text, citations };
  }
  raw = await response.text();
  const split = takeSseEvents(raw.endsWith("\n\n") ? raw : `${raw}\n\n`);
  let text = "";
  const citations: XaiCitation[] = [];
  for (const event of split.events) {
    const piece = readResponsesDelta(event);
    text += piece.text;
    citations.push(...piece.citations);
  }
  input.onDelta?.(text);
  return { text, citations };
}
