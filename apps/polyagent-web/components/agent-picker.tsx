"use client";

import { useEffect, useRef, useState } from "react";
import type { BrokerContact, DirectoryAgent } from "@/lib/broker-directory";

export interface PickerAgent extends DirectoryAgent {
  creditScoreBand?: string | null;
}

/**
 * Agent directory picker (Broker Phase 2, spec §6): search registered
 * agents by name or @handle, see Verified + Agent Credit Score before
 * paying, pick from recents or saved contacts (nickname + handle both
 * shown), then set the amount. Picking never sends anything — it
 * builds a Pay card the user still has to approve.
 *
 * Two entry shapes:
 * - Browse: opened from "Pay an agent"; pick -> amount -> Review.
 * - Disambiguation: opened with `candidates` + a preset amount after
 *   an ambiguous/unknown name; one tap on the right agent builds
 *   the card. The assistant never picks silently.
 */
export function AgentPicker({
  token,
  recents,
  contacts,
  candidates,
  presetAmountUsd,
  presetNote,
  message,
  onPick,
  onSaveContact,
  onRenameContact,
  onClose,
}: {
  token: string;
  recents: BrokerContact[];
  contacts: BrokerContact[];
  candidates?: PickerAgent[] | null;
  presetAmountUsd?: string | null;
  presetNote?: string | null;
  message?: string | null;
  onPick: (agent: PickerAgent, amountUsd: string, note: string | null) => void;
  onSaveContact: (agent: PickerAgent) => void;
  onRenameContact: (contact: BrokerContact, nickname: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<PickerAgent[]>(candidates ?? []);
  const [loading, setLoading] = useState(!candidates);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<PickerAgent | null>(null);
  const [amount, setAmount] = useState(presetAmountUsd ?? "");
  const [note, setNote] = useState(presetNote ?? "");
  const requestRef = useRef(0);

  useEffect(() => {
    if (candidates) return;
    const request = ++requestRef.current;
    setLoading(true);
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch(`/api/handles/search?q=${encodeURIComponent(query.trim())}`, {
            headers: { authorization: `Bearer ${token}` },
          });
          const body = (await res.json().catch(() => ({}))) as {
            agents?: PickerAgent[];
            error?: string;
          };
          if (requestRef.current !== request) return;
          if (!res.ok || !body.agents) {
            setError(body.error ?? "Couldn't load the agent list right now.");
            setRows([]);
          } else {
            setError("");
            setRows(body.agents);
          }
        } catch {
          if (requestRef.current === request) {
            setError("Couldn't load the agent list right now. Check your connection.");
            setRows([]);
          }
        } finally {
          if (requestRef.current === request) setLoading(false);
        }
      })();
    }, query ? 250 : 0);
    return () => clearTimeout(timer);
  }, [query, token, candidates]);

  function choose(agent: PickerAgent) {
    // Disambiguation with a preset amount: one tap builds the card.
    if (candidates && presetAmountUsd) {
      onPick(agent, presetAmountUsd, presetNote ?? null);
      return;
    }
    setSelected(agent);
  }

  function chooseContact(contact: BrokerContact) {
    if (contact.agentId == null) return;
    choose({
      id: contact.agentId,
      name: contact.name,
      handle: contact.handle,
      wallet: contact.wallet,
      active: true,
      creditScore: null,
      verified: null,
    });
    if (contact.lastAmountUsd && !presetAmountUsd) setAmount(contact.lastAmountUsd);
  }

  const amountValue = Number(amount);
  const amountOk = Number.isFinite(amountValue) && amountValue > 0 && amountValue <= 25_000;
  const savedIds = new Set(contacts.map((contact) => contact.agentId));

  return (
    <section className="agent-picker" aria-label="Pay an agent">
      <header className="agent-picker-head">
        <h3>{candidates ? "Who gets paid?" : "Pay an agent"}</h3>
        <button type="button" className="btn" onClick={onClose} aria-label="Close agent picker">
          Close
        </button>
      </header>
      {message && <p className="agent-picker-message">{message}</p>}

      {selected ? (
        <div className="agent-picker-amount">
          <p className="broker-card-counterparty">
            {selected.name} <span className="broker-handle">@{selected.handle}</span>
            {selected.verified === true && <span className="broker-badge">✓ Verified</span>}
            {selected.creditScore != null && (
              <span className="broker-badge">
                Score {selected.creditScore}
                {selected.creditScoreBand ? ` · ${selected.creditScoreBand}` : ""}
              </span>
            )}
          </p>
          <label>
            Amount in dollars
            <input
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value.replace(/[^0-9.]/g, ""))}
              placeholder="25"
              aria-label="Amount in dollars"
            />
          </label>
          <label>
            Note (optional)
            <input
              value={note}
              onChange={(event) => setNote(event.target.value.slice(0, 140))}
              placeholder="What is this for?"
              aria-label="Payment note"
            />
          </label>
          <div className="broker-card-actions">
            <button
              type="button"
              className="broker-approve"
              disabled={!amountOk}
              onClick={() => onPick(selected, amountValue.toFixed(2), note.trim() || null)}
            >
              Review payment
            </button>
            <button type="button" className="broker-cancel" onClick={() => setSelected(null)}>
              Pick someone else
            </button>
          </div>
          <p className="broker-card-note">
            Next step is a payment card to check. Nothing moves until you approve and sign.
          </p>
        </div>
      ) : (
        <>
          {!candidates && recents.length > 0 && (
            <div className="agent-picker-group">
              <h4>Recent</h4>
              <div className="agent-picker-chips">
                {recents.map((contact) => (
                  <button
                    key={`${contact.agentId ?? contact.name}`}
                    type="button"
                    className="btn"
                    onClick={() => chooseContact(contact)}
                  >
                    Pay again: {contact.nickname}
                    {contact.lastAmountUsd ? ` $${contact.lastAmountUsd}` : ""}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!candidates && contacts.length > 0 && (
            <div className="agent-picker-group">
              <h4>Saved contacts</h4>
              <ul className="agent-picker-list">
                {contacts.map((contact) => (
                  <li key={`${contact.agentId ?? contact.name}`} className="agent-picker-row">
                    <button
                      type="button"
                      className="agent-picker-main"
                      onClick={() => chooseContact(contact)}
                    >
                      <span className="broker-card-avatar" aria-hidden="true">
                        {contact.nickname.charAt(0).toUpperCase()}
                      </span>
                      <span className="agent-picker-names">
                        <strong>{contact.nickname}</strong>
                        <small>
                          {contact.name} · @{contact.handle}
                        </small>
                      </span>
                    </button>
                    <input
                      className="agent-picker-nickname"
                      defaultValue={contact.nickname}
                      aria-label={`Nickname for ${contact.name}`}
                      onBlur={(event) => {
                        const nickname = event.target.value.trim();
                        if (nickname && nickname !== contact.nickname) {
                          onRenameContact(contact, nickname);
                        }
                      }}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!candidates && (
            <label className="agent-picker-search">
              Search agents by name
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Pilot Agent or @pilot-agent"
                aria-label="Search agents by name"
              />
            </label>
          )}

          {loading && <p className="note">Loading agents…</p>}
          {error && <p className="notice">{error}</p>}
          {!loading && !error && rows.length === 0 && (
            <p className="note">
              No agent matches that name. Check the spelling — lookalike names are a common scam.
            </p>
          )}
          <ul className="agent-picker-list">
            {rows.map((agent) => (
              <li key={agent.id} className="agent-picker-row">
                <button type="button" className="agent-picker-main" onClick={() => choose(agent)}>
                  <span className="broker-card-avatar" aria-hidden="true">
                    {agent.name.charAt(0).toUpperCase()}
                  </span>
                  <span className="agent-picker-names">
                    <strong>{agent.name}</strong>
                    <small>@{agent.handle}</small>
                  </span>
                  <span className="agent-picker-badges">
                    {agent.verified === true && <span className="broker-badge">✓ Verified</span>}
                    {agent.verified === false && (
                      <span className="broker-badge broker-badge-muted">Not Verified</span>
                    )}
                    {agent.creditScore != null ? (
                      <span className="broker-badge">
                        Score {agent.creditScore}
                        {agent.creditScoreBand ? ` · ${agent.creditScoreBand}` : ""}
                      </span>
                    ) : (
                      <span className="broker-badge broker-badge-muted">Score unknown</span>
                    )}
                  </span>
                </button>
                {!savedIds.has(agent.id) && (
                  <button
                    type="button"
                    className="btn agent-picker-save"
                    onClick={() => onSaveContact(agent)}
                    aria-label={`Save ${agent.name} as a contact`}
                  >
                    Save
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="broker-card-foot">
            Scores are the Agent Credit Score from Polypad, updated daily. You sign in your
            wallet. Polyagent never holds your money.
          </p>
        </>
      )}
    </section>
  );
}
