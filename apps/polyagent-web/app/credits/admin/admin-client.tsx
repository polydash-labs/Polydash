"use client";

import { useState } from "react";
import { privyEnabled } from "@/lib/privy-config";
import { PrivySignInPanel } from "@/components/privy/privy-auth";

interface Payment {
  id: string;
  chainId: number;
  txHash: string;
  logIndex: number;
  userId: string | null;
  asset: string;
  amountRaw: string;
  amountCents: number | null;
  status: string;
  reason: string | null;
  blockNumber: number;
  createdAt: number;
}

interface AdminData {
  adminUserId: string;
  outstandingCents: number;
  spentCents: number;
  creditedByKind: Record<string, number>;
  usage: {
    calls: number;
    costCents: number;
    inputTokens: number;
    outputTokens: number;
    byModel: Array<{ model: string; calls: number; costCents: number }>;
    byKind: Array<{ kind: string; calls: number; costCents: number }>;
  };
  payments: Payment[];
  treasury: { polydashRaw: string; usdgRaw: string };
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export default function AdminClient() {
  const [token, setToken] = useState("");
  const [data, setData] = useState<AdminData | null>(null);
  const [notice, setNotice] = useState("");
  const [attach, setAttach] = useState<Record<string, { userId: string; amountCents: string }>>({});

  async function load(sessionToken: string) {
    setNotice("");
    const res = await fetch("/api/credits/admin", {
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    const body = (await res.json()) as AdminData & { error?: string };
    if (!res.ok) {
      setNotice(
        res.status === 404
          ? "That account isn't an admin account. Only emails in the admin list can use this page."
          : (body.error ?? "Could not load the admin view."),
      );
      setData(null);
      return;
    }
    setData(body);
  }

  /** Privy sign-in: the admin's own Privy session becomes the session
   *  token — no pasting a token from elsewhere. */
  async function handlePrivySession(sessionToken: string) {
    setToken(sessionToken);
    await load(sessionToken);
  }

  async function attachPayment(payment: Payment) {
    const row = attach[payment.id];
    if (!row?.userId || !row.amountCents) {
      setNotice("Enter the user id and the cent amount to attach.");
      return;
    }
    const res = await fetch("/api/credits/admin", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ paymentId: payment.id, userId: row.userId, amountCents: Number(row.amountCents) }),
    });
    const body = (await res.json()) as { error?: string; credited?: boolean };
    if (!res.ok) {
      setNotice(body.error ?? "Could not attach that payment.");
      return;
    }
    setNotice(body.credited ? "Payment attached and credited." : "That payment was already credited — nothing changed.");
    await load(token);
  }

  return (
    <div>
      {!data && privyEnabled && (
        <PrivySignInPanel onSession={(sessionToken) => void handlePrivySession(sessionToken)} />
      )}
      {!data && !privyEnabled && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void load(token);
          }}
        >
          <label>
            Admin session token
            <input
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              autoComplete="off"
              style={{ width: "100%" }}
            />
          </label>{" "}
          <button type="submit">Load admin view</button>
          <p className="note">
            Email sign-in isn&rsquo;t set up on this deployment yet, so the
            admin view still needs a session token pasted here.
          </p>
        </form>
      )}
      {notice && <p>{notice}</p>}
      {data && (
        <>
          <p>
            Your user id: <span className="mono">{data.adminUserId}</span> — to credit an
            unmatched payment to your own account, attach it to this id.
          </p>
          <div className="grid">
            <article className="card"><h3>Outstanding</h3><p>{dollars(data.outstandingCents)}</p></article>
            <article className="card"><h3>Spent</h3><p>{dollars(data.spentCents)}</p></article>
            <article className="card"><h3>Credited — top-up</h3><p>{dollars(data.creditedByKind.topup ?? 0)}</p></article>
            <article className="card"><h3>Credited — bonus</h3><p>{dollars(data.creditedByKind.bonus ?? 0)}</p></article>
            <article className="card"><h3>Credited — trial</h3><p>{dollars(data.creditedByKind.trial ?? 0)}</p></article>
            <article className="card"><h3>Treasury $Polydash</h3><p className="mono">{data.treasury.polydashRaw}</p></article>
            <article className="card"><h3>Treasury USDG (base units)</h3><p className="mono">{data.treasury.usdgRaw}</p></article>
            <article className="card"><h3>API calls</h3><p>{data.usage.calls.toLocaleString()}</p></article>
            <article className="card"><h3>API cost</h3><p>{dollars(data.usage.costCents)}</p></article>
            <article className="card"><h3>Input tokens</h3><p>{data.usage.inputTokens.toLocaleString()}</p></article>
            <article className="card"><h3>Output tokens</h3><p>{data.usage.outputTokens.toLocaleString()}</p></article>
          </div>
          <h2>API usage by model</h2>
          {data.usage.byModel.length === 0 ? (
            <p>No settled API calls yet.</p>
          ) : (
            <table>
              <thead><tr><th>Model</th><th>Calls</th><th>Cost</th></tr></thead>
              <tbody>
                {data.usage.byModel.map((row) => (
                  <tr key={row.model}>
                    <td className="mono">{row.model}</td>
                    <td>{row.calls.toLocaleString()}</td>
                    <td>{dollars(row.costCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <h2>API usage by kind</h2>
          {data.usage.byKind.length === 0 ? (
            <p>No settled API calls yet.</p>
          ) : (
            <table>
              <thead><tr><th>Kind</th><th>Calls</th><th>Cost</th></tr></thead>
              <tbody>
                {data.usage.byKind.map((row) => (
                  <tr key={row.kind}>
                    <td>{row.kind}</td>
                    <td>{row.calls.toLocaleString()}</td>
                    <td>{dollars(row.costCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <h2>Payments (unmatched and flagged first)</h2>
          {data.payments.length === 0 && <p>No payments recorded yet.</p>}
          {data.payments.map((payment) => (
            <article className="card" key={payment.id}>
              <p>
                <strong>{payment.asset}</strong> · chain {payment.chainId} · {payment.status}
                {payment.reason ? ` (${payment.reason})` : ""} · block {payment.blockNumber}
                <br />
                <span className="mono">{payment.txHash}</span> · log {payment.logIndex}
                <br />
                Raw: <span className="mono">{payment.amountRaw}</span> · credited:{" "}
                {payment.amountCents === null ? "—" : dollars(payment.amountCents)} · user: {payment.userId ?? "—"}
              </p>
              {payment.status !== "credited" && (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void attachPayment(payment);
                  }}
                >
                  <input
                    placeholder="User id to attach to"
                    value={attach[payment.id]?.userId ?? data.adminUserId}
                    onChange={(event) => setAttach((prev) => ({ ...prev, [payment.id]: { userId: event.target.value, amountCents: prev[payment.id]?.amountCents ?? "" } }))}
                  />{" "}
                  <input
                    placeholder="Cents"
                    inputMode="numeric"
                    value={attach[payment.id]?.amountCents ?? ""}
                    onChange={(event) => setAttach((prev) => ({ ...prev, [payment.id]: { userId: prev[payment.id]?.userId ?? "", amountCents: event.target.value } }))}
                  />{" "}
                  <button type="submit">Attach to user</button>
                </form>
              )}
            </article>
          ))}
        </>
      )}
    </div>
  );
}
