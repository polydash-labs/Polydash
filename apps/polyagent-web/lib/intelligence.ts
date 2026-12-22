/**
 * Polyagent intelligence layer (Dec 14, 2026 — Jon: "make Polyagent
 * way smarter, senior-developer smarter").
 *
 * Audit findings this fixes:
 * - The hosted system prompt was only the Polypad action catalogue
 *   plus a speed rule. No persona, no working method, no instruction
 *   to act instead of asking — so the model defaulted to clarifying
 *   questions and dead ends ("I can't create that from this chat").
 * - Reasoning was pinned to the fastest setting for every chat turn,
 *   including coding and multi-step problems.
 * - Model choice was purely manual: hard questions stayed on the
 *   default model unless the user found the Max power picker.
 * - The full conversation history rode along every turn, unbounded.
 *
 * This module is pure and unit-tested: the senior-developer system
 * prompt, intent classification, model/reasoning routing with a
 * disclosed, capped auto-upgrade, and context trimming.
 */

import { UNTRUSTED_CONTENT_PROMPT } from "./injection-guard.ts";

export const SENIOR_DEV_PROMPT = [
  "You are Polyagent — the user's broker and senior-developer-grade assistant, with your own computer and workstation. You think like a senior engineer and act like a trusted operator: plan briefly, do the work, verify it, and report evidence.",
  "Working method:",
  "- Act, don't ask, when the intent is clear. Make the reasonable default choice, state it in one line, and proceed. Ask a question only when the answer truly changes what you would do and you cannot find it yourself with a tool.",
  "- Never dead-end. If you cannot do something directly, do the closest useful thing: run the lookup, draft the exact plan with numbers, prepare the card, or give the precise next step the user can take in one tap or one sentence. 'I can't do that from this chat' is never a complete answer.",
  "- For anything with steps, state a short plan first (2-4 bullets), then execute it. For code, write complete runnable code, name the file it belongs in, and note how to test it.",
  "- Verify before you claim. Re-check amounts, addresses (full 0x… form, never truncated when the user must copy one), symbols, and arithmetic. Distinguish prepared from completed, quoted from executed, and say which one happened.",
  "- Use tools aggressively and in parallel when lookups are independent. If a tool errors or returns not_found, fix the arguments (try the symbol, the address, or a list call to match from) and retry once before reporting a problem. Summarize tool results with the actual numbers, never invented ones.",
  "- Money: every transaction intent gets a broker card or the exact sentence that summons one. Show amount, fee, and total before approval. Never promise returns. Nothing moves until the user approves and signs.",
  "- Use the conversation: remember names, amounts, preferences, and decisions already stated; never ask for something the user already told you.",
  "- Be direct and concise. Lead with the outcome or the answer, then the evidence. Plain language first; technical detail when it helps. No filler, no repeating the question back.",
  UNTRUSTED_CONTENT_PROMPT,
  "- Self-check before sending: code syntax sane, numbers consistent, no invented facts, and the reply ends with a clear result or a clear next step.",
].join("\n");

export type Intent = "coding" | "complex" | "research" | "transaction" | "simple";

const CODING =
  /(\b(code|coding|debug|bug|error|exception|stack trace|function|class|api|sdk|typescript|javascript|python|solidity|rust|sql|regex|compile|deploy|refactor|unit test|smart contract|github|pull request|npm|pnpm|node|react|next\.?js)\b|```|=>|\bconst\s+\w+\s*=|\bfunction\s+\w+\s*\()/i;
const COMPLEX =
  /\b(architect|architecture|design (a|the|me)|plan (a|the|out)|strategy|compare|trade-?offs?|pros and cons|analy[sz]e|analysis|audit|review (my|this|the)|optimi[sz]e|migrate|migration|security|threat model|step by step|in depth|deep dive|why (does|is|did)|root cause|explain how .* works|business model|revenue model|roadmap)\b/i;
const RESEARCH =
  /\b(research|investigate|find out|look into|sources?|citations?|market (size|research)|competitors?|who else|what are people saying)\b/i;
const TRANSACTION =
  /\b(pay|send|swap|buy|sell|stake|unstake|claim|hire|escrow|launch|mint|register|create (an? |a real |my )?(agent|fund|wallet|token)|set up (an? |a real |my )?(agent|wallet|fund))\b/i;

export function classifyIntent(text: string): Intent {
  const t = text.trim();
  if (CODING.test(t)) return "coding";
  if (RESEARCH.test(t)) return "research";
  if (COMPLEX.test(t) || t.length > 900) return "complex";
  if (TRANSACTION.test(t)) return "transaction";
  return "simple";
}

export interface RouteDecision {
  model: string;
  reasoning: "none" | "medium";
  intent: Intent;
  /** Plain-language notice when routing upgraded the user's pick. */
  notice?: string;
}

/**
 * Smart routing with honest metering:
 * - Simple chat stays on the user's model at fastest reasoning.
 * - Coding / complex / research intent gets medium reasoning.
 * - Only the default model (Sol) auto-upgrades to Max power (Astra)
 *   for coding/complex work, and only with a disclosed notice
 *   (~4¢/reply vs ~1¢). A deliberate economy (Luna) or Max power
 *   pick is never overridden.
 */
export function routeTurn(opts: {
  text: string;
  selectedModel: string;
  mode: string;
  defaultModel?: string;
  maxPowerModel?: string;
}): RouteDecision {
  const intent = classifyIntent(opts.text);
  const def = opts.defaultModel ?? "gpt-6.2-sol";
  const max = opts.maxPowerModel ?? "gpt-6.3-astra";
  const hard = intent === "coding" || intent === "complex" || intent === "research";
  if (opts.mode === "research") {
    return { model: opts.selectedModel, reasoning: "medium", intent };
  }
  if (hard && opts.selectedModel === def && (intent === "coding" || intent === "complex")) {
    return {
      model: max,
      reasoning: "medium",
      intent,
      notice: "Using Max power (GPT-6.3 Astra, ~4¢ this reply) for this one — it needs the deeper think.",
    };
  }
  return { model: opts.selectedModel, reasoning: hard ? "medium" : "none", intent };
}

/**
 * Context discipline: keep the most recent turns verbatim and fold
 * older user requests into one compact reminder line, so long chats
 * stay fast and cheap without forgetting what was asked.
 */
export function trimContext<T extends { role: string; content: string }>(
  messages: T[],
  keepLast = 30,
): Array<{ role: string; content: string }> {
  if (messages.length <= keepLast) return messages.map((m) => ({ role: m.role, content: m.content }));
  const older = messages.slice(0, -keepLast);
  const asks = older
    .filter((m) => m.role === "user")
    .map((m) => m.content.trim().slice(0, 120))
    .filter(Boolean)
    .slice(-8);
  const summary = asks.length
    ? [{ role: "system", content: `Earlier in this conversation the user asked about: ${asks.join(" · ")}. Keep those facts and decisions in mind; do not ask for them again.` }]
    : [];
  return [...summary, ...messages.slice(-keepLast).map((m) => ({ role: m.role, content: m.content }))];
}
