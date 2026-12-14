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
  onAction: (
    card: BrokerCard,
    action: "approve" | "cancel",
    opts?: { cautionConfirmed?: boolean },
  ) => Promise<void>;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [cautionArmed, setCautionArmed] = useState(false);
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
  const caution = card.trust.safety_verdict === "caution";
  // Fail closed: a quote whose safety check could not run cannot be
  // approved at all (server enforces the same rule).
  const uncheckedQuote = card.type === "quote" && card.trust.safety_verdict === "unknown";
  const initial = (card.counterparty?.display_name ?? LABELS[card.type]).charAt(0).toUpperCase();

  async function act(action: "approve" | "cancel") {
    // Caution needs one extra, explicit tap (§4.1/§5) before the
    // approval is sent; the server re-checks the confirmation.
    if (action === "approve" && caution && !cautionArmed) {
      setCautionArmed(true);
      return;
    }
    setBusy(true);
    try {
      await onAction(card, action, { cautionConfirmed: cautionArmed });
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
          {card.counterparty.handle && (
            <span className="broker-handle">@{card.counterparty.handle}</span>
          )}
          {card.counterparty.verified === true && <span className="broker-badge">✓ Verified</span>}
          {card.counterparty.verified === false && <span className="broker-badge broker-badge-muted">Not Verified</span>}
          {card.counterparty.verified == null && card.type === "pay" && (
            <span className="broker-badge broker-badge-muted">Verified unknown</span>
          )}
          {card.counterparty.credit_score != null ? (
            <span
              className="broker-badge"
              title="Agent Credit Score, updated daily on Polypad. Based on completed jobs, payments, and history."
            >
              Score {card.counterparty.credit_score}
              {card.counterparty.credit_score_band ? ` · ${card.counterparty.credit_score_band}` : ""}
            </span>
          ) : (
            card.type === "pay" && <span className="broker-badge broker-badge-muted">Score unknown</span>
          )}
        </p>
      )}

      {card.warnings && card.warnings.length > 0 && (
        <ul className="broker-card-warnings">
          {card.warnings.map((warning) => (
            <li key={warning}>⚠️ {warning}</li>
          ))}
        </ul>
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
        {card.fields.protections && (
          <div><dt>Protections</dt><dd>{card.fields.protections}</dd></div>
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
            disabled={busy || blocked || uncheckedQuote}
            aria-label={`Approve: ${card.hero}`}
            onClick={() => void act("approve")}
          >
            {blocked
              ? "Blocked for safety"
              : uncheckedQuote
                ? "Safety check didn't run"
                : caution && !cautionArmed
                  ? "I understand — continue"
                  : `Approve ${LABELS[card.type].toLowerCase()}`}
          </button>
          {caution && cautionArmed && (
            <p className="broker-card-note">
              One more tap on Approve sends this for signing. Nothing moves until you sign.
            </p>
          )}
          <button type="button" className="broker-cancel" disabled={busy} onClick={() => void act("cancel")}>
            Cancel
          </button>
        </div>
      )}

      {(card.counterparty?.wallet || card.counterparty?.agent_id != null || card.fields.safety_token) && (
        <details className="broker-card-details">
          <summary>Details</summary>
          <dl className="broker-card-rows">
            {card.counterparty?.agent_id != null && (
              <div><dt>Agent</dt><dd>#{card.counterparty.agent_id} on Polypad</dd></div>
            )}
            {card.counterparty?.wallet && (
              <div>
                <dt>Wallet</dt>
                <dd>
                  {card.counterparty.wallet.slice(0, 8)}…{card.counterparty.wallet.slice(-6)}
                </dd>
              </div>
            )}
            {card.fields.safety_token && (
              <div><dt>Safety checked</dt><dd>{card.fields.safety_token}</dd></div>
            )}
          </dl>
        </details>
      )}

      <footer className="broker-card-foot">You sign in your wallet. Polyagent never holds your money.</footer>
    </section>
  );
}
