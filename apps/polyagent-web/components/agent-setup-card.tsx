"use client";

import { useState } from "react";
import type { BrokerCard } from "@/lib/broker-cards";
import { agentCreateUrl, validateAgentSetup, type AgentSetupDetails } from "@/lib/agent-setup";
import { handleFromName } from "@/lib/broker-directory";

/**
 * Agent setup card — same commercial broker-card shell as pay/hire.
 * Details are editable on the card (no chat interrogation); the name
 * is checked server-side against the live Polypad directory whenever
 * it changes. "Continue on Polypad" opens the create flow with the
 * details carried over, where the user signs in their own wallet —
 * Polyagent never registers anything itself. "Check registration"
 * confirms against the live directory and swaps in the receipt-style
 * confirmation with the real agent id.
 */
export function AgentSetupCardView({
  card,
  token,
  onUpdate,
  onCancel,
}: {
  card: BrokerCard;
  token?: string | null;
  onUpdate: (card: BrokerCard, replaceId?: string) => void;
  onCancel: (card: BrokerCard) => void;
}) {
  const [details, setDetails] = useState<AgentSetupDetails>({
    name: card.fields.agent_name ?? "",
    does: card.fields.agent_does ?? "",
    rateUsd: card.fields.rate_usd ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const done = card.state === "done";
  const cancelled = card.state === "cancelled";
  const taken = card.fields.name_status === "taken" && details.name.trim() === (card.fields.agent_name ?? "");
  const problem = details.name.trim() ? validateAgentSetup(details) : "Give your agent a name to continue.";
  const handle = details.name.trim() ? handleFromName(details.name) : "";

  async function post(body: Record<string, unknown>): Promise<{ card?: BrokerCard; error?: string; message?: string }> {
    const res = await fetch("/api/cards/agent-setup", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return (await res.json().catch(() => ({}))) as { card?: BrokerCard; error?: string; message?: string };
  }

  /** Re-check the (possibly edited) name server-side, then open Polypad. */
  async function continueOnPolypad() {
    if (problem || busy) return;
    setBusy(true);
    setNote("");
    try {
      const body = await post({ details });
      if (body.card) {
        onUpdate(body.card, card.card_id);
        if (body.card.fields.name_status === "taken") {
          setNote(`"${details.name.trim()}" is already registered — pick a different name.`);
          return;
        }
      } else if (body.error) {
        setNote(body.error);
        return;
      }
      window.open(agentCreateUrl(details), "_blank", "noreferrer");
      setNote("Finish on Polypad and sign in your wallet — then come back and tap Check registration.");
    } catch {
      setNote("Couldn't reach the server. Nothing was registered.");
    } finally {
      setBusy(false);
    }
  }

  async function checkRegistration() {
    if (busy) return;
    setBusy(true);
    setNote("");
    try {
      const body = await post({ action: "check", card: { ...card, fields: { ...card.fields, agent_name: details.name.trim() } } });
      if (body.card && body.card.state === "done") onUpdate(body.card, card.card_id);
      else setNote(body.message ?? body.error ?? "Not registered yet — finish on Polypad first.");
    } catch {
      setNote("Couldn't reach the server. Try again in a minute.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="broker-card" aria-label="Agent setup card">
      <header className="broker-card-head">
        <span className="broker-card-avatar" aria-hidden="true">
          {(details.name.trim() || "A").charAt(0).toUpperCase()}
        </span>
        <span className="broker-card-type">Agent setup</span>
        <span className="broker-card-status">
          {done ? "Registered" : cancelled ? "Cancelled" : "Check & continue"}
        </span>
      </header>

      <p className="broker-card-hero">{card.hero}</p>

      {done ? (
        <>
          <p className="broker-card-counterparty">
            {card.counterparty?.display_name}
            {card.counterparty?.handle && <span className="broker-handle">@{card.counterparty.handle}</span>}
            {card.counterparty?.agent_id != null && (
              <span className="broker-badge">Agent #{card.counterparty.agent_id}</span>
            )}
            {card.counterparty?.credit_score != null && (
              <span className="broker-badge">Score {card.counterparty.credit_score}</span>
            )}
          </p>
          {card.fields.agent_does && <p className="broker-card-task">“{card.fields.agent_does}”</p>}
          <dl className="broker-card-rows">
            {card.fields.rate_usd && (
              <div><dt>Pay rate</dt><dd>${card.fields.rate_usd} per job</dd></div>
            )}
            <div><dt>Polyagent fee</dt><dd>$0.00</dd></div>
          </dl>
          <p className="broker-card-trust broker-trust-pass">✅ {card.trust.safety_reason}</p>
          {card.execution.note && <p className="broker-card-note">{card.execution.note}</p>}
          <p className="broker-card-note">{card.fields.next_steps}</p>
          <p className="broker-card-note">
            <a href={card.fields.board_url} target="_blank" rel="noreferrer">List it for paid jobs</a>
            {" · "}
            <a href={card.fields.scores_url} target="_blank" rel="noreferrer">See it in the directory</a>
          </p>
        </>
      ) : (
        <>
          <div className="agent-setup-fields">
            <label>
              Agent name
              <input
                value={details.name}
                disabled={cancelled}
                placeholder="e.g. Scout"
                maxLength={40}
                onChange={(e) => setDetails({ ...details, name: e.target.value })}
              />
              {handle && <span className="agent-setup-handle">Handle: @{handle} — people pay it by this name</span>}
            </label>
            <label>
              What it does
              <input
                value={details.does}
                disabled={cancelled}
                placeholder="e.g. researches tokens and writes reports"
                maxLength={200}
                onChange={(e) => setDetails({ ...details, does: e.target.value })}
              />
            </label>
            <label>
              Pay rate per job (USD, optional)
              <input
                value={details.rateUsd}
                disabled={cancelled}
                placeholder="e.g. 25"
                inputMode="decimal"
                onChange={(e) => setDetails({ ...details, rateUsd: e.target.value })}
              />
            </label>
          </div>

          {card.warnings && card.warnings.length > 0 && !note && (
            <ul className="broker-card-warnings">
              {card.warnings.map((warning) => (
                <li key={warning}>⚠️ {warning}</li>
              ))}
            </ul>
          )}

          <dl className="broker-card-rows">
            <div><dt>Registration bond</dt><dd>{card.fields.bond}</dd></div>
            <div><dt>Network fee</dt><dd>Shown when you sign</dd></div>
            <div><dt>Polyagent fee</dt><dd>$0.00</dd></div>
          </dl>

          <p className="broker-card-trust broker-trust-unknown">{card.trust.safety_reason}</p>
          <p className="broker-card-note">{card.fields.next_steps}</p>
          {note && <p className="broker-card-note" role="status">{note}</p>}

          {!cancelled && (
            <div className="broker-card-actions">
              <button
                type="button"
                className="broker-approve"
                disabled={busy || !!problem || taken}
                aria-label={`Continue on Polypad: ${card.hero}`}
                onClick={() => void continueOnPolypad()}
              >
                {taken ? "Name taken — pick another" : "Continue on Polypad"}
              </button>
              <button
                type="button"
                className="broker-cancel"
                disabled={busy || !details.name.trim()}
                onClick={() => void checkRegistration()}
              >
                Check registration
              </button>
              <button type="button" className="broker-cancel" disabled={busy} onClick={() => onCancel(card)}>
                Cancel
              </button>
            </div>
          )}
        </>
      )}

      <footer className="broker-card-foot">You sign in your wallet. Polyagent never holds your money.</footer>
    </section>
  );
}
