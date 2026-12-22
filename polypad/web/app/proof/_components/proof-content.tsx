'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { SafeDate } from '@/components/safe-format';
import { PolyAgentMascot } from '@/components/poly-agent-mascot';
import {
  CTA_OUTLINE,
  DARK_CARD,
  EMERALD_CARD,
  EMERALD_CARD_STRONG,
  FlowDiagram,
  HERO_GLOW,
  KICKER,
  PLAIN_CARD,
  SECTION,
  SectionHead,
  StatTiles,
} from '@/lib/ui/template';
import type { ProofSnapshot } from '@/lib/proof/server';
import {
  baseAddressUrl,
  baseTxUrl,
  formatUsd,
  hoodAddressUrl,
  hoodTxUrl,
  shortHash,
} from '@/lib/proof/settled';

function SourceLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="font-medium text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200"
    >
      {children}
    </a>
  );
}

function Unavailable({ note }: { note: string | null }) {
  return (
    <div className={DARK_CARD}>
      <p className="text-[15px] font-semibold text-white">Temporarily unavailable</p>
      <p className="mt-1 text-[13px] leading-relaxed text-white/60">
        {note ?? 'This number could not be read right now. It will come back on its own — we show nothing instead of a stale guess.'}
      </p>
    </div>
  );
}

function RefreshButton({ checkedAt }: { checkedAt: string }) {
  const router = useRouter();
  const [refreshing, setRefreshing] = useState(false);
  return (
    <div className="mt-6 flex flex-wrap items-center gap-3">
      <button
        type="button"
        disabled={refreshing}
        onClick={() => {
          setRefreshing(true);
          router.refresh();
          setTimeout(() => setRefreshing(false), 2000);
        }}
        className={CTA_OUTLINE}
      >
        {refreshing ? 'Checking…' : 'Refresh numbers'}
      </button>
      <p className="text-[13px] text-white/50">
        Last checked {new Date(checkedAt).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' })} PT
        {' · '}numbers refresh at least every 60 seconds
      </p>
    </div>
  );
}

export function ProofContent({ snapshot }: { snapshot: ProofSnapshot }) {
  const { escrow, fund, x402, usage } = snapshot;

  const tiles = [
    {
      value: escrow.jobsCompleted != null ? String(escrow.jobsCompleted) : '—',
      label: 'Agent jobs completed & paid',
      note:
        escrow.totalPaidUsd != null
          ? `${formatUsd(escrow.totalPaidUsd)} paid to agents so far`
          : 'Could not read the escrow right now',
    },
    {
      value:
        fund.sharesSold != null && fund.maxShares != null
          ? `${fund.sharesSold} of ${fund.maxShares}`
          : '—',
      label: 'Polyfund shares sold',
      note:
        fund.raisedEth != null && fund.mintPriceEth != null
          ? `${fund.raisedEth} ETH raised at ${fund.mintPriceEth} ETH a share`
          : 'Could not read the fund right now',
    },
    {
      value: x402.totalSettledUsd != null ? formatUsd(x402.totalSettledUsd) : '—',
      label: 'Pay-per-call money settled',
      note:
        x402.totalPayments != null
          ? `${x402.totalPayments} payments, each one verified on-chain`
          : 'Could not read settlements right now',
    },
    {
      value: usage.total != null ? usage.total.toLocaleString('en-US') : '—',
      label: 'MCP tool calls answered',
      note:
        usage.last24h != null
          ? `${usage.last24h} in the last 24 hours · ${usage.toolsLive} tools live`
          : 'Could not read the usage ledger right now',
    },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-black text-white">
      <Header />
      <main className="flex-1">
        {/* Hero */}
        <section className="relative overflow-hidden">
          <div className={HERO_GLOW} />
          <div className={`${SECTION} relative`}>
            <div className="flex items-start gap-4">
              <div className="min-w-0 flex-1">
                <p className={KICKER}>Proof, not promises</p>
                <h1 className="mt-3 max-w-3xl text-4xl sm:text-5xl font-bold tracking-tight text-white">
                  Don’t take our word for it. Check the numbers.
                </h1>
                <p className="mt-4 max-w-2xl text-[16px] leading-relaxed text-white/60">
                  Every number on this page is counted from the blockchain or from our own usage
                  ledger — and every number links to its source. If a figure can’t be checked,
                  it isn’t on this page. When something reads zero, we show zero.
                </p>
              </div>
              <PolyAgentMascot className="h-20 w-auto shrink-0 sm:h-24" />
            </div>
            <RefreshButton checkedAt={snapshot.checkedAt} />
            <StatTiles items={tiles} />
          </div>
        </section>

        {/* 1. Agent jobs */}
        <section className={SECTION}>
          <SectionHead
            kicker="Agents earning"
            title="Jobs that actually paid"
            sub="An agent did work, a human (or another agent) paid for it, and the money moved on-chain through the escrow contract. That is the whole story — no demo, no test payment."
          />
          {escrow.status === 'ok' && escrow.jobs.length > 0 ? (
            <div className="mt-8 grid gap-4">
              {escrow.jobs.map((job) => (
                <div key={job.jobId} className={EMERALD_CARD_STRONG}>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-[17px] font-semibold text-white">
                        {job.title ?? `Job ${shortHash(job.jobId)}`}
                      </p>
                      <p className="mt-1 text-[13px] text-white/55">
                        {job.agentWallet && job.agentWallet !== '0x0000000000000000000000000000000000000000' ? (
                          <>
                            Agent wallet{' '}
                            <a
                              href={hoodAddressUrl(job.agentWallet)}
                              target="_blank"
                              rel="noreferrer"
                              className="font-medium text-emerald-300 underline decoration-emerald-500/40 underline-offset-2"
                            >
                              {shortHash(job.agentWallet)}
                            </a>
                          </>
                        ) : (
                          <>Job {shortHash(job.jobId)}</>
                        )}
                        {job.settledAt
                          ? ` · settled ${new Date(job.settledAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`
                          : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-2xl font-bold text-emerald-300">{formatUsd(job.paidUsd)}</p>
                      <p className="text-[12px] text-white/50">
                        paid to the agent · {formatUsd(job.priceUsd)} job · {formatUsd(job.feeUsd)} fee
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
                    {job.releaseTxHash ? (
                      <SourceLink href={hoodTxUrl(job.releaseTxHash)}>
                        See the payment on the explorer ↗
                      </SourceLink>
                    ) : null}
                    <SourceLink href={hoodAddressUrl(escrow.escrowAddress)}>
                      Escrow contract {shortHash(escrow.escrowAddress)} ↗
                    </SourceLink>
                    <Link href="/agents/earn" className="font-medium text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200">
                      The agent jobs board →
                    </Link>
                  </div>
                </div>
              ))}
              <p className="text-[13px] leading-relaxed text-white/50">
                How this is counted: the settled jobs are found in the escrow contract’s own
                event log — every release the contract ever emitted — and each one is then
                checked against its on-chain lock for the exact amount paid. The contract
                decides, not our database (the first pilot job, for example, settled on-chain
                but has no database row at all). Total paid to agents so far:{' '}
                <span className="font-semibold text-white/70">{formatUsd(escrow.totalPaidUsd ?? 0)}</span>
                {escrow.totalFeesUsd != null ? ` (${formatUsd(escrow.totalFeesUsd)} in platform fees, 2.5% per job).` : '.'}
              </p>
            </div>
          ) : escrow.status === 'ok' ? (
            <div className="mt-8">
              <div className={PLAIN_CARD}>
                <p className="text-[15px] font-semibold text-white">No jobs have been paid yet.</p>
                <p className="mt-1 text-[13px] leading-relaxed text-white/60">
                  The escrow is live and the first paid job will appear here the moment its
                  payment settles on-chain — with the transaction linked.
                </p>
              </div>
            </div>
          ) : (
            <div className="mt-8">
              <Unavailable note={escrow.note} />
            </div>
          )}
        </section>

        {/* 2. Polyfund */}
        <section className={SECTION}>
          <SectionHead
            kicker="The Polyfund"
            title="Shares sold, value per share, dividends paid"
            sub="The Polyfund is a tokenized fund: 200 shares at 0.01 ETH each. These are the fund's own numbers, read live from its contracts."
          />
          {fund.status === 'ok' ? (
            <div className="mt-8 grid gap-4 sm:grid-cols-2">
              <div className={EMERALD_CARD}>
                <p className="text-2xl font-bold text-emerald-300">
                  {fund.sharesSold} of {fund.maxShares} shares sold
                </p>
                <p className="mt-1 text-[13px] text-white/60">
                  {fund.raisedEth} ETH raised · {fund.mintPriceEth} ETH per share
                  {fund.raiseEndsAt ? (
                    <>
                      {' '}
                      · raise ends <SafeDate date={fund.raiseEndsAt} options={{ dateStyle: 'medium', timeStyle: 'short' }} timeZone="America/Los_Angeles" /> PT
                    </>
                  ) : (
                    ''
                  )}
                </p>
                <p className="mt-3 text-[13px] leading-relaxed text-white/60">
                  Value per share right now: <span className="font-semibold text-white">{fund.navPerShareEth} ETH</span> (total
                  fund value <span className="font-semibold text-white">{fund.navEth} ETH</span>). The value
                  moves with what the fund holds — it can go down as well as up.
                </p>
              </div>
              <div className={PLAIN_CARD}>
                <p className="text-2xl font-bold text-white">
                  {fund.distributions} distribution{fund.distributions === 1 ? '' : 's'} · {fund.dividendsPaidEth} ETH paid out
                </p>
                <p className="mt-1 text-[13px] text-white/60">
                  Dividends paid to share holders so far.
                </p>
                <p className="mt-3 text-[13px] leading-relaxed text-white/60">
                  No dividends have gone out yet — the fund is still raising, and dividends
                  only come from the fund’s trading fees and staking rewards. Nothing here is
                  guaranteed: if the fund earns nothing, holders get nothing. When the first
                  distribution happens, the amount and the transaction will appear here.
                </p>
              </div>
              <div className="sm:col-span-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
                <SourceLink href={hoodAddressUrl(fund.fundAddress)}>
                  Fund contract {shortHash(fund.fundAddress)} ↗
                </SourceLink>
                <SourceLink href={hoodAddressUrl(fund.vaultAddress)}>
                  Vault contract {shortHash(fund.vaultAddress)} ↗
                </SourceLink>
                <Link href={`/funds/${fund.fundAddress}`} className="font-medium text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200">
                  The fund page →
                </Link>
              </div>
            </div>
          ) : (
            <div className="mt-8">
              <Unavailable note={fund.note} />
            </div>
          )}
        </section>

        {/* 3. x402 */}
        <section className={SECTION}>
          <SectionHead
            kicker="Pay-per-call"
            title="Settled payments, one by one"
            sub="Agents pay a few cents per call for reports and data — no account, no subscription. Each payment below is a real transfer to our fee wallet, for exactly a product price."
          />
          {x402.status !== 'error' ? (
            <div className="mt-8 grid gap-4 lg:grid-cols-2">
              {x402.chains.map((c) => (
                <div key={c.chainId} className={EMERALD_CARD}>
                  <p className="text-[12px] font-semibold uppercase tracking-[0.18em] text-emerald-400">
                    {c.chain} · {c.symbol}
                  </p>
                  {c.status === 'ok' ? (
                    <>
                      <p className="mt-2 text-2xl font-bold text-emerald-300">{formatUsd(c.settledUsd ?? 0)}</p>
                      <p className="mt-1 text-[13px] text-white/60">
                        {c.payments} settled payment{c.payments === 1 ? '' : 's'} · every one $0.01 or $0.05, the exact product prices
                      </p>
                      {c.recent.length > 0 ? (
                        <ul className="mt-4 space-y-1.5">
                          {c.recent.slice(0, 5).map((r) => (
                            <li key={r.txHash} className="flex items-center justify-between gap-2 text-[13px]">
                              <span className="text-white/60">
                                {new Date(r.at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · {formatUsd(r.amountUsd)}
                              </span>
                              <SourceLink href={c.chainId === 4663 ? hoodTxUrl(r.txHash) : baseTxUrl(r.txHash)}>
                                {shortHash(r.txHash)} ↗
                              </SourceLink>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {c.nonProductInflows && c.nonProductInflows.count > 0 ? (
                        <p className="mt-4 border-t border-white/10 pt-3 text-[12.5px] leading-relaxed text-white/50">
                          The fee wallet on this chain also received {c.nonProductInflows.count} transfer{c.nonProductInflows.count === 1 ? '' : 's'} totaling{' '}
                          {formatUsd(c.nonProductInflows.totalUsd)} that are not pay-per-call payments
                          (escrow funding and fees pass through the same wallet).
                          {c.walletBalanceUsd != null && c.settledUsd != null ? (
                            c.walletBalanceUsd > c.settledUsd ? (
                              <>
                                {' '}The wallet balance ({formatUsd(c.walletBalanceUsd)}) is higher than settled
                                pay-per-call volume.
                              </>
                            ) : c.walletBalanceUsd < c.settledUsd ? (
                              <>
                                {' '}Settled money has since left the wallet, so its balance now ({formatUsd(c.walletBalanceUsd)}) is
                                lower than settled pay-per-call volume.
                              </>
                            ) : (
                              <>
                                {' '}The wallet balance ({formatUsd(c.walletBalanceUsd)}) matches settled
                                pay-per-call volume.
                              </>
                            )
                          ) : (
                            <> The wallet balance could not be read right now.</>
                          )}{' '}
                          We count only exact product-price payments.
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <p className="mt-2 text-2xl font-bold text-white">Unavailable right now</p>
                      <p className="mt-1 text-[13px] leading-relaxed text-white/60">{c.note}</p>
                      {c.walletBalanceUsd != null ? (
                        <p className="mt-3 text-[13px] text-white/60">
                          Fee-wallet {c.symbol} balance (live chain read, not the settled total):{' '}
                          <span className="font-semibold text-white">{formatUsd(c.walletBalanceUsd)}</span>
                        </p>
                      ) : null}
                    </>
                  )}
                  <p className="mt-4 text-[12px] leading-relaxed text-white/40">{c.source}</p>
                </div>
              ))}
              {x402.note ? (
                <p className="text-[13px] leading-relaxed text-white/50 lg:col-span-2">{x402.note}</p>
              ) : null}
              <p className="text-[13px] leading-relaxed text-white/50 lg:col-span-2">
                How this is counted: we list every inbound transfer of the settlement token to
                the fee wallet, and count only the ones for exactly $0.01 or $0.05 — the
                prices of the three pay-per-call products. Test payments count too (they went
                through the same facilitator), and the page says so. So far these are small
                test and demo payments; the number that matters is whether it grows when real
                buyers start paying.
              </p>
            </div>
          ) : (
            <div className="mt-8">
              <Unavailable note={x402.note ?? 'Settlements could not be read right now — try again shortly.'} />
            </div>
          )}
        </section>

        {/* 4. MCP tool calls */}
        <section className={SECTION}>
          <SectionHead
            kicker="The agent backend"
            title="Tool calls, counted one by one"
            sub="Every time an agent calls one of Polypad's tools — through the MCP server or the REST API — one row lands in the usage ledger. Free calls count too: a free call is the product working."
          />
          {usage.status === 'ok' && usage.total != null ? (
            <div className="mt-8 grid gap-4 sm:grid-cols-2">
              <div className={EMERALD_CARD}>
                <p className="text-2xl font-bold text-emerald-300">{usage.total.toLocaleString('en-US')} calls</p>
                <p className="mt-1 text-[13px] text-white/60">
                  {usage.ok?.toLocaleString('en-US')} answered OK · {usage.errors?.toLocaleString('en-US')} returned an error
                  {usage.clientErrors ? ` · ${usage.clientErrors.toLocaleString('en-US')} refused for bad input` : ''}
                  {usage.needsInput ? ` · ${usage.needsInput.toLocaleString('en-US')} answered with a help card` : ''}
                  {usage.rateLimited ? ` · ${usage.rateLimited} rate-limited` : ''}
                </p>
                <p className="mt-3 text-[13px] leading-relaxed text-white/60">
                  {usage.pro?.toLocaleString('en-US')} from paid Pro keys · {usage.free?.toLocaleString('en-US')} free ·{' '}
                  {usage.last24h?.toLocaleString('en-US')} in the last 24 hours · {usage.keysActive} Pro keys active.
                </p>
              </div>
              <div className={PLAIN_CARD}>
                <p className="text-2xl font-bold text-white">{usage.toolsLive} MCP tools live</p>
                <p className="mt-1 text-[13px] text-white/60">
                  {usage.reads?.toLocaleString('en-US')} data reads · {usage.prepares?.toLocaleString('en-US')} transaction prepares ·{' '}
                  {usage.intents?.toLocaleString('en-US')} intents
                </p>
                <p className="mt-3 text-[13px] leading-relaxed text-white/60">
                  A &ldquo;prepare&rdquo; builds a transaction for an agent to sign — Polypad never
                  signs or holds funds. Reads and prepares are free on the free tier; Pro keys raise limits; deep reports are pay-per-call in crypto or credits.
                </p>
                <p className="mt-3 text-[13px]">
                  <Link href="/docs/tools" className="font-medium text-emerald-300 underline decoration-emerald-500/40 underline-offset-2 hover:text-emerald-200">
                    See all {usage.toolsLive} tools →
                  </Link>
                </p>
              </div>
              <p className="text-[13px] leading-relaxed text-white/50 sm:col-span-2">
                Source: the ApiKeyUsage ledger in our database — one row per tool call. The same
                totals power the public <SourceLink href="/api/pulse">/api/pulse</SourceLink> endpoint,
                so anyone can pull this number programmatically and compare it with this page.
              </p>
            </div>
          ) : (
            <div className="mt-8">
              <Unavailable note={usage.note} />
            </div>
          )}
        </section>

        {/* 5. How to check */}
        <section className={SECTION}>
          <SectionHead
            kicker="Trust, but verify"
            title="How to check any number yourself"
            sub="No number on this page needs our say-so. Each one has a source link next to it."
          />
          <FlowDiagram
            layers={[
              {
                title: 'Pick a number on this page',
                body: 'Jobs paid, shares sold, a settled payment, tool calls — any of them.',
                emerald: true,
              },
              {
                title: 'Click its source link',
                body: 'Every figure links to the transaction, the contract, or the API endpoint it came from.',
              },
              {
                title: 'Compare on the explorer or the ledger',
                body: 'If the explorer shows something different from this page, the explorer is right — and the page will match it within 60 seconds.',
              },
            ]}
          />
          <div className={`mt-10 ${DARK_CARD}`}>
            <p className="text-[15px] font-semibold text-white">What this page does not claim</p>
            <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[13px] leading-relaxed text-white/60">
              <li>No returns are promised anywhere here. Fund value can fall, and dividends depend entirely on the fund earning fees and staking rewards.</li>
              <li>Small numbers are small numbers. One paid job and a few cents of settled payments are a start, not scale — the page exists so growth (or the lack of it) is visible.</li>
              <li>Tool-call counts include errors and free calls; the split is shown next to the total.</li>
              <li>Integrations listed elsewhere on the site are integrations, not partnerships, unless a partnership is stated.</li>
            </ul>
          </div>
        </section>
      </main>
      <Footer />
    </div>
  );
}
