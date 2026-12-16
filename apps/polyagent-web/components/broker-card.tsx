"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import type { BrokerCard } from "@/lib/broker-cards";

// Wallet signing code loads only when the user taps Sign on a card.
const CardSigner = dynamic(() => import("@/components/wallet/card-signer"), { ssr: false });

const LABELS: Record<BrokerCard["type"], string> = {
  quote: "Swap",
  pay: "Pay",
  escrow: "Hire an agent",
  fund: "Join a Tokenized Fund",
  receipt: "Receipt",
  agent_setup: "Agent setup",
  action: "Transaction",
  usdc_pay: "Pay USDC",
  link: "Continue",
  info: "Info",
};

/** Header/approve label: generic action cards carry their own plain label. */
function cardLabel(card: BrokerCard): string {
  if (card.type === "action" && card.action?.label) return card.action.label;
  if ((card.type === "link" || card.type === "info") && card.fields.card_label) return card.fields.card_label;
  return LABELS[card.type];
}

export type BrokerCardAction = "approve" | "cancel" | "requote";

function statusWord(card: BrokerCard, expired: boolean): string {
  if (expired && card.state === "pending_approval") return "Expired";
  switch (card.state) {
    case "pending_approval":
      return "Check & approve";
    case "approved":
      return card.type === "escrow" && card.execution.job_status === "locked"
        ? "In escrow"
        : card.type === "escrow" && card.execution.job_id
          ? "Screening"
          : "Approved";
    case "executing":
      return card.type === "usdc_pay" ? "Sending" : "Signing";
    case "done":
      return "Confirmed";
    case "cancelled":
      return "Cancelled";
    case "expired":
      return "Expired";
    case "failed":
      return "Failed";
    case "info":
      return card.type === "link" ? "Continue there" : "Live read";
  }
}

/**
 * Broker transaction card — Venmo/PayPal-simple, mobile-first.
 * Approve/Cancel call back into chat, which posts to
 * /api/cards/approve for server re-checks. Nothing auto-executes.
 */
export function BrokerCardView({
  card,
  token,
  limitsLeft,
  onAction,
  onUpdate,
}: {
  card: BrokerCard;
  /**
   * Linked agent wallet's daily limit left, from the live on-chain
   * read in chat — shown as information only. The wallet that signs
   * this card may be a different one, so this never gates Approve.
   */
  limitsLeft?: { leftUsd: number; capUsd: number } | null;
  /** Polyagent session token, for the signing flow. */
  token?: string | null;
  onAction: (
    card: BrokerCard,
    action: BrokerCardAction,
    opts?: { cautionConfirmed?: boolean; quantity?: number },
  ) => Promise<void>;
  /** Signing flow reports the server's updated card back into chat. */
  onUpdate?: (card: BrokerCard) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [cautionArmed, setCautionArmed] = useState(false);
  const [signing, setSigning] = useState(false);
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
  const initial = (card.counterparty?.display_name ?? cardLabel(card)).charAt(0).toUpperCase();

  async function act(action: BrokerCardAction, quantity?: number) {
    // Caution needs one extra, explicit tap (§4.1/§5) before the
    // approval is sent; the server re-checks the confirmation.
    if (action === "approve" && caution && !cautionArmed) {
      setCautionArmed(true);
      return;
    }
    setBusy(true);
    try {
      await onAction(card, action, { cautionConfirmed: cautionArmed, quantity });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className={`broker-card broker-card-${card.type}${expired ? " broker-card-expired" : ""}`}
      data-state={expired && card.state === "pending_approval" ? "expired" : card.state}
      aria-label={`${cardLabel(card)} card`}
      aria-busy={busy}
    >
      <header className="broker-card-head">
        <span className="broker-card-avatar" aria-hidden="true">{initial}</span>
        <span className="broker-card-type">{cardLabel(card)}</span>
        <span className="broker-card-status" role="status">{statusWord(card, expired)}</span>
      </header>

      <p className="broker-card-hero">{card.hero}</p>
      {card.type === "link" && card.fields.link_blurb && (
        <p className="broker-card-note">{card.fields.link_blurb}</p>
      )}

      {card.counterparty && (
        <p className="broker-card-counterparty">
          {card.counterparty.display_name}
          {card.counterparty.handle && (
            <span className="broker-handle">@{card.counterparty.handle}</span>
          )}
          {card.counterparty.verified === true && <span className="broker-badge">✓ Verified</span>}
          {card.counterparty.verified === false && <span className="broker-badge broker-badge-muted">Not Verified</span>}
          {card.counterparty.verified == null && (card.type === "pay" || card.type === "escrow") && (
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
            (card.type === "pay" || card.type === "escrow") && <span className="broker-badge broker-badge-muted">Score unknown</span>
          )}
        </p>
      )}

      {card.warnings && card.warnings.length > 0 && (
        <ul className="broker-card-warnings" role="alert">
          {card.warnings.map((warning) => (
            <li key={warning}>⚠️ {warning}</li>
          ))}
        </ul>
      )}

      {card.type === "escrow" && card.fields.task && (
        <p className="broker-card-task">“{card.fields.task}”</p>
      )}
      {card.type === "fund" && pending && (
        <div className="broker-stepper" aria-label="Number of shares">
          <button
            type="button"
            aria-label="One fewer share"
            disabled={busy || Number(card.fields.shares) <= 1}
            onClick={() => void act("requote", Number(card.fields.shares) - 1)}
          >
            −
          </button>
          <span>
            {card.fields.shares} share{card.fields.shares === "1" ? "" : "s"}
          </span>
          <button
            type="button"
            aria-label="One more share"
            disabled={busy || Number(card.fields.shares) >= 200}
            onClick={() => void act("requote", Number(card.fields.shares) + 1)}
          >
            +
          </button>
        </div>
      )}

      <dl className="broker-card-rows">
        {card.type === "action" &&
          card.action?.rows.map((row) => (
            <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>
          ))}
        {(card.type === "link" || card.type === "info") &&
          card.detail_rows?.map((row, index) => (
            <div key={`${row.label}-${index}`}><dt>{row.label}</dt><dd>{row.value}</dd></div>
          ))}
        {card.type === "escrow" && card.fields.amount_usd && (
          <>
            <div><dt>You put in escrow</dt><dd>${card.fields.amount_usd}</dd></div>
            <div><dt>Agent receives</dt><dd>${card.fields.agent_receives_usd}</dd></div>
            <div><dt>Escrow fee (2.5%, from agent payout)</dt><dd>${card.fields.escrow_fee_usd}</dd></div>
            {card.fields.deadline && (
              <div><dt>Deadline</dt><dd>{card.fields.deadline}</dd></div>
            )}
          </>
        )}
        {card.type === "fund" && (
          <>
            {card.fields.share_price && (
              <div><dt>Price per share</dt><dd>{card.fields.share_price}</dd></div>
            )}
            {card.fields.value_per_share && (
              <div><dt>Each share is worth now</dt><dd>{card.fields.value_per_share}</dd></div>
            )}
            {card.fields.shares_sold && (
              <div><dt>Shares sold</dt><dd>{card.fields.shares_sold}</dd></div>
            )}
            {card.fields.raised && (
              <div><dt>Raised so far</dt><dd>{card.fields.raised}</dd></div>
            )}
            {card.fields.raise_ends_at && (
              <div><dt>Raise ends</dt><dd>{new Date(card.fields.raise_ends_at).toLocaleDateString()}</dd></div>
            )}
            {card.fields.what_it_holds && (
              <div><dt>What it holds</dt><dd>{card.fields.what_it_holds}</dd></div>
            )}
            {card.fields.total_eth && (
              <div className="broker-row-total"><dt>You pay</dt><dd>{card.fields.total_eth}</dd></div>
            )}
          </>
        )}
        {(card.type === "usdc_pay" || card.fields.network) && card.fields.amount_usdc && (
          <>
            <div><dt>Amount</dt><dd>{card.fields.amount_usdc} USDC</dd></div>
            <div><dt>Network</dt><dd>{card.fields.network_label ?? `${card.fields.network} · testnet demo`}</dd></div>
            {card.fields.recipient_address && (
              <div><dt>To</dt><dd>{card.fields.recipient_address.slice(0, 8)}…{card.fields.recipient_address.slice(-6)}</dd></div>
            )}
            {card.fields.sender_address && (
              <div><dt>From</dt><dd>Polyagent agent wallet {card.fields.sender_address.slice(0, 8)}…{card.fields.sender_address.slice(-6)}</dd></div>
            )}
            {card.fields.per_payment_cap_usdc && (
              <div><dt>Your caps</dt><dd>{card.fields.per_payment_cap_usdc} USDC each · {card.fields.daily_cap_usdc} USDC/day ({card.fields.spent_today_usdc} sent today)</dd></div>
            )}
          </>
        )}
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
        {card.type !== "link" && card.type !== "info" && (
          <>
        <div>
          <dt>Network fee</dt>
          <dd>{card.fees.network_estimate_usd != null ? `~$${card.fees.network_estimate_usd}` : card.fields.mode === "mainnet" ? "Paid in USDC on Arc mainnet (gas is USDC)" : card.type === "usdc_pay" || card.fields.network ? "Paid in test USDC on Arc" : "Shown when you sign"}</dd>
        </div>
        <div className="broker-row-fee">
          <dt>Polyagent fee</dt>
          <dd>
            ${card.fees.broker_fee_usd}
            {Number(card.fees.broker_fee_usd) > 0 && card.fees.broker_fee_bps > 0
              ? ` (${(card.fees.broker_fee_bps / 100).toFixed(2)}%)`
              : ""}
          </dd>
        </div>
          </>
        )}
        {(card.type === "pay" || card.type === "escrow" || card.type === "usdc_pay") && card.fields.total_usd && (
          <div className="broker-row-total"><dt>You pay in total</dt><dd>${card.fields.total_usd}</dd></div>
        )}
        {pending && secondsLeft != null && (
          <div className="broker-expiry"><dt>Quote expires in</dt><dd>{secondsLeft}s</dd></div>
        )}
      </dl>

      {card.fees.broker_fee_note && (
        <p className="broker-card-note">{card.fees.broker_fee_note}</p>
      )}
      {limitsLeft && (card.type === "pay" || card.type === "escrow") && pending && (
        <p className="broker-card-note">
          Linked agent wallet: ${limitsLeft.leftUsd.toFixed(2)} left of its $
          {limitsLeft.capUsd.toFixed(2)} daily limit.
        </p>
      )}

      <p className={`broker-card-trust broker-trust-${card.trust.safety_verdict}`} role="status">
        {card.trust.safety_verdict === "pass" && "✅ "}
        {card.trust.safety_verdict === "caution" && "⚠️ "}
        {card.trust.safety_verdict === "block" && "⛔ "}
        {card.trust.safety_reason}
      </p>

      {card.execution.note && <p className="broker-card-note">{card.execution.note}</p>}
      {card.type === "escrow" && card.fields.release_rule && card.state !== "done" && (
        <p className="broker-card-note">{card.fields.release_rule}</p>
      )}
      {card.execution.tx_hash && (
        <p className="broker-card-note">
          Proof:{" "}
          <a
            href={card.fields.explorer_url ?? `https://robinhoodchain.blockscout.com/tx/${card.execution.tx_hash}`}
            target="_blank"
            rel="noreferrer"
          >
            {card.execution.tx_hash.slice(0, 10)}…{card.execution.tx_hash.slice(-6)}
          </a>
        </p>
      )}
      {card.type === "fund" && card.fields.page_url && (
        <p className="broker-card-note">
          <a href={card.fields.page_url} target="_blank" rel="noreferrer">
            See the fund page — plan, proposals, and risks
          </a>
        </p>
      )}
      {card.type === "action" && card.execution.signing_url && (
        <p className="broker-card-note">
          <a href={card.execution.signing_url} target="_blank" rel="noreferrer">
            Open this on Polypad
          </a>
        </p>
      )}
      {card.type === "escrow" && card.execution.job_id && (
        <p className="broker-card-note">
          <a
            href={`https://polypad.family/agents/earn/${card.execution.job_id}`}
            target="_blank"
            rel="noreferrer"
          >
            Open the job page on Polypad
          </a>
          {card.fields.dispute_path ? ` — ${card.fields.dispute_path}` : ""}
        </p>
      )}
      {expired && card.state === "pending_approval" && (
        <p className="broker-card-note">This quote expired. Ask again for a fresh one — nothing was sent.</p>
      )}

      {card.type === "link" && card.fields.link_url && (
        <div className="broker-card-actions">
          <a
            className="broker-approve broker-link-button"
            href={card.fields.link_url}
            target="_blank"
            rel="noreferrer"
          >
            {card.fields.link_label ?? "Open"}
          </a>
        </div>
      )}

      {pending && (
        <div className="broker-card-actions">
          <button
            type="button"
            className="broker-approve"
            disabled={busy || blocked || uncheckedQuote}
            aria-busy={busy}
            aria-label={`Approve: ${card.hero}`}
            onClick={() => void act("approve")}
          >
            {busy
              ? "Working…"
              : blocked
                ? "Blocked for safety"
              : uncheckedQuote
                ? "Safety check didn't run"
                : caution && !cautionArmed
                  ? "I understand — continue"
                  : card.type === "escrow"
                    ? "Approve & send for screening"
                    : card.type === "fund"
                      ? "Approve share purchase"
                      : card.type === "usdc_pay"
                        ? "Approve USDC payment"
                      : `Approve ${cardLabel(card).toLowerCase()}`}
          </button>
          {caution && cautionArmed && (
            <p className="broker-card-note">
              {card.fields.mode === "mainnet" ? "One more tap on Approve sends real USDC on Arc mainnet. It can't be undone." : card.type === "usdc_pay" ? "One more tap on Approve sends the test USDC." : "One more tap on Approve sends this for signing. Nothing moves until you sign."}
            </p>
          )}
          <button type="button" className="broker-cancel" disabled={busy} onClick={() => void act("cancel")}>
            Cancel
          </button>
        </div>
      )}


      {(card.state === "approved" || card.state === "executing") && card.type !== "usdc_pay" && token && onUpdate && (
        signing ? (
          <CardSigner card={card} token={token} onUpdate={onUpdate} />
        ) : (
          <div className="broker-card-actions">
            <button
              type="button"
              className="broker-approve"
              aria-label={`Sign in your wallet: ${card.hero}`}
              onClick={() => setSigning(true)}
            >
              {card.type === "escrow" && card.execution.job_id && !card.execution.signing_steps?.length
                ? "Check status / sign the lock"
                : "Sign in your wallet"}
            </button>
          </div>
        )
      )}

      {(card.counterparty?.wallet || card.counterparty?.agent_id != null || card.fields.safety_token || card.action?.tool) && (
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
            {card.action?.tool && (
              <div><dt>Polypad action</dt><dd>{card.action.tool}</dd></div>
            )}
          </dl>
        </details>
      )}

      <footer className="broker-card-foot">
        {card.fields.mode === "mainnet"
          ? "Arc mainnet · real USDC — sent from Polyagent's agent wallet under hard caps ($1 per payment, $5 per day). Payments can't be undone."
          : card.type === "usdc_pay" || card.fields.network
            ? "Arc testnet demo — test USDC only, no real money. Say \"real USDC\" for Arc mainnet."
          : card.type === "info"
            ? "Read-only — nothing was sent or signed."
            : card.type === "link"
              ? "This finishes on the page above, signed by you. Polyagent never holds your money."
              : "You sign in your wallet. Polyagent never holds your money."}
      </footer>
    </section>
  );
}
