"use client";

import { useState } from "react";
import {
  BROKER_ACTIONS,
  brokerActionDef,
  type ActionField,
} from "@/lib/broker-action-catalog";
import type { BrokerCard } from "@/lib/broker-cards";
import { BROKER_LINK_ACTIONS } from "@/lib/broker-external-cards";

/**
 * In-chat transaction form + "All transactions" picker (all-features
 * PR 1). Plain language, mobile-first: big tap targets, 16px inputs
 * (no iOS zoom), one column. The form only builds a card — submit
 * posts to /api/cards/action, the server validates everything and
 * stores a pending-approval card, and the user still taps Approve
 * and signs in their wallet. Nothing auto-executes.
 */

type FormValues = Record<string, string | boolean>;

function initialValues(tool: string, prefill: Record<string, string>): FormValues {
  const def = brokerActionDef(tool);
  const values: FormValues = {};
  for (const field of def?.fields ?? []) {
    if (field.kind === "checkbox") {
      values[field.name] = prefill[field.name] === "true" || field.defaultValue === "true";
    } else {
      values[field.name] = prefill[field.name] ?? field.defaultValue ?? "";
    }
  }
  return values;
}

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: ActionField;
  value: string | boolean;
  onChange: (value: string | boolean) => void;
}) {
  const id = `action-field-${field.name}`;
  if (field.kind === "checkbox") {
    return (
      <label className="action-form-check" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>
          {field.label}
          {field.help && <small>{field.help}</small>}
        </span>
      </label>
    );
  }
  const inputMode =
    field.kind === "integer"
      ? "numeric"
      : field.kind === "decimal" || field.kind === "eth" || field.kind === "usd" || field.kind === "percent_bps" || field.kind === "eth_wei"
        ? "decimal"
        : field.kind === "url" || field.kind === "image_url"
          ? "url"
          : "text";
  return (
    <label className="action-form-field" htmlFor={id}>
      <span>
        {field.label}
        {field.required ? " *" : ""}
      </span>
      {field.kind === "select" ? (
        <select id={id} value={String(value)} onChange={(event) => onChange(event.target.value)}>
          {field.options?.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : field.kind === "textarea" ? (
        <textarea
          id={id}
          value={String(value)}
          placeholder={field.placeholder}
          rows={3}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          id={id}
          type="text"
          inputMode={inputMode}
          autoComplete="off"
          autoCapitalize={field.kind === "ticker" ? "characters" : "off"}
          spellCheck={false}
          value={String(value)}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {field.help && <small>{field.help}</small>}
    </label>
  );
}

export function BrokerActionForm({
  tool,
  prefill,
  token,
  onCard,
  onClose,
}: {
  tool: string;
  prefill: Record<string, string>;
  token: string;
  /** The server-built pending-approval card, ready to render in chat. */
  onCard: (card: BrokerCard) => void;
  onClose: () => void;
}) {
  const def = brokerActionDef(tool);
  const [values, setValues] = useState<FormValues>(() => initialValues(tool, prefill));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!def) return null;

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const args: Record<string, unknown> = {};
      for (const field of def!.fields) {
        const value = values[field.name];
        if (field.kind === "checkbox") {
          args[field.name] = value === true;
        } else if (typeof value === "string" && value.trim() !== "") {
          args[field.name] = value.trim();
        }
      }
      const res = await fetch("/api/cards/action", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ tool: def!.tool, args }),
      });
      const body = (await res.json().catch(() => ({}))) as { card?: BrokerCard; error?: string };
      if (body.card) {
        onCard(body.card);
        return;
      }
      setError(body.error ?? "That couldn't be built. Check the form and try again — nothing was sent.");
    } catch {
      setError("Couldn't reach the server. Check your connection and try again — nothing was sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="action-form" aria-label={`${def.label} form`}>
      <header className="action-form-head">
        <div>
          <h3>{def.label}</h3>
          <p>{def.blurb}</p>
        </div>
        <button type="button" className="btn" onClick={onClose} aria-label="Close form">
          Close
        </button>
      </header>
      <div className="action-form-fields">
        {def.fields.map((field) => (
          <FieldInput
            key={field.name}
            field={field}
            value={values[field.name] ?? ""}
            onChange={(value) => setValues((prev) => ({ ...prev, [field.name]: value }))}
          />
        ))}
      </div>
      {error && (
        <p className="action-form-error" role="alert">
          {error}
        </p>
      )}
      <button type="button" className="broker-approve" disabled={busy} onClick={() => void submit()}>
        {busy ? "Building your card…" : "Review transaction card"}
      </button>
      <p className="broker-card-note">
        This only builds a card to check. Nothing moves until you approve it and sign in your wallet.
      </p>
    </section>
  );
}

/** "All transactions" — every catalog action, grouped, one tap to its form. */
export function BrokerActionPicker({
  onPick,
  onPickLink,
  onClose,
}: {
  onPick: (tool: string) => void;
  onPickLink?: (id: string) => void;
  onClose: () => void;
}) {
  const groups = [...new Set(BROKER_ACTIONS.map((def) => def.group))];
  return (
    <section className="action-form" aria-label="All transactions">
      <header className="action-form-head">
        <div>
          <h3>All transactions</h3>
          <p>Pick one — a simple form opens, then a card to approve and sign in your wallet.</p>
        </div>
        <button type="button" className="btn" onClick={onClose} aria-label="Close transaction list">
          Close
        </button>
      </header>
      {groups.map((group) => (
        <div key={group} className="action-picker-group">
          <h4>{group}</h4>
          <div className="action-picker-list">
            {BROKER_ACTIONS.filter((def) => def.group === group).map((def) => (
              <button key={def.tool} type="button" className="action-picker-item" onClick={() => onPick(def.tool)}>
                <strong>{def.label}</strong>
                <small>{def.blurb}</small>
              </button>
            ))}
          </div>
        </div>
      ))}
      {onPickLink && (
        <div className="action-picker-group">
          <h4>More on Polypad</h4>
          <div className="action-picker-list">
            {BROKER_LINK_ACTIONS.map((action) => (
              <button key={action.id} type="button" className="action-picker-item" onClick={() => onPickLink(action.id)}>
                <strong>{action.label}</strong>
                <small>{action.blurb}</small>
              </button>
            ))}
          </div>
        </div>
      )}
      <p className="broker-card-note">
        Also in chat: “Pay Pilot Agent $25”, “Hire Pilot Agent $50 to …”, and “Buy 1 share of the Polyfund”.
      </p>
    </section>
  );
}
