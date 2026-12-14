"use client";

import { useEffect, useState } from "react";
import type { BrokerCard } from "@/lib/broker-cards";

const LABELS: Record<BrokerCard["type"], string> = {
  quote: "Swap",
  pay: "Pay",
  receipt: "Receipt",
};

function statusWord(card: BrokerCard, expired: boolean): string {
  if (expired && card.state === "pending_approval") return "Expired";
  switch (card.state) {
    case "pending_approval":
      return "Check & approve";
    case "approved":
      return "Approved";
    case "done":
      return "Confirmed";
    case "cancelled":
      return "Cancelled";
    case "expired":
      return "Expired";
    case "failed":
      return "Failed";
  }
}

/**
 * Broker transaction card — Venmo/PayPal-simple, mobile-first.
 * Approve/Cancel call back into chat, which posts to
 * /api/cards/approve for server re-checks. Nothing auto-executes.
 */
export function BrokerCardView({
  card,
  onAction,
}: {
  card: BrokerCard;
  onAction: (card: BrokerCard, action: "approve" | "cancel") => Promise<void>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (card.state !== "pending_approval" || !card.expires_at) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [card.state, card.expires_at]);

  const expiresMs = card.expires_at ? Date.parse(card.expires_at) : null;
  const expired = expiresMs != null && now > expiresMs;
  const secondsLeft = expiresMs != null ? Math.max(0, Math.ceil((expiresMs - now) / 1000)) : null;
  const pending = card.state === "pending_approval" && !expired;
  const blocked = card.trust.safety_verdict === "block";
  const initial = (card.counterparty?.display_name ?? LABELS[card.type]).charAt(0).toUpperCase();

  async function act(action: "approve" | "cancel") {
    setBusy(true);
    try {
      await onAction(card, action);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`broker-card${expired ? " broker-card-expired" : ""}`} aria-label={`${LABELS[card.type]} card`}>
      <header className="broker-card-head">
        <span className="broker-card-avatar" aria-hidden="true">{initial}</span>
        <span className="broker-card-type">{LABELS[card.type]}</span>
        <span className="broker-card-status">{statusWord(card, expired)}</span>
      </header>

      <p className="broker-card-hero">{card.hero}</p>

      {card.counterparty && (
        <p className="broker-card-counterparty">
          {card.counterparty.display_name}
          {card.counterparty.verified === true && <span className="broker-badge">✓ Verified</span>}
          {card.counterparty.verified === false && <span className="broker-badge broker-badge-muted">Not Verified</span>}
          {card.counterparty.credit_score != null && (
            <span className="broker-badge">Score {card.counterparty.credit_score}</span>
          )}
        </p>
      )}

      <dl className="broker-card-rows">
        {card.fields.route_provider && (
          <div><dt>Best route</dt><dd>{card.fields.route_provider}</dd></div>
        )}
        {card.fields.min_received && (
          <div><dt>You receive at least</dt><dd>{card.fields.min_received}</dd></div>
        )}
        {card.fields.note && (
          <div><dt>Note</dt><dd>“{card.fields.note}”</dd></div>
        )}
        <div>
          <dt>Network fee</dt>
          <dd>{card.fees.network_estimate_usd != null ? `~$${card.fees.network_estimate_usd}` : "Shown when you sign"}</dd>
        </div>
        <div><dt>Polyagent fee</dt><dd>${card.fees.broker_fee_usd}</dd></div>
        {pending && secondsLeft != null && (
          <div><dt>Quote expires in</dt><dd>{secondsLeft}s</dd></div>
        )}
      </dl>

      <p className={`broker-card-trust broker-trust-${card.trust.safety_verdict}`}>
        {card.trust.safety_verdict === "pass" && "✅ "}
        {card.trust.safety_verdict === "caution" && "⚠️ "}
        {card.trust.safety_verdict === "block" && "⛔ "}
        {card.trust.safety_reason}
      </p>

      {card.execution.note && <p className="broker-card-note">{card.execution.note}</p>}
      {card.execution.tx_hash && (
        <p className="broker-card-note">
          Proof: {card.execution.tx_hash.slice(0, 10)}…{card.execution.tx_hash.slice(-6)}
        </p>
      )}
      {expired && card.state === "pending_approval" && (
        <p className="broker-card-note">This quote expired. Ask again for a fresh one — nothing was sent.</p>
      )}

      {pending && (
        <div className="broker-card-actions">
          <button
            type="button"
            className="broker-approve"
            disabled={busy || blocked}
            aria-label={`Approve: ${card.hero}`}
            onClick={() => void act("approve")}
          >
            {blocked ? "Blocked for safety" : `Approve ${LABELS[card.type].toLowerCase()}`}
          </button>
          <button type="button" className="broker-cancel" disabled={busy} onClick={() => void act("cancel")}>
            Cancel
          </button>
        </div>
      )}

      <footer className="broker-card-foot">You sign in your wallet. Polyagent never holds your money.</footer>
    </section>
  );
}
