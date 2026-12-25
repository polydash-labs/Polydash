import type { BrokerCard } from "./broker-cards.ts";
/** Hosted→desktop/mobile handoff: same server-stored card, any signed-in surface. */
export function isHandoffCard(card: BrokerCard, now = Date.now()): boolean {
  if (!["pending_approval","approved","executing"].includes(card.state)) return false;
  return !card.expires_at || Date.parse(card.expires_at) > now;
}
export function handoffSummary(card: BrokerCard) {
  return {
    card_id: card.card_id, type: card.type, state: card.state, hero: card.hero,
    fields: card.fields, fees: card.fees, warnings: card.warnings ?? [],
    counterparty: card.counterparty, created_at: card.created_at, expires_at: card.expires_at,
    tx_hash: card.execution.tx_hash, note: card.execution.note,
    // Never expose unsigned tx payloads in list view; signing re-prepares server-side.
    next_step: card.state === "pending_approval" ? "approve_or_deny" : "sign_in_wallet",
    mobile_url: `/approvals?card=${encodeURIComponent(card.card_id)}`,
    chat_url: `/chat?card=${encodeURIComponent(card.card_id)}`,
  };
}
export function pendingHandoffs(cards: BrokerCard[], now = Date.now()) {
  return cards.filter((c) => isHandoffCard(c, now)).map(handoffSummary);
}
