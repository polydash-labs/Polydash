"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  POLYDASH_BUY_URL,
  POLYDASH_WETH_POOL_ID,
  STATE_VIEW,
  TREASURY_DEFAULT,
  maxTopupCents,
} from "@/lib/credits/constants";
import { cryptoAmountFor, formatUsd, getEthUsd, polydashUsdFromSqrtPrice, STATE_VIEW_ABI } from "@/lib/credits/pricing";
import { privyEnabled } from "@/lib/privy-config";
import { EmailSignInGate, PrivyWalletLinkGate, WalletSignInGate } from "@/components/auth/sign-in-gate";
import { qrModules } from "@/lib/qr";
import { DEFAULT_PACK_DOLLARS, parseTopupAmount } from "@/lib/credits/packs";

/**
 * Top-up flow, 3 steps:
 *   1. Link a wallet — one signature, done in the Polyagent app or by
 *      signing in here with Privy (email) and linking the wallet it made.
 *   2. Send — the amount in dollars, treasury address + QR. Three assets,
 *      all on Robinhood Chain, all to the same treasury: ETH, USDG, $Polydash.
 *   3. Done — the page watches your balance and says so when the
 *      payment lands. No hash pasting needed.
 *
 * The manual hash form stays below as a "Payment not showing?"
 * fallback. Nothing here changes the backend: the same
 * /api/credits/balance and /api/credits/submit endpoints, the same
 * confirmations, price guard, and idempotent crediting.
 *
 * The session arrives from the app: the app opens this page with
 * ?session=<token>. The token is saved in this browser only, the
 * ?session= part is stripped from the address bar at once, and there
 * is no token field on the page. Signing in with Privy here does the
 * same thing: the Privy access token is exchanged for a Polyagent
 * session at /api/credits/privy/session.
 */

const CreditWalletPay = dynamic(() => import("@/components/wallet/credit-wallet-pay"), { ssr: false });

const PRESETS = [5, 10, 25, 50];
/** Top-up cap in dollars (server default: 100,000 cents = $1,000). */
const MAX_DOLLARS = maxTopupCents({}) / 100;
const POLL_MS = 10_000;

// viem is loaded on demand in the price effect below (only the
// $Polydash estimate needs a chain read), so it stays out of this
// page's first-load JS.
const HOOD_RPC_URL = "https://rpc.mainnet.chain.robinhood.com";

interface LedgerRow {
  id: string;
  kind: string;
  amountCents: number;
  balanceAfterCents: number;
  createdAt: number;
}

interface Balance {
  balanceCents: number;
  wallets: string[];
  email: string | null;
  ledger?: LedgerRow[];
  treasuryAddress?: string;
  polydashBuyUrl?: string;
}

type Asset = "eth" | "usdg" | "polydash";
type Estimate = { priceUsd: number } | "loading" | "unavailable";

/**
 * Cents only. amountCents from the ledger/server is genuinely cents, so
 * outcomeMessage may use this. Everything else on this page is DOLLARS
 * (amount, estimate.priceUsd) and must use formatUsd() from pricing.ts —
 * passing dollars here divides by 100 and showed "~$14.49 per ETH" for a
 * $1,448.46 spot price (Dec 8, 2026).
 */
function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

function outcomeMessage(outcome: string, amountCents: number | undefined, reason: string | undefined): string {
  const amount = amountCents ? ` ${dollars(amountCents)}` : "";
  switch (outcome) {
    case "credited":
      return `Done —${amount} was added to your balance.`;
    case "replay":
      return `That payment was already credited${amount ? ` (${amount})` : ""}. Nothing was added twice.`;
    case "pending":
      return "Payment found — still confirming. It will credit on its own; no need to resend it.";
    case "unmatched":
      switch (reason) {
        case "unlinked_wallet":
          return "The wallet that sent this payment isn't linked to your account yet. Link it in step 1 above, then check again.";
        case "price_unavailable":
          return "Held for review: the price check couldn't run, so no credits were added yet. Your payment is not lost — do not send it again. Keep the transaction hash and contact Polyteam@dasheco.xyz if it is still held after a few minutes.";
        case "below_minimum":
          return "This payment is below the minimum top-up, so it wasn't credited.";
        case "over_cap":
          return `This payment is over the $${MAX_DOLLARS.toLocaleString()} top-up limit, so it wasn't credited.`;
        case "failed_receipt":
          return "We couldn't read that transaction's receipt. Try again in a moment.";
        default:
          return "This payment was found but couldn't be credited yet.";
      }
    case "ignored":
      return reason === "not_to_treasury"
        ? "That transaction didn't go to the Polyagent treasury."
        : "That transaction didn't send ETH, USDG, or $Polydash to the treasury.";
    default:
      return "No transfer to the treasury was found in that transaction yet.";
  }
}

function QrCode({ text }: { text: string }) {
  const grid = useMemo(() => qrModules(text), [text]);
  if (!grid) return null;
  const n = grid.length;
  const quiet = 4;
  const size = n + quiet * 2;
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={`QR code for ${text}`}
      className="qr"
    >
      <rect width={size} height={size} fill="#ffffff" />
      {grid.map((row, r) =>
        row.map((dark, c) =>
          dark ? <rect key={`${r}-${c}`} x={c + quiet} y={r + quiet} width={1} height={1} fill="#0a0a0a" /> : null,
        ),
      )}
    </svg>
  );
}

export default function PayClient() {
  const [sessionChecked, setSessionChecked] = useState(false);
  const [token, setToken] = useState("");
  const [balance, setBalance] = useState<Balance | null>(null);
  const [loadError, setLoadError] = useState("");
  const [creditedCents, setCreditedCents] = useState<number | null>(null);
  const [amount, setAmount] = useState(DEFAULT_PACK_DOLLARS);
  const [customAmount, setCustomAmount] = useState("");
  const [asset, setAsset] = useState<Asset>("eth");
  const [estimate, setEstimate] = useState<Estimate>("loading");
  const [copied, setCopied] = useState(false);
  const [checkingLink, setCheckingLink] = useState(false);
  const [showFallback, setShowFallback] = useState(false);
  const [txHash, setTxHash] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitNotice, setSubmitNotice] = useState("");
  const [pageUrl, setPageUrl] = useState("");

  const baselineRef = useRef<number | null>(null);
  const creditedRef = useRef(false);
  const pageLoadedAtRef = useRef(0);

  const signedIn = token !== "" && balance !== null;
  const treasury = (balance?.treasuryAddress ?? TREASURY_DEFAULT).toLowerCase();
  const buyUrl = balance?.polydashBuyUrl ?? POLYDASH_BUY_URL;
  const linked = balance?.wallets ?? [];
  const done = creditedCents !== null;
  const step = !signedIn ? 1 : done ? 3 : linked.length > 0 ? 2 : 1;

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
    const body = (await res.json()) as Balance & { error?: string };
    if (!res.ok) {
      if (res.status === 401) {
        localStorage.removeItem("polyagent:session");
        setToken("");
        setBalance(null);
        setLoadError("Your session expired. Sign in again below — or go to /chat to sign in and keep chatting.");
        return;
      }
      setLoadError(body.error ?? "Could not load your balance.");
      return;
    }
    setBalance(body);
    if (baselineRef.current === null) {
      baselineRef.current = body.balanceCents;
    } else if (!creditedRef.current && body.balanceCents > baselineRef.current) {
      creditedRef.current = true;
      setCreditedCents(body.balanceCents - baselineRef.current);
    }
    if (!creditedRef.current) {
      const freshTopup = (body.ledger ?? []).find(
        (row) => row.kind === "topup" && row.amountCents > 0 && row.createdAt >= pageLoadedAtRef.current,
      );
      if (freshTopup) {
        creditedRef.current = true;
        setCreditedCents(freshTopup.amountCents);
      }
    }
  }, []);

  // Session handoff: the app opens this page with ?session=<token>.
  // Save it in this browser only and strip it from the address bar.
  useEffect(() => {
    pageLoadedAtRef.current = Date.now();
    setPageUrl(window.location.href);
    let sessionToken = "";
    const params = new URLSearchParams(window.location.search);
    // Pack CTAs (/pricing, /credits, chat upsell) deep-link the amount.
    setAmount(parseTopupAmount(params.get("amount"), MAX_DOLLARS));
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

  // Auto-detect: poll the balance. When it rises, the payment landed.
  useEffect(() => {
    if (!signedIn || done) return;
    const id = setInterval(() => void load(token), POLL_MS);
    return () => clearInterval(id);
  }, [signedIn, done, token, load]);

  // Price estimate for the picked asset: $Polydash from the pool +
  // Coinbase, ETH from Coinbase spot. USDG is face value — no estimate.
  // Best effort only: when it fails, step 2 says so and never invents a number.
  useEffect(() => {
    if (asset === "usdg") {
      setEstimate({ priceUsd: 1 });
      return;
    }
    let cancelled = false;
    async function fetchPrice() {
      try {
        if (asset === "eth") {
          const ethUsd = await getEthUsd();
          if (cancelled) return;
          setEstimate(ethUsd > 0 ? { priceUsd: ethUsd } : "unavailable");
          return;
        }
        const { createPublicClient, defineChain, http } = await import("viem");
        const hood = defineChain({
          id: 4663,
          name: "Robinhood Chain",
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: { default: { http: [HOOD_RPC_URL] } },
        });
        const client = createPublicClient({ chain: hood, transport: http(HOOD_RPC_URL) });
        const [sqrtPriceX96] = await client.readContract({
          address: STATE_VIEW,
          abi: STATE_VIEW_ABI,
          functionName: "getSlot0",
          args: [POLYDASH_WETH_POOL_ID],
        });
        const ethUsd = await getEthUsd();
        if (cancelled) return;
        const price = polydashUsdFromSqrtPrice(sqrtPriceX96, ethUsd);
        setEstimate(price > 0 ? { priceUsd: price } : "unavailable");
      } catch {
        if (!cancelled) setEstimate("unavailable");
      }
    }
    setEstimate("loading");
    void fetchPrice();
    const id = setInterval(fetchPrice, 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [asset]);

  async function checkLinkAgain() {
    setCheckingLink(true);
    await load(token);
    setCheckingLink(false);
  }

  /** Privy sign-in on this page: save the exchanged session like the app handoff. */
  async function handlePrivySession(sessionToken: string) {
    localStorage.setItem("polyagent:session", sessionToken);
    setToken(sessionToken);
    setSessionChecked(true);
    await load(sessionToken);
  }

  async function submitTx(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setSubmitNotice("");
    const res = await fetch("/api/credits/submit", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ txHash, chainId: 4663 }),
    });
    const body = (await res.json()) as {
      error?: string;
      outcome?: string;
      outcomes?: Array<{ outcome: string; reason?: string; amountCents?: number }>;
    };
    setSubmitting(false);
    if (!res.ok) {
      setSubmitNotice(body.error ?? "Could not check that transaction.");
      return;
    }
    const first = body.outcomes?.[0];
    setSubmitNotice(
      first
        ? outcomeMessage(first.outcome, first.amountCents, first.reason)
        : outcomeMessage(body.outcome ?? "not_found", undefined, undefined),
    );
    await load(token);
  }

  /** Wallet payment sent in-page: hand the hash to the same submit
   * endpoint (pending until 10 confirmations; polling credits it). */
  async function handleWalletSent(hash: string) {
    setTxHash(hash);
    try {
      await fetch("/api/credits/submit", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ txHash: hash, chainId: 4663 }),
      });
    } catch {
      // Watcher still auto-detects; polling below credits on landing.
    }
    await load(token);
  }

  function pickAmount(value: number) {
    setAmount(Math.min(MAX_DOLLARS, Math.max(1, Math.round(value * 100) / 100)));
    setCustomAmount("");
  }

  // Amount and price are both dollars, so amount / price is the crypto
  // amount (cryptoAmountFor) — no /100 anywhere; see pricing.ts.
  const polydashTokens =
    asset === "polydash" && estimate !== "loading" && estimate !== "unavailable"
      ? cryptoAmountFor(amount, estimate.priceUsd)
      : null;
  const ethAmount =
    asset === "eth" && estimate !== "loading" && estimate !== "unavailable"
      ? cryptoAmountFor(amount, estimate.priceUsd)
      : null;
  // Polypad's Coinbase Wallet deep link: opens this page inside the
  // wallet app's browser, where the wallet can send from.
  const coinbaseDeepLink = pageUrl
    ? `https://go.cb-w.com/dapp?cb_url=${encodeURIComponent(pageUrl)}`
    : "";

  // Signed-out panel is also the server-rendered / pre-check state:
  // "Sign in to top up" with real buttons in the HTML, not "Loading…".
  if (!sessionChecked || !signedIn) {
    return (
      <div className="pay-panel">
        <h2>Sign in to top up</h2>
        {privyEnabled ? (
          <EmailSignInGate onSession={(sessionToken) => void handlePrivySession(sessionToken)} />
        ) : (
          <>
            <p>
              Topping up needs your Polyagent session, and the app hands it to this page when you
              open Top&nbsp;up from inside the app. There is nothing to paste here.
            </p>
            <p>
              Email sign-in on this page isn&rsquo;t set up yet — the Polyagent team still needs to
              finish it. Open this page from the Polyagent app instead.
            </p>
          </>
        )}
        <WalletSignInGate onSession={(sessionToken) => void handlePrivySession(sessionToken)} />
        {loadError && <p className="notice">{loadError}</p>}
        <p>
          <a className="btn" href="/">Back to the homepage</a>
        </p>
      </div>
    );
  }

  return (
    <div className="pay-flow">
      <p className="balance-line">
        Your balance: <strong>{dollars(balance.balanceCents)}</strong>
        {balance.email ? ` · ${balance.email}` : " · wallet-only account"}
        {" · "}
        <a href="/credits/usage">See your API usage →</a>
      </p>
      {loadError && <p className="notice">{loadError}</p>}

      <ol className="steps">
        <li className={step >= 1 ? "step step-current" : "step"} aria-current={step === 1 ? "step" : undefined}>
          <span className="step-num">{linked.length > 0 ? "✓" : "1"}</span>
          <div>
            <h2>Link your wallet</h2>
            {linked.length > 0 ? (
              <p>
                Linked: <span className="mono">{shortAddress(linked[0])}</span>
                {linked.length > 1 ? ` + ${linked.length - 1} more` : ""}. This is the wallet to send
                from — the server only credits payments from a linked wallet.
              </p>
            ) : (
              <>
                <p>
                  In the Polyagent app, link the wallet you will send from. It asks for one
                  signature — that only proves you own the wallet. It moves no money.
                </p>
                <PrivyWalletLinkGate sessionToken={token} linked={linked} onLinked={() => void checkLinkAgain()} />
                <p>
                  <button type="button" className="btn" onClick={checkLinkAgain} disabled={checkingLink}>
                    {checkingLink ? "Checking…" : "I linked it — check again"}
                  </button>
                </p>
              </>
            )}
          </div>
        </li>

        <li className={step >= 2 ? "step step-current" : "step step-locked"} aria-current={step === 2 ? "step" : undefined}>
          <span className="step-num">{done ? "✓" : "2"}</span>
          <div>
            <h2>Send {formatUsd(amount)}</h2>
            {linked.length === 0 ? (
              <p>Link a wallet first — step 1 above.</p>
            ) : (
              <>
                <div className="amounts" role="group" aria-label="Top-up amount in dollars">
                  {PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={amount === preset && customAmount === "" ? "amount amount-on" : "amount"}
                      onClick={() => pickAmount(preset)}
                    >
                      ${preset}{preset === DEFAULT_PACK_DOLLARS ? " · Most popular" : ""}
                    </button>
                  ))}
                  <label className="amount-custom">
                    $
                    <input
                      type="number"
                      min={1}
                      max={MAX_DOLLARS}
                      step="any"
                      value={customAmount}
                      placeholder="Other"
                      aria-label="Custom amount in dollars"
                      onChange={(event) => {
                        const raw = event.target.value;
                        setCustomAmount(raw);
                        const value = Number(raw);
                        if (Number.isFinite(value) && value > 0) {
                          setAmount(Math.min(MAX_DOLLARS, Math.round(value * 100) / 100));
                        }
                      }}
                    />
                  </label>
                </div>
                <p>
                  Top up $1 to ${MAX_DOLLARS.toLocaleString()} at a time.
                </p>
                <div className="asset-toggle" role="group" aria-label="Payment method">
                  <button
                    type="button"
                    className={asset === "eth" ? "asset asset-on" : "asset"}
                    onClick={() => setAsset("eth")}
                  >
                    ETH on Robinhood Chain
                  </button>
                  <button
                    type="button"
                    className={asset === "usdg" ? "asset asset-on" : "asset"}
                    onClick={() => setAsset("usdg")}
                  >
                    USDG on Robinhood Chain
                  </button>
                  <button
                    type="button"
                    className={asset === "polydash" ? "asset asset-on" : "asset"}
                    onClick={() => setAsset("polydash")}
                  >
                    $Polydash on Robinhood Chain
                  </button>
                </div>
                <div className="send-box" aria-label="Review before you sign">
                  <div>
                    <p className="send-amount">Review before you sign</p>
                    <p>You pay: <strong>{formatUsd(amount)}</strong> in {asset === "eth" ? "ETH" : asset === "usdg" ? "USDG" : "$Polydash"} on Robinhood Chain, from your linked wallet.</p>
                    <p>
                      You receive: <strong>{Math.round(amount * 100).toLocaleString()} Polyagent Chat Credits ({formatUsd(amount)})</strong>
                      {asset === "usdg"
                        ? " — exact, because $1 of USDG is $1 of credit."
                        : " as the target — ETH and $Polydash are priced when the payment lands, so the final credits can differ a little."}
                    </p>
                    <p>Top-up fee: <strong>$0</strong>. Network fee: paid in ETH in your wallet and shown there before you confirm. Nothing is charged automatically, and there is no card payment.</p>
                    <p>
                      After 10 confirmations the credits land automatically. If the price moved too far or the
                      price check cannot run, the payment is held for review instead — no credits yet, do not
                      send again, and contact Polyteam@dasheco.xyz with the transaction hash if it stays held.
                      Credited Chat Credits are final and cannot be transferred or cashed out; they are separate
                      from Polypad Report Credits.
                    </p>
                  </div>
                </div>
                <CreditWalletPay
                  asset={asset}
                  amountDollars={amount}
                  cryptoAmount={asset === "eth" ? ethAmount : asset === "polydash" ? polydashTokens : amount}
                  treasury={treasury}
                  linked={linked}
                  onSent={(hash) => void handleWalletSent(hash)}
                />
                <p>Or send manually:</p>
                <div className="send-box">
                  <QrCode text={treasury} />
                  <div>
                    <p className="send-amount">
                      Send <strong>{formatUsd(amount)}</strong>
                    </p>
                    {asset === "usdg" ? (
                      <p>
                        Send exactly <strong>{amount.toFixed(2)} USDG</strong> on Robinhood Chain
                        — $1 of USDG is $1 of credit, no price math.
                      </p>
                    ) : asset === "eth" ? (
                      estimate === "loading" ? (
                        <p>Checking the current ETH price…</p>
                      ) : estimate === "unavailable" ? (
                        <p>
                          We couldn&apos;t fetch the live ETH price. Send ETH and
                          we&apos;ll credit its dollar value when it lands, priced from Coinbase.
                        </p>
                      ) : (
                        <p>
                          About <strong>{ethAmount?.toFixed(4)} ETH</strong> at the current
                          Coinbase price (~{formatUsd(estimate.priceUsd)} per ETH). The exact credit
                          is priced when your payment lands, so it may differ a little.
                        </p>
                      )
                    ) : estimate === "loading" ? (
                      <p>Checking the current $Polydash price…</p>
                    ) : estimate === "unavailable" ? (
                      <p>
                        We couldn&apos;t fetch the live $Polydash price. Send $Polydash and
                        we&apos;ll credit its dollar value when it lands, priced from the pool.
                      </p>
                    ) : (
                      <p>
                        About <strong>{polydashTokens?.toFixed(2)} $Polydash</strong> at the
                        current pool price (~{formatUsd(estimate.priceUsd)} each). The exact credit
                        is priced when your payment lands, so it may differ a little.
                      </p>
                    )}
                    <p>
                      To this address: <span className="mono">{treasury}</span>{" "}
                      <button
                        type="button"
                        onClick={async () => {
                          await navigator.clipboard.writeText(treasury);
                          setCopied(true);
                          setTimeout(() => setCopied(false), 2000);
                        }}
                      >
                        {copied ? "Copied" : "Copy"}
                      </button>
                    </p>
                    <p>On Robinhood Chain, to the Polyagent treasury — the same address for all three assets.</p>
                    {coinbaseDeepLink && (
                      <p>
                        On your phone?{" "}
                        <a href={coinbaseDeepLink} target="_blank" rel="noreferrer">
                          Open this page in Coinbase Wallet
                        </a>{" "}
                        and send from there.
                      </p>
                    )}
                    {asset === "polydash" && (
                      <p>
                        <a href={buyUrl} target="_blank" rel="noreferrer">
                          Buy $Polydash on Uniswap
                        </a>{" "}
                        (Robinhood Chain, ETH → $Polydash).
                      </p>
                    )}
                  </div>
                </div>
                {!done && (
                  <p className="waiting">
                    Waiting for your payment — we watch the chain and credit it automatically,
                    usually within a few minutes of it confirming.
                  </p>
                )}
              </>
            )}
          </div>
        </li>

        <li className={done ? "step step-done" : "step step-locked"} aria-current={step === 3 ? "step" : undefined}>
          <span className="step-num">{done ? "✓" : "3"}</span>
          <div>
            <h2>Done</h2>
            {done ? (
              <p>
                <strong>{dollars(creditedCents)} added.</strong> Your balance is now{" "}
                <strong>{dollars(balance.balanceCents)}</strong>. Go back to the Polyagent app to
                keep chatting.
              </p>
            ) : (
              <p>
                Your balance updates here on its own when the payment confirms — no need to paste
                anything. (ETH, USDG, and $Polydash all need 10 confirmations on Robinhood Chain.)
              </p>
            )}
          </div>
        </li>
      </ol>

      <details className="fallback" open={showFallback} onToggle={(event) => setShowFallback(event.currentTarget.open)}>
        <summary>Payment not showing?</summary>
        <p>
          If you already sent and the balance above hasn&apos;t moved after a few minutes, paste
          the transaction hash and we&apos;ll check that payment directly. Robinhood Chain only.
        </p>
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
          <button type="submit" disabled={!txHash || submitting}>
            {submitting ? "Checking…" : "Check this payment"}
          </button>
        </form>
        {submitNotice && <p className="notice">{submitNotice}</p>}
      </details>
    </div>
  );
}
