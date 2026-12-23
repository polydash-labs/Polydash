"use client";

import { useCallback, useEffect, useState } from "react";
import { EmailSignInGate, WalletSignInGate } from "@/components/auth/sign-in-gate";

interface BalanceResponse {
  balanceCents: number;
  email: string | null;
  trialGrantedAt?: number | null;
  trialEnabled?: boolean;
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
  const [claimingTrial, setClaimingTrial] = useState(false);
  const [trialHidden, setTrialHidden] = useState(false);
  const [trialError, setTrialError] = useState("");
  const [trialNotice, setTrialNotice] = useState("");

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

  // Same $5 trial claim as chat (POST /api/credits/trial), so a signed-in
  // account that never claimed sees the button here too, whatever its
  // balance — not only a line telling them to
  // go find it in chat (Dec 12: no button in chat, menu, or top-up).
  // No email gate: a missing verified email answers with the fix on tap.
  const claimTrial = async () => {
    setTrialError("");
    setTrialNotice("");
    setClaimingTrial(true);
    try {
      const res = await fetch("/api/credits/trial", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        grantedCents?: number;
        balanceCents?: number;
      };
      if (res.status === 409) {
        setTrialError(body.error ?? "This account already claimed the free $5.");
        setTrialHidden(true);
        return;
      }
      if (!res.ok) {
        setTrialError(body.error ?? "The free $5 could not be claimed right now — try again in a moment.");
        return;
      }
      setTrialHidden(true);
      setTrialNotice(
        `Your free $${((body.grantedCents ?? 500) / 100).toFixed(2)} is in — balance $${((body.balanceCents ?? 500) / 100).toFixed(2)}.`,
      );
      await load(token);
    } catch {
      setTrialError("The free $5 could not be claimed right now — try again in a moment.");
    } finally {
      setClaimingTrial(false);
    }
  };

  // Signed-out panel is also the server-rendered / pre-check state.
  if (!sessionChecked || !token || !balance) {
    return (
      <>
        <div className="wallet-hero">
          <span className="wallet-hero-label">Balance</span>
          <strong className="wallet-hero-amount">—</strong>
          <span className="wallet-hero-sub">Sign in to see your balance. New accounts get a free $5.</span>
        </div>
        {loadError ? <p className="note">{loadError}</p> : null}
        <EmailSignInGate onSession={(sessionToken) => void handleSession(sessionToken)} />
        <WalletSignInGate onSession={(sessionToken) => void handleSession(sessionToken)} />
      </>
    );
  }

  return (
    <>
      <div className="wallet-hero">
        <span className="wallet-hero-label">Balance</span>
        <strong className="wallet-hero-amount">{dollars(balance.balanceCents)}</strong>
        <span className="wallet-hero-sub">{balance.email ?? "Wallet-only account"}</span>
      </div>
      {balance.trialEnabled === true && balance.trialGrantedAt == null && !trialHidden && (
        <p>
          <button type="button" className="btn" onClick={claimTrial} disabled={claimingTrial}>
            {claimingTrial ? "Claiming…" : "Get your free $5"}
          </button>
        </p>
      )}
      {trialError ? <p className="notice">{trialError}</p> : null}
      {trialNotice ? <p className="notice">{trialNotice}</p> : null}
    </>
  );
}
