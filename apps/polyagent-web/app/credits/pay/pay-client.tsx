"use client";

import { useCallback, useEffect, useState } from "react";

const TREASURY = "0x976A793c51C5266382B6A949D8C3F13428bC8Aa5";
const BUY_URL =
  "https://app.uniswap.org/swap?chain=robinhood&inputCurrency=ETH&outputCurrency=0x319525528f42167eF7fC18b77b889958080568e4";

interface Balance {
  balanceCents: number;
  wallets: string[];
  email: string | null;
}

export default function PayClient() {
  const [token, setToken] = useState("");
  const [balance, setBalance] = useState<Balance | null>(null);
  const [notice, setNotice] = useState("");
  const [txHash, setTxHash] = useState("");
  const [chainId, setChainId] = useState("4663");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setToken(localStorage.getItem("polyagent:session") ?? "");
  }, []);

  const load = useCallback(async (sessionToken: string) => {
    setNotice("");
    const res = await fetch("/api/credits/balance", {
      headers: { authorization: `Bearer ${sessionToken}` },
    });
    const body = (await res.json()) as Balance & { error?: string };
    if (!res.ok) {
      setNotice(body.error ?? "Could not load your balance.");
      setBalance(null);
      return;
    }
    setBalance(body);
  }, []);

  async function submitTx(event: React.FormEvent) {
    event.preventDefault();
    setNotice("");
    const res = await fetch("/api/credits/submit", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ txHash, chainId: Number(chainId) }),
    });
    const body = (await res.json()) as { error?: string; outcomes?: Array<{ outcome: string; reason?: string; amountCents?: number }> };
    if (!res.ok) {
      setNotice(body.error ?? "Could not check that transaction.");
      return;
    }
    const first = body.outcomes?.[0];
    setNotice(
      first
        ? `Payment ${first.outcome}${first.amountCents ? ` — ${first.amountCents} cents` : ""}${first.reason ? ` (${first.reason})` : ""}.`
        : "No transfer to the treasury was found in that transaction yet.",
    );
    await load(token);
  }

  return (
    <div>
      <p>
        Treasury (both chains): <span className="mono">{TREASURY}</span>{" "}
        <button
          type="button"
          onClick={async () => {
            await navigator.clipboard.writeText(TREASURY);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </p>
      <p>
        <a href={BUY_URL} target="_blank" rel="noreferrer">Buy $Polydash on Uniswap</a>{" "}
        (Robinhood Chain, ETH → $Polydash). USDC on Base needs no swap — send it directly.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          localStorage.setItem("polyagent:session", token);
          void load(token);
        }}
      >
        <label>
          Session token (from the Polyagent app — it stays in this browser)
          <input
            type="password"
            value={token}
            onChange={(event) => setToken(event.target.value)}
            autoComplete="off"
            placeholder="Paste your Polyagent session token"
            style={{ width: "100%" }}
          />
        </label>{" "}
        <button type="submit">Show my balance</button>
      </form>
      {balance && (
        <p>
          Balance: <strong>${(balance.balanceCents / 100).toFixed(2)}</strong>
          {balance.email ? ` · ${balance.email}` : " · wallet-only account"}
          <br />
          Linked wallets: {balance.wallets.length ? balance.wallets.join(", ") : "none yet — link one from the app before you send."}
        </p>
      )}
      <form onSubmit={submitTx}>
        <label>
          Transaction hash
          <input
            value={txHash}
            onChange={(event) => setTxHash(event.target.value.trim())}
            placeholder="0x…"
            style={{ width: "100%" }}
          />
        </label>{" "}
        <label>
          Chain{" "}
          <select value={chainId} onChange={(event) => setChainId(event.target.value)}>
            <option value="4663">Robinhood Chain — $Polydash</option>
            <option value="8453">Base — USDC</option>
          </select>
        </label>{" "}
        <button type="submit" disabled={!token || !txHash}>Check this payment</button>
      </form>
      {notice && <p>{notice}</p>}
    </div>
  );
}
