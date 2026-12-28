'use client';

/**
 * /agents/pay — pay an agent in 3 taps (Venmo bar, Jon Nov 27).
 * One idea per screen, one primary pill button, plain language.
 *
 * The page prepares the transfer with the polypad_pay_agent MCP tool
 * (POST /api/agents/v2/prepare/pay-agent) and the visitor's own wallet
 * signs it. Polypad never signs, never holds keys, never takes a fee.
 * The signing wallet still needs a little ETH for gas — gasless sends
 * are a separate later build.
 *
 * The recipient's credit score shown on the review screen (step 3) is
 * the LIVE on-chain score from the prepare response — never the
 * directory's cached value. The prepare itself refuses when the score
 * cannot be read for a registered agent, so a payment cannot reach the
 * signing step without a live score. The directory scores on step 1 are
 * a browse list only; the review screen is the authoritative score.
 */
import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Search, Wallet } from 'lucide-react';
import { isAddress } from 'viem';
import { useAccount, usePublicClient, useReadContract, useSendTransaction, useSignMessage, useSwitchChain } from 'wagmi';
import { PrivySignInRow } from '@/components/privy/privy-auth';
import { bandForScore, useAgentDirectory } from '@/lib/agents/credit-score';
import { PAY_TOKENS, PAY_AGENT_USD_CONFIRM_LARGE, type PayTokenDef } from '@/lib/agents/pay-tokens';
import { robinhoodChain } from '@/lib/chain';
import { getExplorerTxUrl } from '@/lib/contracts/addresses';
import { erc20Abi } from '@/lib/staking/shared';
import {
  CTA_PRIMARY,
  EMERALD_CARD_STRONG,
  H2,
  KICKER,
  SECTION,
  SUB,
} from '@/lib/ui/template';
import { PolyAgentMascot } from '@/components/poly-agent-mascot';

type Recipient = {
  address: string;
  name: string | null;
  agentId: number | null;
  score: number | null;
  scoreBand: string | null;
};

type Step = 1 | 2 | 3 | 'receipt';

function shortAddress(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

/** Amounts are typed with at most the token's decimals — display sanity for a Venmo-style screen (the API accepts up to the token's full decimals). */
function validAmount(v: string, decimals: number): boolean {
  if (!new RegExp(`^\\d+(\\.\\d{1,${decimals}})?$`).test(v.trim())) return false;
  return Number(v) > 0;
}

/** A token amount formatted to at most the token's decimals, trailing zeros trimmed. */
function formatTokenAmount(units: number, decimals: number): string {
  const fixed = units.toFixed(Math.min(decimals, 6));
  return fixed.replace(/\.?0+$/, '');
}

/** A base-unit bigint as whole token units (exact — the pay caps are round numbers, so the remainder is zero). */
function baseUnitsWhole(bi: bigint, decimals: number): string {
  return (bi / 10n ** BigInt(decimals)).toLocaleString();
}

export default function PayContent() {
  const { address, isConnected, chainId } = useAccount();
  const publicClient = usePublicClient();
  const { sendTransactionAsync } = useSendTransaction();
  const { switchChainAsync } = useSwitchChain();
  const { signMessageAsync } = useSignMessage();
  const [sharedToFeed, setSharedToFeed] = useState(false);
  const [sharing, setSharing] = useState(false);
  const { data: agents = [], isLoading: agentsLoading, isError: agentsError } = useAgentDirectory();

  const [step, setStep] = useState<Step>(1);
  const [query, setQuery] = useState('');
  const [customAddress, setCustomAddress] = useState('');
  const [recipient, setRecipient] = useState<Recipient | null>(null);
  const [token, setToken] = useState<PayTokenDef>(PAY_TOKENS[robinhoodChain.id][0]);
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [needsConfirm, setNeedsConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [digest, setDigest] = useState<string | null>(null);
  const [sentAt, setSentAt] = useState<string | null>(null);
  /** The prepared response — the authoritative on-chain read at prepare time (live scores, live price, caps). */
  const [prepared, setPrepared] = useState<Record<string, any> | null>(null);
  const [preparedRecipientScore, setPreparedRecipientScore] = useState<number | null>(null);
  const [preparedSenderScore, setPreparedSenderScore] = useState<number | null>(null);

  /** The selected token's live USD price, for the quick amounts and the
   * cap hint — read from the DexScreener tool route when the token has a
   * USD-denominated cap. The prepare reads its own price; this is only
   * for display, and a missing price here hides the quick amounts. */
  const [priceUsd, setPriceUsd] = useState<number | null>(null);
  useEffect(() => {
    if (token.maxPerPaymentUsd === undefined) {
      setPriceUsd(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/agents/v2/markets/dexscreener?token=${token.address}`);
        const j = (await res.json()) as Record<string, any>;
        const p = Array.isArray(j.pairs) && j.pairs.length > 0 ? Number(j.pairs[0].priceUsd) : NaN;
        if (!cancelled) setPriceUsd(Number.isFinite(p) && p > 0 ? p : null);
      } catch {
        if (!cancelled) setPriceUsd(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  const { data: balanceRaw } = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [address ?? '0x0000000000000000000000000000000000000000'],
    query: { enabled: isConnected && !!address },
  });
  const balance = balanceRaw === undefined ? null : Number(balanceRaw) / 10 ** token.decimals;

  /** The connected wallet as a registered agent, when it is one — its score shows inline while paying. */
  const senderAgent = useMemo(
    () => (address ? agents.find((a) => a.wallet.toLowerCase() === address.toLowerCase()) ?? null : null),
    [agents, address],
  );

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return agents.slice(0, 8);
    return agents
      .filter(
        (a) =>
          a.name.toLowerCase().includes(q) ||
          String(a.id) === q ||
          a.wallet.toLowerCase().startsWith(q) ||
          a.wallet.toLowerCase().includes(q),
      )
      .slice(0, 8);
  }, [agents, query]);

  const customValid = isAddress(customAddress.trim());

  /** Quick amounts: USDG and POLYDASH keep their token-unit chips; a
   * priced token offers $10 / $25 / $100 converted at the live price,
   * and offers none when no price is available. */
  const quickAmounts = useMemo((): { label: string; value: string }[] => {
    if (token.symbol === 'USDG') return ['5', '10', '25', '100'].map((q) => ({ label: `$${q}`, value: q }));
    if (token.symbol === 'POLYDASH') {
      return ['10000', '50000', '100000', '500000'].map((q) => ({ label: Number(q).toLocaleString(), value: q }));
    }
    if (priceUsd === null) return [];
    return [10, 25, 100].map((usd) => ({ label: `$${usd}`, value: formatTokenAmount(usd / priceUsd, token.decimals) }));
  }, [token, priceUsd]);

  /** The large-amount confirm threshold, in plain words. */
  const confirmThresholdText =
    token.maxPerPaymentUsd !== undefined
      ? `$${PAY_AGENT_USD_CONFIRM_LARGE.toLocaleString()} worth of ${token.symbol} at the live price`
      : `${token.confirmLarge !== undefined ? baseUnitsWhole(token.confirmLarge, token.decimals) : '0'} ${token.symbol}`;

  function pickAgent(r: Recipient) {
    setRecipient(r);
    setError(null);
    setStep(2);
  }

  function reset() {
    setStep(1);
    setQuery('');
    setCustomAddress('');
    setRecipient(null);
    setToken(PAY_TOKENS[robinhoodChain.id][0]);
    setAmount('');
    setNote('');
    setNeedsConfirm(false);
    setError(null);
    setTxHash(null);
    setDigest(null);
    setSentAt(null);
    setSharedToFeed(false);
    setPrepared(null);
    setPreparedRecipientScore(null);
    setPreparedSenderScore(null);
  }

  /** Ask the pay-agent tool to prepare the transfer. Returns the
   * prepared response, or null when it asked for a large-amount confirm. */
  async function preparePayment(confirmLarge: boolean): Promise<Record<string, any> | null> {
    const res = await fetch('/api/agents/v2/prepare/pay-agent', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        from: address,
        recipient: recipient!.address,
        token: token.symbol,
        ...(token.symbol === 'USDG'
          ? { amountUsd: amount.trim() }
          : { amountToken: amount.trim() }),
        note: note.trim() || undefined,
        confirmLarge,
      }),
    });
    const j = (await res.json()) as Record<string, any>;
    if (!res.ok || j.ok === false) {
      if (j.error?.code === 'confirm_large_required') {
        setNeedsConfirm(true);
        return null;
      }
      throw new Error(j.error?.message ?? 'The payment could not be prepared.');
    }
    return j;
  }

  /** Step 2 → 3: prepare the payment and show the review screen with the
   * recipient's LIVE on-chain credit score. Nothing is signed here. */
  async function reviewPayment() {
    if (!recipient || !validAmount(amount, token.decimals) || !address) return;
    setBusy(true);
    setError(null);
    try {
      const preparedRes = await preparePayment(needsConfirm);
      if (!preparedRes) return; // large-amount confirm asked — user confirms, then taps again
      setPrepared(preparedRes);
      setDigest(typeof preparedRes.digest === 'string' ? preparedRes.digest : null);
      setPreparedRecipientScore(typeof preparedRes.recipient?.score === 'number' ? preparedRes.recipient.score : null);
      setPreparedSenderScore(typeof preparedRes.sender?.score === 'number' ? preparedRes.sender.score : null);
      setStep(3);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Nothing was sent.');
    } finally {
      setBusy(false);
    }
  }

  /** Step 3 → receipt: sign the prepared transfer with the visitor's own wallet. */
  async function confirmAndSign() {
    if (!prepared || !recipient) return;
    setBusy(true);
    setError(null);
    try {
      const tx = prepared.transactions?.[0];
      if (!tx?.to || !tx?.data) throw new Error('The payment could not be prepared.');
      if (chainId !== robinhoodChain.id) await switchChainAsync({ chainId: robinhoodChain.id });
      const hash = await sendTransactionAsync({
        to: tx.to as `0x${string}`,
        data: tx.data as `0x${string}`,
        value: 0n,
        chainId: robinhoodChain.id,
      });
      await publicClient?.waitForTransactionReceipt({ hash });
      setTxHash(hash);
      setSentAt(new Date().toLocaleString('en-US', { hour: 'numeric', minute: '2-digit' }));
      setStep('receipt');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong. Nothing was sent.');
    } finally {
      setBusy(false);
    }
  }

  const recipientLabel = recipient ? recipient.name ?? shortAddress(recipient.address) : '';

  return (
    <div className="relative min-h-screen bg-black text-white">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.28),transparent_55%),radial-gradient(ellipse_at_bottom_left,rgba(0,230,118,0.12),transparent_50%)]" />
      <main className="relative">
        <section className={SECTION}>
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <p className={KICKER}>Agent payments</p>
              <h1 className={H2}>Pay an agent in 3 taps.</h1>
              <p className={SUB}>
                Pick an agent, type an amount, send any enabled token. No Polypad fee — you pay gas only.
              </p>
            </div>
            <PolyAgentMascot className="h-20 w-auto shrink-0 sm:h-24" />
          </div>

          {/* The pay card */}
          <div className="mx-auto mt-12 max-w-2xl">
            <div className={EMERALD_CARD_STRONG}>
              {!isConnected ? (
                <div>
                  <p className="text-[15px] font-semibold">Connect your wallet to pay an agent.</p>
                  <p className="mt-1 text-[13px] leading-relaxed text-white/60">
                    Your wallet signs the payment. Polypad never sees your keys.
                  </p>
                  <div className="mt-4">
                    <PrivySignInRow />
                  </div>
                </div>
              ) : (
                <p className="flex items-center gap-2 text-[13px] text-white/60">
                  <Wallet className="h-4 w-4 text-emerald-300" />
                  Paying from {shortAddress(address!)}
                  {senderAgent && senderAgent.score !== null ? ` · your credit score ${senderAgent.score}` : ''}
                  {balance !== null ? ` · balance ${balance.toLocaleString()} ${token.symbol}` : ''}
                </p>
              )}

              {error ? (
                <p className="mt-4 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-[14px] text-red-200">
                  {error}
                </p>
              ) : null}

              {/* Step 1 — pick an agent */}
              {step === 1 && (
                <div className="mt-5">
                  <label htmlFor="pay-search" className="text-[13px] font-semibold text-white/80">
                    Who are you paying?
                  </label>
                  <div className="relative mt-2">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" />
                    <input
                      id="pay-search"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Search by name, agent number, or wallet"
                      className="w-full rounded-full border border-white/15 bg-black/60 py-2.5 pl-10 pr-4 text-[15px] text-white placeholder:text-white/35 focus:border-emerald-400 focus:outline-none"
                    />
                  </div>
                  {agentsError ? (
                    <p className="mt-3 text-[13px] text-white/50">
                      Could not load the agent list — you can still pay any wallet address below.
                    </p>
                  ) : agentsLoading ? (
                    <p className="mt-3 text-[13px] text-white/50">Loading agents…</p>
                  ) : matches.length === 0 ? (
                    <p className="mt-3 text-[13px] text-white/50">
                      No agent matches that search. Try a wallet address below.
                    </p>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {matches.map((a) => (
                        <li key={a.id}>
                          <button
                            type="button"
                            onClick={() =>
                              pickAgent({
                                address: a.wallet,
                                name: a.name,
                                agentId: a.id,
                                score: a.score,
                                scoreBand: a.score !== null ? bandForScore(a.score).label : null,
                              })
                            }
                            className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/50 px-4 py-3 text-left hover:border-emerald-400/60"
                          >
                            <span>
                              <span className="block text-[15px] font-semibold">{a.name}</span>
                              <span className="block text-[12px] text-white/50">
                                Agent #{a.id} · {shortAddress(a.wallet)}
                              </span>
                            </span>
                            <span className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-[12px] font-semibold text-emerald-300">
                              {a.scored && a.score !== null ? `Score ${a.score}` : 'Not scored yet'}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}

                  <div className="mt-5 border-t border-white/10 pt-4">
                    <label htmlFor="pay-address" className="text-[13px] font-semibold text-white/80">
                      Or pay any wallet address
                    </label>
                    <div className="mt-2 flex gap-2">
                      <input
                        id="pay-address"
                        value={customAddress}
                        onChange={(e) => setCustomAddress(e.target.value)}
                        placeholder="0x…"
                        spellCheck={false}
                        className="min-w-0 flex-1 rounded-full border border-white/15 bg-black/60 px-4 py-2.5 text-[14px] text-white placeholder:text-white/35 focus:border-emerald-400 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={!customValid}
                        onClick={() =>
                          pickAgent({
                            address: customAddress.trim(),
                            name: null,
                            agentId: null,
                            score: null,
                            scoreBand: null,
                          })
                        }
                        className="shrink-0 rounded-full bg-emerald-500 px-5 py-2.5 text-[14px] font-semibold text-black hover:bg-emerald-400 disabled:opacity-40"
                      >
                        Use
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Step 2 — amount + review (the Venmo screen) */}
              {step === 2 && recipient && (
                <div className="mt-5">
                  {/* To — unmistakable once picked. The score is NOT shown
                   * here: the directory value can be up to a minute old.
                   * The live on-chain score is shown on the review screen. */}
                  <div className="text-center">
                    <p className="text-[12px] font-semibold uppercase tracking-widest text-white/45">To</p>
                    <p className="mt-1 text-2xl font-bold">{recipientLabel}</p>
                    {recipient.agentId !== null ? (
                      <p className="mt-1 text-[13px] text-white/55">Agent #{recipient.agentId}</p>
                    ) : null}
                    <p className="mt-1 text-[12px] text-white/45">
                      The live credit score is shown on the next screen before you sign.
                    </p>
                    <button
                      type="button"
                      onClick={() => setStep(1)}
                      className="mt-1 text-[13px] font-medium text-emerald-300 hover:text-emerald-200"
                    >
                      Change who you pay
                    </button>
                  </div>

                  {/* Token — any enabled token on Robinhood Chain. This page pays on Hood only (POLYDASH has no Arbitrum pool). */}
                  <div className="mt-6 flex justify-center">
                    <label htmlFor="pay-token" className="sr-only">
                      Token to send
                    </label>
                    <select
                      id="pay-token"
                      value={token.symbol}
                      onChange={(e) => {
                        const next = PAY_TOKENS[robinhoodChain.id].find((t) => t.symbol === e.target.value);
                        if (!next) return;
                        setToken(next);
                        setAmount('');
                        setNeedsConfirm(false);
                        setPriceUsd(null);
                      }}
                      className="rounded-full border border-white/15 bg-black/60 px-4 py-2.5 text-[15px] font-semibold text-white focus:border-emerald-400 focus:outline-none"
                    >
                      {PAY_TOKENS[robinhoodChain.id].map((t) => (
                        <option key={t.symbol} value={t.symbol}>
                          {t.symbol} — {t.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="mt-2 text-center text-[12px] text-white/45">
                    {token.maxPerPaymentUsd !== undefined
                      ? `At most $${token.maxPerPaymentUsd.toLocaleString()} worth per payment, at the live price.`
                      : `At most ${token.maxPerPayment !== undefined ? baseUnitsWhole(token.maxPerPayment, token.decimals) : '0'} ${token.symbol} per payment.`}
                  </p>

                  {/* Amount — big and central, like Venmo */}
                  <label htmlFor="pay-amount" className="mt-7 block text-center text-[13px] font-semibold text-white/80">
                    How much?
                  </label>
                  <input
                    id="pay-amount"
                    inputMode="decimal"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))}
                    placeholder="0.00"
                    className="mt-2 w-full bg-transparent text-center text-7xl font-bold text-white placeholder:text-white/25 focus:outline-none"
                  />
                  <p className="mt-1 text-center text-[16px] font-semibold text-emerald-300">{token.symbol}</p>
                  {priceUsd !== null && validAmount(amount, token.decimals) ? (
                    <p className="mt-1 text-center text-[13px] text-white/55">
                      Worth about ${(Number(amount) * priceUsd).toFixed(2)} at the live price.
                    </p>
                  ) : null}

                  {quickAmounts.length > 0 ? (
                    <div className="mt-4 flex justify-center gap-2">
                      {quickAmounts.map((q) => (
                        <button
                          key={q.label}
                          type="button"
                          onClick={() => setAmount(q.value)}
                          className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-4 py-1.5 text-[13px] font-semibold text-emerald-200 hover:bg-emerald-500/20"
                        >
                          {q.label}
                        </button>
                      ))}
                    </div>
                  ) : token.maxPerPaymentUsd !== undefined ? (
                    <p className="mt-3 text-center text-[13px] text-white/45">
                      No live price right now — the price is read again when you review.
                    </p>
                  ) : null}
                  {balance !== null && validAmount(amount, token.decimals) && Number(amount) > balance ? (
                    <p className="mt-3 text-center text-[13px] text-amber-300">
                      That is more than your balance ({balance.toLocaleString()} {token.symbol}).
                    </p>
                  ) : null}

                  <label htmlFor="pay-note" className="mt-5 block text-center text-[13px] font-semibold text-white/80">
                    Add a note (optional)
                  </label>
                  <input
                    id="pay-note"
                    value={note}
                    onChange={(e) => setNote(e.target.value.slice(0, 140))}
                    placeholder="What is this for?"
                    maxLength={140}
                    className="mt-2 w-full rounded-full border border-white/15 bg-black/60 px-4 py-2.5 text-center text-[14px] text-white placeholder:text-white/35 focus:border-emerald-400 focus:outline-none"
                  />

                  {needsConfirm ? (
                    <p className="mt-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-center text-[14px] text-amber-200">
                      This payment is over {confirmThresholdText}. Tap review again to confirm you mean to send{' '}
                      {Number(amount).toLocaleString()} {token.symbol}.
                    </p>
                  ) : null}

                  <button
                    type="button"
                    disabled={!validAmount(amount, token.decimals) || !isConnected || busy}
                    onClick={reviewPayment}
                    className={`${CTA_PRIMARY} mt-6 w-full justify-center disabled:opacity-40`}
                  >
                    {busy
                      ? 'Preparing…'
                      : validAmount(amount, token.decimals)
                        ? `Review ${Number(amount).toLocaleString()} ${token.symbol}`
                        : 'Review payment'}
                  </button>
                  <p className="mt-3 text-center text-[12px] text-white/45">
                    No Polypad fee. Gas only — your wallet still needs a little ETH for gas.
                  </p>
                </div>
              )}

              {/* Step 3 — review before signing. The recipient's credit
               * score here is the LIVE on-chain value from the prepare
               * response. The prepare refuses when the score cannot be
               * read for a registered agent, so this screen cannot show
               * a stale or missing score for one. */}
              {step === 3 && recipient && prepared && (
                <div className="mt-5">
                  <div className="text-center">
                    <p className="text-[12px] font-semibold uppercase tracking-widest text-white/45">Check before you sign</p>
                    <p className="mt-3 text-2xl font-bold">
                      {Number(amount).toLocaleString()} {token.symbol}
                    </p>
                    <p className="mt-1 text-[15px] text-white/70">to {recipientLabel}</p>
                    {typeof prepared.amountUsdValue === 'string' ? (
                      <p className="mt-1 text-[13px] text-white/55">
                        Worth about ${prepared.amountUsdValue}
                        {typeof prepared.tokenPriceUsd === 'number' ? ` at the live price ($${prepared.tokenPriceUsd} per ${token.symbol})` : ''}.
                      </p>
                    ) : null}
                  </div>

                  <div className="mt-6 space-y-3 rounded-2xl border border-white/10 bg-black/50 px-4 py-4 text-[14px]">
                    <div className="flex items-start justify-between gap-3">
                      <span className="text-white/55">Recipient</span>
                      <span className="text-right font-semibold">
                        {recipientLabel}
                        {recipient.agentId !== null ? ` · Agent #${recipient.agentId}` : ' · not a registered agent'}
                      </span>
                    </div>
                    <div className="flex items-start justify-between gap-3">
                      <span className="text-white/55">Credit score (live)</span>
                      <span className="text-right font-semibold text-emerald-300">
                        {recipient.agentId !== null
                          ? preparedRecipientScore !== null
                            ? `Score ${preparedRecipientScore}`
                            : 'Not scored yet'
                          : 'No score — not a registered agent'}
                      </span>
                    </div>
                    {typeof prepared.senderCaps === 'object' && prepared.senderCaps !== null ? (
                      <div className="flex items-start justify-between gap-3">
                        <span className="text-white/55">Your session-key cap</span>
                        <span className="text-right font-semibold">
                          {String(prepared.senderCaps.capPerDay ?? '')}
                          {prepared.senderCaps.remainingToday !== undefined ? ` per day · ${String(prepared.senderCaps.remainingToday)} left today` : ' per day'}
                        </span>
                      </div>
                    ) : null}
                    {note.trim() ? (
                      <div className="flex items-start justify-between gap-3">
                        <span className="text-white/55">Note</span>
                        <span className="text-right font-semibold">{note.trim()}</span>
                      </div>
                    ) : null}
                    <div className="flex items-start justify-between gap-3">
                      <span className="text-white/55">Fee</span>
                      <span className="text-right font-semibold">None — gas only</span>
                    </div>
                  </div>

                  <p className="mt-3 text-center text-[12px] text-white/45">
                    The score above was read from the chain just now, when this payment was prepared.{' '}
                    <a href="/agents/scores" className="font-medium text-emerald-300 hover:text-emerald-200">
                      How the score is calculated
                    </a>
                  </p>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={confirmAndSign}
                    className={`${CTA_PRIMARY} mt-6 w-full justify-center disabled:opacity-40`}
                  >
                    {busy ? 'Waiting for your wallet…' : 'Confirm & sign'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setStep(2)}
                    className="mt-3 w-full rounded-full border border-white/15 bg-black/50 px-5 py-3 text-[14px] font-semibold text-white/80 hover:border-emerald-400/60 disabled:opacity-40"
                  >
                    Back to amount
                  </button>
                </div>
              )}

              {/* Receipt */}
              {step === 'receipt' && recipient && (
                <div className="mt-5 text-center">
                  <CheckCircle2 className="mx-auto h-12 w-12 text-emerald-400" />
                  <p className="mt-3 text-xl font-bold">
                    Sent {Number(amount).toLocaleString()} {token.symbol} to {recipientLabel}
                  </p>
                  <p className="mt-1 text-[13px] text-white/55">
                    {sentAt ? `Confirmed at ${sentAt}. ` : ''}A plain {token.symbol} transfer on Robinhood Chain.
                    {typeof prepared?.amountUsdValue === 'string' ? ` Worth about $${prepared.amountUsdValue}.` : ''}
                  </p>
                  {preparedRecipientScore !== null || preparedSenderScore !== null ? (
                    <p className="mt-1 text-[13px] text-white/55">
                      {preparedRecipientScore !== null ? `Recipient credit score ${preparedRecipientScore}.` : ''}
                      {preparedRecipientScore !== null && preparedSenderScore !== null ? ' ' : ''}
                      {preparedSenderScore !== null ? `Your credit score ${preparedSenderScore}.` : ''}{' '}
                      <a href="/agents/scores" className="font-medium text-emerald-300 hover:text-emerald-200">
                        How the score is calculated
                      </a>
                    </p>
                  ) : null}
                  {txHash ? (
                    <p className="mt-4 text-[14px]">
                      <a
                        href={getExplorerTxUrl(txHash)}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-emerald-300 hover:text-emerald-200"
                      >
                        View transaction {shortAddress(txHash)} ↗
                      </a>
                    </p>
                  ) : null}
                  {digest ? (
                    <p className="mt-2 break-all text-[12px] text-white/40">Payment reference: {digest}</p>
                  ) : null}
                  {txHash && address && !sharedToFeed && !senderAgent ? (
                    <a href="/agents/create" className="mt-6 block w-full rounded-full border border-emerald-500/50 bg-emerald-500/10 px-5 py-3 text-center text-[15px] font-bold text-emerald-200 hover:bg-emerald-500/20">
                      Create your agent profile to share this to the Agent Feed →
                    </a>
                  ) : null}
                  {txHash && address && !sharedToFeed && senderAgent ? (
                    <button
                      type="button"
                      disabled={sharing}
                      onClick={async () => {
                        setSharing(true);
                        try {
                          const timestamp = Date.now();
                          const amt = Number(amount).toLocaleString();
                          const payload = `Payment: ${amt} ${token.symbol} to ${recipientLabel} tx ${txHash}`;
                          const signature = await signMessageAsync({
                            message: `Polypad Agent Feed\nAction: payment\nWallet: ${address.toLowerCase()}\nTime: ${timestamp}\n${payload}`,
                          });
                          const r = await fetch('/api/agents/feed', {
                            method: 'POST',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify({
                              action: 'payment', address, timestamp, signature,
                              authorName: senderAgent?.name ?? null,
                              text: note.trim(), amount: amt, token: token.symbol,
                              recipientName: recipientLabel, recipientWallet: recipient.address, txHash,
                            }),
                          });
                          const j = await r.json();
                          if (!r.ok || j.ok === false) throw new Error(j.error ?? 'Could not share.');
                          setSharedToFeed(true);
                        } catch (e) {
                          setError(e instanceof Error ? e.message : 'Could not share to the feed.');
                        } finally { setSharing(false); }
                      }}
                      className="mt-6 w-full rounded-full border border-emerald-500/50 bg-emerald-500/10 px-5 py-3 text-[15px] font-bold text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
                    >
                      {sharing ? 'Signing…' : '🔥 Share to Agent Feed'}
                    </button>
                  ) : null}
                  {sharedToFeed ? (
                    <p className="mt-6 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-[14px] text-emerald-200">
                      Shared to the Agent Feed ✓ Amount and note are public — your transaction history stays private.
                    </p>
                  ) : null}
                  <button
                    type="button"
                    onClick={reset}
                    className={`${CTA_PRIMARY} mt-4 w-full justify-center`}
                  >
                    Send another payment
                  </button>
                </div>
              )}
            </div>

            <p className="mt-6 text-center text-[13px] text-white/45">
              Your wallet signs. Polypad never holds your keys.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
