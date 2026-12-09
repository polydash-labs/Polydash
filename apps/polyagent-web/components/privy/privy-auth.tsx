// Email / wallet sign-in via Privy, mirroring Polypad.
//
// Every export here renders nothing Privy-related until Privy is
// configured (NEXT_PUBLIC_PRIVY_APP_ID set): the outer components check
// `privyEnabled` before mounting anything that calls a Privy hook, so
// with no app ID the site behaves exactly as before and no Privy code
// runs. When configured, sign-in exchanges the Privy access token for a
// Polyagent session at POST /api/credits/privy/session — the same
// session the desktop app hands the pay page — and the Privy wallet
// links through the existing nonce + personal_sign flow, never a second
// auth system.

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PrivyProvider, usePrivy, useWallets, type ConnectedWallet } from "@privy-io/react-auth";
import { PRIVY_APP_ID, privyClientConfig, privyEnabled } from "@/lib/privy-config";
import { getWalletAddress, subscribeWalletSession } from "@/components/wallet/wallet-session";

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

/** Wraps the app in PrivyProvider when configured; plain passthrough otherwise. */
export function PrivyProviders({ children }: { children: React.ReactNode }) {
  if (!privyEnabled) return <>{children}</>;
  return (
    <PrivyProvider appId={PRIVY_APP_ID} config={privyClientConfig}>
      {children}
    </PrivyProvider>
  );
}

/** Plain-words trust note, shown wherever email sign-in is offered. */
export function PrivyKeyNote({ className }: { className?: string }) {
  if (!privyEnabled) return null;
  return (
    <p className={className}>
      Your wallet is made for you when you sign in — locked to your email, and only you can open it.
      Polyagent never sees your key.
    </p>
  );
}

function HeaderPrivyButtonInner() {
  const { login, logout, authenticated, ready } = usePrivy();
  const { wallets } = useWallets();
  const address = wallets[0]?.address ?? null;
  if (!ready) return null;
  if (!authenticated) {
    return (
      <button type="button" className="btn" onClick={() => void login()}>
        Sign in
      </button>
    );
  }
  return (
    <span className="header-privy">
      {address ? <span className="mono">{shortAddress(address)}</span> : <span>Signed in</span>}{" "}
      <button type="button" onClick={() => void logout()}>
        Sign out
      </button>
    </span>
  );
}

/**
 * Header sign-in: "Sign in" when signed out, address + "Sign out" once
 * signed in. When Privy is not configured, honest copy instead of a
 * button that goes nowhere. Hidden while signed in with a wallet, so
 * the two sign-ins never silently switch accounts.
 */
export function HeaderPrivyButton() {
  if (!privyEnabled) {
    return (
      <span className="header-privy-off" title="Email sign-in isn't configured yet — the Polyagent team still needs to set it up.">
        Sign-in not set up yet
      </span>
    );
  }
  return <HeaderPrivyButtonWithWalletCheck />;
}

function HeaderPrivyButtonWithWalletCheck() {
  const [walletSignedIn, setWalletSignedIn] = useState(false);
  useEffect(() => {
    setWalletSignedIn(getWalletAddress() !== null);
    return subscribeWalletSession(() => setWalletSignedIn(getWalletAddress() !== null));
  }, []);
  if (walletSignedIn) return null;
  return <HeaderPrivyButtonInner />;
}

function PrivySignInPanelInner({ onSession }: { onSession: (sessionToken: string) => void }) {
  const { login, authenticated, ready, getAccessToken } = usePrivy();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const exchangedFor = useRef<string | null>(null);

  const exchange = useCallback(async () => {
    setBusy(true);
    setStatus("");
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) {
        setStatus("Could not get a sign-in token from Privy. Try signing in again.");
        return;
      }
      const res = await fetch("/api/credits/privy/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ accessToken }),
      });
      const body = (await res.json()) as { error?: string; sessionToken?: string };
      if (!res.ok || !body.sessionToken) {
        setStatus(body.error ?? "Sign-in did not work. Try again.");
        return;
      }
      onSession(body.sessionToken);
    } catch {
      setStatus("Could not reach the server. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }, [getAccessToken, onSession]);

  // Exchange once per login: after login() returns, the effect below runs it.
  useEffect(() => {
    if (!ready || !authenticated || exchangedFor.current === "done") return;
    exchangedFor.current = "done";
    void exchange();
  }, [ready, authenticated, exchange]);

  if (!ready) return <p>Loading sign-in…</p>;
  if (!authenticated) {
    return (
      <div>
        <p>
          No Polyagent session yet. Sign in with email — we&rsquo;ll make you a wallet on
          Robinhood Chain if you don&rsquo;t have one — or open this page from the Polyagent app.
        </p>
        <p>
          <button type="button" className="btn" onClick={() => void login()}>
            Continue with email
          </button>
        </p>
        <PrivyKeyNote />
        {status && <p className="notice">{status}</p>}
      </div>
    );
  }
  return (
    <div>
      <p>{busy ? "Signing you in…" : "Signed in — finishing…"}</p>
      {status && <p className="notice">{status}</p>}
      {status && (
        <p>
          <button type="button" className="btn" onClick={() => { exchangedFor.current = null; void exchange(); }} disabled={busy}>
            Try again
          </button>
        </p>
      )}
    </div>
  );
}

/** Pay-page sign-in: Privy login, then exchange for a Polyagent session. */
export function PrivySignInPanel({ onSession }: { onSession: (sessionToken: string) => void }) {
  if (!privyEnabled) return null;
  return <PrivySignInPanelInner onSession={onSession} />;
}

function PrivyWalletLinkInner({
  sessionToken,
  linked,
  onLinked,
}: {
  sessionToken: string;
  linked: string[];
  onLinked: () => void;
}) {
  const { wallets } = useWallets();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  // Prefer the embedded wallet Privy made for this user; fall back to any
  // connected external wallet.
  const wallet: ConnectedWallet | null =
    wallets.find((w) => w.walletClientType === "privy") ?? wallets[0] ?? null;
  const address = wallet?.address.toLowerCase() ?? null;
  const alreadyLinked = address !== null && linked.some((w) => w.toLowerCase() === address);

  async function link() {
    if (!wallet || !address) return;
    setBusy(true);
    setStatus("");
    try {
      const nonceRes = await fetch("/api/credits/wallets/nonce", {
        method: "POST",
        headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
        body: JSON.stringify({ address }),
      });
      const nonceBody = (await nonceRes.json()) as { error?: string; message?: string };
      if (!nonceRes.ok || !nonceBody.message) {
        setStatus(nonceBody.error ?? "Could not start the wallet link. Try again.");
        return;
      }
      const provider = await wallet.getEthereumProvider();
      const signature = (await provider.request({
        method: "personal_sign",
        params: [nonceBody.message, address],
      })) as string;
      const linkRes = await fetch("/api/credits/wallets/link", {
        method: "POST",
        headers: { authorization: `Bearer ${sessionToken}`, "content-type": "application/json" },
        body: JSON.stringify({ address, signature }),
      });
      const linkBody = (await linkRes.json()) as { error?: string };
      if (!linkRes.ok) {
        setStatus(linkBody.error ?? "That signature did not link the wallet. Try again.");
        return;
      }
      onLinked();
    } catch {
      setStatus("The wallet did not sign. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!wallet || !address || alreadyLinked) return null;
  return (
    <div>
      <p>
        Your Privy wallet <span className="mono">{shortAddress(address)}</span> isn&rsquo;t linked
        yet. Link it with one signature — that only proves you own the wallet. It moves no money.
      </p>
      <p>
        <button type="button" className="btn" onClick={() => void link()} disabled={busy}>
          {busy ? "Waiting for your wallet…" : "Link this wallet"}
        </button>
      </p>
      {status && <p className="notice">{status}</p>}
    </div>
  );
}

/**
 * Step-1 helper on the pay page: links the signed-in Privy wallet with
 * one signature. Renders nothing when there is no Privy wallet or it is
 * already linked.
 */
export function PrivyWalletLink({
  sessionToken,
  linked,
  onLinked,
}: {
  sessionToken: string;
  linked: string[];
  onLinked: () => void;
}) {
  if (!privyEnabled) return null;
  return <PrivyWalletLinkInner sessionToken={sessionToken} linked={linked} onLinked={onLinked} />;
}
