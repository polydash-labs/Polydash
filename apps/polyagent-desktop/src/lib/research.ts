/**
 * Research mode. One plan, then several xAI web and X searches, then a
 * cited report. Search runs on the server. This module does not call
 * client tools.
 */

import type { ChatMessage, Citation, Usage } from "./router";
import { addUsage, EMPTY_USAGE, mergeCitations } from "./router";

export const MAX_RESEARCH_STEPS = 4;

export type ResearchSource = "web" | "x" | "both" | "plan" | "report";

export interface ResearchStep {
  title: string;
  query: string;
  source: ResearchSource;
  status: "pending" | "running" | "done";
  summary: string;
}

export interface ResearchCall {
  phase: "plan" | "search" | "report";
  webSearch: boolean;
  xSearch: boolean;
  messages: ChatMessage[];
}

export interface ResearchAnswer {
  content: string;
  citations?: Citation[];
  usage?: Usage;
  aborted?: boolean;
}

export interface ResearchReport {
  report: string;
  citations: Citation[];
  steps: ResearchStep[];
  usage: Usage;
  stopped: boolean;
}

export function parseResearchPlan(raw: string, question: string): ResearchStep[] {
  try {
    const parsed = extractJson(raw) as { steps?: unknown };
    if (!parsed || !Array.isArray(parsed.steps)) return fallbackPlan(question);
    const steps = parsed.steps.map((entry) => normalizeStep(entry)).filter((step): step is ResearchStep => step != null);
    if (steps.length === 0) return fallbackPlan(question);
    return steps.slice(0, MAX_RESEARCH_STEPS);
  } catch {
    return fallbackPlan(question);
  }
}

export function fallbackPlan(question: string): ResearchStep[] {
  const query = question.trim().slice(0, 300) || "the user's question";
  return [
    { title: "Web", query, source: "web", status: "pending", summary: "" },
    { title: "X", query, source: "x", status: "pending", summary: "" },
  ];
}

export function searchFlags(source: ResearchSource): { webSearch: boolean; xSearch: boolean } {
  if (source === "web") return { webSearch: true, xSearch: false };
  if (source === "x") return { webSearch: false, xSearch: true };
  if (source === "both") return { webSearch: true, xSearch: true };
  return { webSearch: false, xSearch: false };
}

export function citationsInMarkdown(text: string): Citation[] {
  const citations: Citation[] = [];
  const re = /\[[^\]]*]\((https?:\/\/[^)\s]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    citations.push({ url: match[1], title: "" });
  }
  return citations;
}

function normalizeStep(entry: unknown): ResearchStep | null {
  if (!entry || typeof entry !== "object") return null;
  const record = entry as { title?: unknown; query?: unknown; source?: unknown };
  const query = typeof record.query === "string" ? record.query.trim() : "";
  if (!query) return null;
  const source: ResearchSource = record.source === "web" || record.source === "x" || record.source === "both" ? record.source : "both";
  const title = typeof record.title === "string" && record.title.trim() ? record.title.trim().slice(0, 80) : query.slice(0, 80);
  return { title, query: query.slice(0, 400), source, status: "pending", summary: "" };
}

function extractJson(raw: string): unknown {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const text = fenced ? fenced[1] : raw;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Research plan was not JSON.");
  return JSON.parse(text.slice(start, end + 1)) as unknown;
}

function clone(steps: ResearchStep[]): ResearchStep[] {
  return steps.map((step) => ({ ...step }));
}

export async function runResearch(input: {
  question: string;
  context?: string;
  signal?: AbortSignal;
  ask: (call: ResearchCall) => Promise<ResearchAnswer>;
  onProgress?: (steps: ResearchStep[]) => void;
  onReportDelta?: (text: string) => void;
}): Promise<ResearchReport> {
  const question = input.question.trim();
  const steps: ResearchStep[] = [
    { title: "Plan", query: question, source: "plan", status: "running", summary: "" },
  ];
  const publish = () => input.onProgress?.(clone(steps));
  publish();
  let usage = { ...EMPTY_USAGE };
  let citations: Citation[] = [];
  const stopped = (report: string): ResearchReport => ({ report, citations, steps: clone(steps), usage, stopped: true });

  if (input.signal?.aborted) return stopped("");
  const planned = await input.ask({
    phase: "plan",
    webSearch: false,
    xSearch: false,
    messages: [
      {
        role: "system",
        content: "Plan a short research pass. Reply with JSON only, no prose: {\"steps\":[{\"title\":\"short label\",\"query\":\"search query\",\"source\":\"web\"|\"x\"|\"both\"}]}. Use 3 steps and mix web and X. Do not call tools.",
      },
      { role: "user", content: input.context ? `${question}\n\n${input.context}` : question },
    ],
  });
  if (planned.usage) usage = addUsage(usage, planned.usage);
  if (planned.aborted || input.signal?.aborted) return stopped("");
  steps[0] = { ...steps[0], status: "done", summary: "Plan ready." };
  const searches = parseResearchPlan(planned.content, question);
  steps.push(...searches);
  publish();

  const notes: string[] = [];
  for (const step of steps) {
    if (step.source === "plan") continue;
    if (input.signal?.aborted) return stopped("");
    step.status = "running";
    publish();
    const flags = searchFlags(step.source);
    const answer = await input.ask({
      phase: "search",
      ...flags,
      messages: [
        { role: "system", content: "Search and answer in under 140 words. Include the concrete facts and markdown links to the sources." },
        { role: "user", content: step.query },
      ],
    });
    if (answer.usage) usage = addUsage(usage, answer.usage);
    citations = mergeCitations(citations, answer.citations ?? []);
    citations = mergeCitations(citations, citationsInMarkdown(answer.content));
    step.status = "done";
    step.summary = answer.content.trim().slice(0, 2_000);
    notes.push(`## ${step.title}\n${step.summary || "(no notes)"}`);
    publish();
    if (answer.aborted || input.signal?.aborted) return stopped("");
  }

  steps.push({ title: "Report", query: question, source: "report", status: "running", summary: "" });
  publish();
  let report = "";
  const final = await input.ask({
    phase: "report",
    webSearch: false,
    xSearch: false,
    messages: [
      {
        role: "system",
        content: "Write a research report in markdown. Use short headings, then a conclusion. Keep the source links from the notes. Do not call tools.",
      },
      { role: "user", content: `${question}\n\nNotes:\n${notes.join("\n\n")}` },
    ],
  });
  if (final.usage) usage = addUsage(usage, final.usage);
  citations = mergeCitations(citations, final.citations ?? []);
  citations = mergeCitations(citations, citationsInMarkdown(final.content));
  report = final.content.trim();
  const reportStep = steps[steps.length - 1];
  reportStep.status = "done";
  reportStep.summary = report.slice(0, 500);
  publish();
  input.onReportDelta?.(report);
  if (final.aborted || input.signal?.aborted) return stopped(report);
  return { report, citations, steps: clone(steps), usage, stopped: false };
}
