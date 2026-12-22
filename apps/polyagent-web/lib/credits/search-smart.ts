/**
 * Search-smart default (Dec 13, 2026 — reported: "chat still takes 30
 * seconds plus"). Web search was attached to every chat turn and the
 * model reached for it often; an OpenAI server-side search round
 * takes 10-30 s before the first visible word, and no prompt rule
 * reliably stops it. So in ordinary chat the search tool is attached
 * only when the message itself signals it needs current facts.
 * Research mode always searches; the Web search toggle Off always
 * wins. Everything else answers directly at model speed.
 */
const CURRENT_INFO =
  /\b(today|tonight|yesterday|tomorrow|latest|breaking|news|headline|weather|forecast|score|scores|won|winner|standings|schedule|price of|how much is|stock price|market cap|exchange rate|who is the (current|new)|current(ly)?|right now|this (week|month|year)|202[6-9]|release date|when (is|does|did)|what happened|update on|trending)\b/i;

export function needsWebSearch(text: string): boolean {
  return CURRENT_INFO.test(text);
}
