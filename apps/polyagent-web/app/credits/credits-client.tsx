"use client";

import { useCallback, useEffect, useState } from "react";
import { PrivySignInPanel } from "@/components/privy/privy-auth";
import { WalletSignInPanel } from "@/components/wallet/wallet-auth";

interface BalanceResponse {
  balanceCents: number;
  email: string | null;
  error?: string;
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/**
 * Balance line for the credits hub. Same session handoff as the pay and
 * usage pages: ?session= from the app, else the token saved in this
 * browser. Signed out, it offers the same sign-in panels so the hub is
 * useful even before signing in.
 */
export default function CreditsClient() {
  const [token, setToken] = useState("");
  const [sessionChecked, setSessionChecked] = useState(false);
  const [balance, setBalance] = useState<BalanceResponse | null>(null);
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async (sessionToken: string) => {
    setLoadError("");
    let res: Response;
    try {
      res = await fetch("/api/credits/balance", {
        headers: { authorization: `Bearer ${sessionToken}` },
      });
    } catch {
      setLoadError("Couldn't reach the server. Check your connection and try again.");
      return;
    }
    const body = (await res.json()) as BalanceResponse;
    if (!res.ok) {
      if (res.status === 401) {
        localStorage.removeItem("polyagent:session");
        setToken("");
        setBalance(null);
        setLoadError("Your session expired. Sign in again below.");
        return;
      }
      setLoadError(body.error ?? "Could not load your balance.");
      return;
    }
    setBalance(body);
  }, []);

  useEffect(() => {
    let sessionToken = "";
    const params = new URLSearchParams(window.location.search);
    const handed = params.get("session");
    if (handed) {
      sessionToken = handed;
      localStorage.setItem("polyagent:session", handed);
      const url = new URL(window.location.href);
      url.searchParams.delete("session");
      window.history.replaceState(null, "", url.toString());
    } else {
      sessionToken = localStorage.getItem("polyagent:session") ?? "";
    }
    if (!sessionToken) {
      setSessionChecked(true);
      return;
    }
    setToken(sessionToken);
    setSessionChecked(true);
    void load(sessionToken);
  }, [load]);

  const handleSession = useCallback(
    (sessionToken: string) => {
      localStorage.setItem("polyagent:session", sessionToken);
      setToken(sessionToken);
      void load(sessionToken);
    },
    [load],
  );

  if (!sessionChecked) {
    return <p>Checking your sign-in…</p>;
  }

  if (!token || !balance) {
    return (
      <>
        <p>Sign in to see your balance.</p>
        {loadError ? <p className="note">{loadError}</p> : null}
        <PrivySignInPanel onSession={(sessionToken) => void handleSession(sessionToken)} />
        <WalletSignInPanel onSession={(sessionToken) => void handleSession(sessionToken)} />
      </>
    );
  }

  return (
    <p className="balance-line">
      Your balance: <strong>{dollars(balance.balanceCents)}</strong>
      {balance.email ? ` · ${balance.email}` : " · wallet-only account"}
    </p>
  );
}
