import { describe, expect, it } from "vitest";
import { getProvider } from "./router";
import { buildResponsesRequest } from "./responses";
import { fallbackPlan, parseResearchPlan, runResearch, searchFlags } from "./research";

describe("research mode", () => {
  it("parses a plan and falls back to web plus X", () => {
    const planned = parseResearchPlan(`Here:\n\`\`\`json\n{"steps":[
      {"title":"News","query":"solana news","source":"web"},
      {"title":"Posts","query":"solana posts","source":"x"},
      {"title":"Both","query":"solana price","source":"nope"},
      {"title":"Extra","query":"one","source":"web"},
      {"title":"Extra 2","query":"two","source":"web"},
      {"title":"Extra 3","query":"three","source":"web"}
    ]}\n\`\`\``, "ignored");
    expect(planned.map((step) => step.source)).toEqual(["web", "x", "both", "web"]);
    expect(planned).toHaveLength(4);
    expect(fallbackPlan("what happened").map((step) => step.source)).toEqual(["web", "x"]);
    expect(parseResearchPlan("not json", "topic").map((step) => step.query)).toEqual(["topic", "topic"]);
  });

  it("builds an X-only search request for an X step", () => {
    const flags = searchFlags("x");
    const { url, body } = buildResponsesRequest({
      provider: getProvider("xai"),
      messages: [{ role: "user", content: "solana posts" }],
      webSearch: flags.webSearch,
      xSearch: flags.xSearch,
    });
    expect(url).toBe("https://api.x.ai/v1/responses");
    expect(body.tools).toEqual([{ type: "x_search" }]);
    expect(searchFlags("web")).toEqual({ webSearch: true, xSearch: false });
    expect(searchFlags("both")).toEqual({ webSearch: true, xSearch: true });
  });

  it("runs a plan, several searches, and a cited report", async () => {
    const calls: Array<{ phase: string; webSearch: boolean; xSearch: boolean }> = [];
    const seen: string[] = [];
    const plan = JSON.stringify({
      steps: [
        { title: "News", query: "solana news", source: "web" },
        { title: "Posts", query: "solana posts", source: "x" },
      ],
    });
    const result = await runResearch({
      question: "What happened with solana?",
      onProgress: (steps) => seen.push(steps.map((step) => `${step.title}:${step.status}`).join("|")),
      ask: async (call) => {
        calls.push({ phase: call.phase, webSearch: call.webSearch, xSearch: call.xSearch });
        if (call.phase === "plan") return { content: plan, usage: { promptTokens: 3, completionTokens: 2 } };
        if (call.phase === "search") {
          return {
            content: "Fact. [1](https://example.com/a)",
            citations: [{ url: "https://x.ai/news", title: "1" }],
            usage: { promptTokens: 4, completionTokens: 2 },
          };
        }
        return { content: "Report\n\nSee [2](https://example.com/b).", usage: { promptTokens: 5, completionTokens: 3 } };
      },
    });
    expect(calls.map((call) => call.phase)).toEqual(["plan", "search", "search", "report"]);
    expect(calls[1]).toMatchObject({ webSearch: true, xSearch: false });
    expect(calls[2]).toMatchObject({ webSearch: false, xSearch: true });
    expect(calls[0]).toMatchObject({ webSearch: false, xSearch: false });
    expect(result.report).toContain("Report");
    expect(result.stopped).toBe(false);
    expect(result.steps.map((step) => step.status)).toEqual(["done", "done", "done", "done"]);
    expect(result.citations.map((citation) => citation.url)).toEqual([
      "https://x.ai/news",
      "https://example.com/a",
      "https://example.com/b",
    ]);
    expect(result.usage).toEqual({ promptTokens: 16, completionTokens: 9 });
    expect(seen.some((line) => line.includes("News:running"))).toBe(true);
    expect(seen.at(-1)).toContain("Report:done");
  });

  it("stops before the searches when the turn is aborted", async () => {
    const controller = new AbortController();
    let calls = 0;
    const result = await runResearch({
      question: "topic",
      signal: controller.signal,
      ask: async () => {
        calls += 1;
        controller.abort();
        return { content: "not json" };
      },
    });
    expect(calls).toBe(1);
    expect(result.stopped).toBe(true);
    expect(result.report).toBe("");
  });
});
