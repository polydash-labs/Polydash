'use client';

import Link from 'next/link';
import { ArrowDownLeft, ArrowRight, ArrowUpRight, Bot, Clock3, Coins, Link2, MessageSquareText, Plus, RefreshCw, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { formatEther } from 'viem';
import { TokenAvatar } from '@/components/token-avatar';
import { AgentScoreBadge } from '@/components/agent-score-badge';
import GlossaryBox from '@/components/glossary-box';
import { formatEth, formatNavEth, formatUsd, shortenAddress } from '@/lib/format';
import { getExplorerTxUrl } from '@/lib/contracts/addresses';
import { p3StatusText } from '@/lib/fund/phase3';
import { useEthPrice, useLaunches } from '@/lib/hooks/use-launches';
import { useAllowlistTokens } from '@/lib/fund/use-allowlist';
import { strategyLabel, useTerminalActivity, useTerminalFunds, type ActivityRow } from '@/lib/terminal/use-terminal';
import type { FundsListWire } from '@/lib/fund/list-wire';
import type { ActivityWire } from '@/lib/terminal/activity-wire';
import type { VaultNavs } from '@/lib/terminal/server';
import { cn } from '@/lib/utils';
import {
  CTA_OUTLINE,
  CTA_PRIMARY,
  DARK_CARD,
  FlowDiagram,
  HERO_GLOW,
  SECTION,
  SectionHead,
  StatTiles,
} from '@/lib/ui/template';

const FUND_PLACEHOLDER_LOGO = '/polydash-mark-white.png';

function timeAgo(tsMs: number): string {
  if (!tsMs) return '';
  const s = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function readyIn(readyAtSec: number): string {
  const s = readyAtSec - Math.floor(Date.now() / 1000);
  if (s <= 0) return 'Ready now';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `Ready in ${d}d ${h}h`;
  if (h > 0) return `Ready in ${h}h ${m}m`;
  return `Ready in ${m}m`;
}

const sectionTitle = 'text-[18px] font-semibold text-white';
const retryBtn = 'underline hover:text-white';
// Row card used for every live list item on the page (ticker, leaderboard,
// activity, waiting proposals) — template plain card with an emerald hover.
const rowCard =
  'rounded-2xl border border-white/10 bg-white/[0.03] transition-colors hover:border-emerald-500/30 hover:bg-white/[0.05]';

export function TerminalContent({
  initialWire,
  initialActivity,
  initialNavs,
  mcpToolCount,
}: {
  initialWire?: FundsListWire;
  initialActivity?: ActivityWire;
  initialNavs?: VaultNavs;
  mcpToolCount: number;
}) {
  const funds = useTerminalFunds(initialWire, initialNavs);
  const activity = useTerminalActivity(funds.fundAddresses, initialActivity);
  const { data: launches } = useLaunches();
  const { data: ethUsd } = useEthPrice();
  const allowlist = useAllowlistTokens();

  const tokenByLaunch = useMemo(() => {
    const m = new Map<string, { name: string; symbol: string; imageUri: string; tokenAddress: string }>();
    for (const t of launches ?? []) m.set(t.launchAddress.toLowerCase(), { name: t.name, symbol: t.symbol, imageUri: t.imageUri, tokenAddress: t.tokenAddress });
    return m;
  }, [launches]);
  const fundByAddress = useMemo(() => {
    const m = new Map<string, { name: string; symbol: string }>();
    for (const f of funds.funds) m.set(f.address.toLowerCase(), { name: f.name, symbol: f.symbol });
    return m;
  }, [funds.funds]);

  const waiting = (allowlist.data ?? []).filter((t) => t.status === 'waiting');
  // Last good activity snapshot: the heavy scan fails often (the RPC chokes,
  // and it now times out at 20s), and a failed background refetch must not
  // wipe the sections to error text while good data exists. Kept in state so
  // it survives the query key changing as the fund list loads in.
  const [lastActivity, setLastActivity] = useState<NonNullable<typeof activity.data> | null>(null);
  useEffect(() => { if (activity.data) setLastActivity(activity.data); }, [activity.data]);
  const displayActivity = activity.data ?? lastActivity;
  const showingStale = activity.data == null && lastActivity != null;
  const ticker = (displayActivity?.ticker ?? []).slice(0, 5);
  const usd = (wei: bigint | null | undefined) => (wei == null || !ethUsd ? null : Number(formatEther(wei)) * ethUsd);
  // Re-render on a timer so the "Updated … ago" text ticks.
  const [, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 10_000);
    return () => clearInterval(id);
  }, []);
  // The pill must track whether a refresh is actually running, not how old
  // the data is: the server serves a fresh read only about every 30s, so
  // "age > 60s" flipped the pill to "Updating…" and stuck it there for
  // minutes even when no refresh was in flight (verified live against the
  // preview, Nov 21). A failed refetch with good data on screen shows Live
  // with "— retrying" on the timestamp line instead.
  const badgeState: 'live' | 'updating' | 'error' =
    displayActivity == null ? (activity.isError ? 'error' : 'updating')
    : activity.isFetching ? 'updating' : 'live';
  // A waiting asset's token page, when it is a Polypad launch (the allowlist
  // proposal itself does not name which fund proposed it).
  const launchByToken = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of launches ?? []) m.set(t.tokenAddress.toLowerCase(), t.launchAddress);
    return m;
  }, [launches]);

  return (
    <div className="bg-black text-white">
      {/* 1 · Hero */}
      <section className="relative overflow-hidden border-b border-white/10">
        <div className={HERO_GLOW} />
        <div className="relative mx-auto max-w-6xl px-4 sm:px-6 py-14 sm:py-20">
          <p className="text-[12px] font-semibold uppercase tracking-[0.18em] text-emerald-400">Terminal · Robinhood Chain · 4663</p>
          <h1 className="mt-4 max-w-3xl text-4xl sm:text-6xl font-bold leading-[1.05] tracking-tight">
            Terminal,{' '}
            <span className="bg-gradient-to-r from-emerald-300 via-emerald-400 to-green-500 bg-clip-text text-transparent">
              live on Robinhood Chain.
            </span>
          </h1>
          <p className="mt-5 max-w-2xl text-[16px] sm:text-lg leading-relaxed text-white/70">
            What is happening on Polypad right now — Tokenized Fund values, the newest trades, share mints and staking pools.
            Everything here is read live from Robinhood Chain, and refreshes every 30 seconds.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/funds" className={CTA_PRIMARY}>
              Explore Tokenized Funds <ArrowRight className="h-4 w-4" />
            </Link>
            <Link href="/build" className={CTA_OUTLINE}>
              Connect an agent
            </Link>
            {badgeState === 'live' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[12px] font-medium text-emerald-300">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" /> Live
              </span>
            ) : badgeState === 'error' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[12px] font-medium text-white/70">
                <span className="h-1.5 w-1.5 rounded-full bg-white/50" /> Couldn&rsquo;t load
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[12px] font-medium text-white/70">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white/50" /> Updating…
              </span>
            )}
            <p className="text-[12px] text-white/40">
              {displayActivity ? `Updated ${timeAgo(displayActivity.updatedAt)}${showingStale || activity.isError ? ' — retrying' : ''}` : activity.isFetching ? 'Updating…' : 'Robinhood Chain · 4663'}
            </p>
          </div>
          <StatTiles
            items={[
              { value: String(mcpToolCount), label: 'MCP tools', note: 'Trade, launch, funds, staking, NFTs' },
              { value: '5', label: 'Agent skills', note: 'Guided workflows over MCP' },
              { value: '30s', label: 'Refresh', note: 'Every figure re-read from the chain' },
              { value: '4663', label: 'Robinhood Chain', note: 'Where every result settles' },
            ]}
          />
        </div>
      </section>

      {/* 2 · How a call flows */}
      <section className={SECTION}>
        <SectionHead
          kicker="How it works"
          title="Ask in plain language. Settle on-chain."
          sub="Your agent talks to Polypad; Polypad talks to the chain. Every call is priced, paid, and settled — and it shows up below as it happens."
        />
        <FlowDiagram
          layers={[
            {
              title: 'Connect your agent',
              body: 'Your agent connects to Polypad over MCP — no signup, no API key.',
              pills: ['MCP', 'No signup', 'No API key'],
              icon: <Bot className="mx-auto h-6 w-6 text-emerald-400" />,
            },
            {
              title: 'Ask in plain language — or call a tool',
              body: `${mcpToolCount} MCP tools and 5 skills: trade, launch, run tokenized funds, stake, and NFTs.`,
              pills: [`${mcpToolCount} MCP tools`, '5 skills'],
              icon: <MessageSquareText className="mx-auto h-6 w-6 text-emerald-400" />,
            },
            {
              title: 'Pay per call with x402',
              body: 'Each call is priced in USDC and paid as part of the request — no subscription, no account.',
              pills: ['USDC', 'Pay per call'],
              icon: <Coins className="mx-auto h-6 w-6 text-emerald-400" />,
            },
            {
              title: 'Result settles on Robinhood Chain',
              body: 'Trades, mints, and staking settle on chain 4663 — and show up in the activity feed below, live.',
              pills: ['Chain 4663'],
              emerald: true,
              icon: <Link2 className="mx-auto h-6 w-6 text-emerald-400" />,
            },
          ]}
        />
      </section>

      {/* 3 · Trending ticker */}
      <section className="border-y border-white/10 bg-gradient-to-b from-emerald-500/[0.07] to-transparent">
        <div className={SECTION}>
          <SectionHead
            kicker="Last 24 hours"
            title="Trending now"
            sub="The tokens with the most trading volume in the last 24 hours."
          />
          {showingStale && lastActivity && <p className="mt-4 text-[12px] text-white/40">Showing the last good read from {timeAgo(lastActivity.updatedAt)} — retrying.</p>}
          {!displayActivity && activity.isLoading ? (
            <div className="mt-8 flex gap-3 overflow-hidden"><div className="h-[64px] w-[220px] animate-pulse rounded-2xl bg-white/[0.04]" /><div className="h-[64px] w-[220px] animate-pulse rounded-2xl bg-white/[0.04]" /></div>
          ) : !displayActivity && activity.isError ? (
            <p className="mt-8 text-[13px] text-white/55">Trending tokens are not available right now.{' '}<button type="button" onClick={() => void activity.refetch()} className={retryBtn}>Try again</button></p>
          ) : ticker.length === 0 ? (
            <p className="mt-8 text-[13px] text-white/55">No trades in the last 24 hours.</p>
          ) : (
            <div className="mt-8 flex gap-3 overflow-x-auto pb-1">
              {ticker.map((t, i) => {
                const meta = tokenByLaunch.get(t.launch.toLowerCase());
                return (
                  <Link key={t.launch} href={`/token/${t.launch}`} className={cn(rowCard, 'flex shrink-0 items-center gap-3 px-4 py-3')}>
                    <span className="font-mono text-[13px] text-white/40">#{i + 1}</span>
                    <TokenAvatar name={meta?.name ?? 'Token'} symbol={meta?.symbol ?? '?'} imageUri={meta?.imageUri} size="sm" />
                    <span>
                      <span className="block text-[13px] font-medium text-white">{meta?.symbol ?? t.launch.slice(0, 8)} <span className="font-normal text-white/50">{meta?.name}</span></span>
                      <span className="block text-[12px] text-white/50">{t.volumeEth < 0.01 && t.volumeEth > 0 ? '<0.01' : t.volumeEth.toFixed(2)} ETH in 24h · {t.trades} trade{t.trades === 1 ? '' : 's'}</span>
                    </span>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* 4 · Value-per-share leaderboard */}
      <section className={SECTION}>
        <SectionHead
          kicker="Tokenized Funds"
          title="Tokenized Fund leaderboard"
          sub="Ranked by value per share. A share is worth what the tokenized fund holds, divided by its shares."
        />
        {funds.isLoading ? (
          <div className="mt-8 space-y-3">
            <div className="h-[92px] animate-pulse rounded-2xl bg-white/[0.04]" />
            <div className="h-[92px] animate-pulse rounded-2xl bg-white/[0.04]" />
          </div>
        ) : funds.isError ? (
          <p className="mt-8 text-[13px] text-white/55">Could not load the leaderboard right now.{' '}<button type="button" onClick={funds.refetch} className={retryBtn}>Try again</button></p>
        ) : funds.rows.length === 0 ? (
          <p className="mt-8 rounded-2xl border border-dashed border-white/15 px-4 py-10 text-center text-[13px] text-white/55">No Tokenized Funds yet.</p>
        ) : (
          <ol className="mt-8 space-y-3">
            {funds.rows.map((f, i) => {
              const status = p3StatusText(f.status, f.publicOpen, (f as { raiseDeadline?: number }).raiseDeadline);
              const navUsd = usd(f.navPerNft);
              const totalUsd = usd(f.totalNav);
              return (
                <li key={f.address}>
                  <Link href={`/funds/${f.address}`} className={cn(rowCard, 'block p-4 sm:p-5')}>
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="w-6 text-center font-mono text-[15px] font-semibold text-white/50">#{i + 1}</span>
                      <TokenAvatar name={f.name} symbol={f.symbol} imageUri={f.imageUri || FUND_PLACEHOLDER_LOGO} size="md" className={f.imageUri ? undefined : 'bg-black ring-1 ring-white/20 [&>img]:object-contain [&>img]:p-2'} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[15px] font-semibold text-white">{f.name} <span className="font-mono text-[13px] font-normal text-white/45">{f.symbol}</span></p>
                        <p className="mt-0.5 text-[12px] text-white/50">{strategyLabel(f.templateId)} · Tokenized Fund · {status.label}</p>
                      </div>
                      <div className="text-right">
                        {f.navPerNft == null ? (
                          <>
                            <p className="font-mono text-[16px] font-semibold text-white">—</p>
                            <p className="text-[12px] text-white/50">Value unavailable, retrying</p>
                          </>
                        ) : (
                          <>
                            <p className="font-mono text-[16px] font-semibold text-white">{formatNavEth(f.navPerNft)} ETH</p>
                            <p className="text-[12px] text-white/50">per share{navUsd != null ? ` · ${formatUsd(navUsd)}` : ''}{f.navStale && f.navUpdatedAt ? ` · Last updated ${timeAgo(f.navUpdatedAt)}` : ''}</p>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12px] text-white/55">
                      <span>Total value {f.totalNav == null ? '—' : `${formatNavEth(f.totalNav)} ETH`}{totalUsd != null ? ` (${formatUsd(totalUsd)})` : ''}</span>
                      <span>{Number(f.totalMinted)} of {Number(f.maxSupply)} shares sold</span>
                      <span>Raised {formatEth(f.raised, 4)} of {formatEth(f.raiseCap, 4)} ETH</span>
                      <span className="inline-flex items-center gap-1.5">Manager {shortenAddress(f.manager)} <AgentScoreBadge address={f.manager} /></span>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {/* 5 · Live activity + waiting proposals */}
      <section className="border-t border-white/10">
        <div className={SECTION}>
          <div className="grid gap-8 lg:grid-cols-3">
            {/* Live activity feed */}
            <section className="lg:col-span-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className={cn(sectionTitle, 'flex items-center gap-2')}><Sparkles className="h-4 w-4 text-emerald-400" /> Live activity</h2>
                {activity.isFetching && !activity.isLoading && <p className="inline-flex items-center gap-1.5 text-[12px] text-white/40"><RefreshCw className="h-3 w-3 animate-spin" /> Updating…</p>}
              </div>
              {displayActivity?.degraded && <p className="mt-2 text-[12px] text-white/40">Some activity may be missing right now — the chain is slow to answer.</p>}
              {showingStale && lastActivity && <p className="mt-2 text-[12px] text-white/40">Showing the last good read from {timeAgo(lastActivity.updatedAt)} — retrying.</p>}
              {!displayActivity && activity.isLoading ? (
                <div className="mt-4 space-y-2.5">{[0, 1, 2, 3].map((i) => <div key={i} className="h-[52px] animate-pulse rounded-2xl bg-white/[0.04]" />)}</div>
              ) : !displayActivity && activity.isError ? (
                <p className="mt-4 text-[13px] text-white/55">Could not load live activity right now.{' '}<button type="button" onClick={() => void activity.refetch()} className={retryBtn}>Try again</button></p>
              ) : (displayActivity?.rows.length ?? 0) === 0 ? (
                <p className="mt-4 rounded-2xl border border-dashed border-white/15 px-4 py-10 text-center text-[13px] text-white/55">No activity in the last 24 hours. Trades, share mints and new staking pools show up here as they happen.</p>
              ) : (
                <ul className="mt-4 space-y-2.5">
                  {(displayActivity?.rows ?? []).map((row, i) => <ActivityRowView key={`${row.kind}-${i}`} row={row} tokenByLaunch={tokenByLaunch} fundByAddress={fundByAddress} />)}
                </ul>
              )}
            </section>

            {/* Waiting proposals */}
            <section>
              <h2 className={cn(sectionTitle, 'flex items-center gap-2')}><Clock3 className="h-4 w-4 text-emerald-400" /> Waiting to join funds</h2>
              <p className="mt-1 text-[12px] text-white/45">A manager proposes an asset in public, then waits 2 days before a tokenized fund can buy it. Holders can leave any time during the wait. If you own a share in that tokenized fund, you can leave from the fund page during the wait.</p>
              {allowlist.isLoading ? (
                <div className="mt-4 h-[52px] animate-pulse rounded-2xl bg-white/[0.04]" />
              ) : allowlist.isError ? (
                <p className="mt-4 text-[13px] text-white/55">Could not load proposals right now.{' '}<button type="button" onClick={() => void allowlist.refetch()} className={retryBtn}>Try again</button></p>
              ) : waiting.length === 0 ? (
                <p className="mt-4 rounded-2xl border border-dashed border-white/15 px-4 py-8 text-center text-[13px] text-white/55">No assets are waiting right now.</p>
              ) : (
                <ul className="mt-4 space-y-2.5">
                  {waiting.map((t) => {
                    const launch = launchByToken.get(t.address.toLowerCase());
                    const inner = (
                      <>
                        <div className="min-w-0">
                          <p className="truncate text-[13px] font-medium text-white">{t.symbol} <span className="font-normal text-white/50">{t.name}</span></p>
                          <p className="text-[12px] text-white/45">{shortenAddress(t.address)}</p>
                        </div>
                        <span className="shrink-0 rounded-full bg-white/5 px-2.5 py-0.5 text-[11px] font-medium text-white/70">{readyIn(t.readyAt)}</span>
                      </>
                    );
                    return launch ? (
                      <li key={t.address}>
                        <Link href={`/token/${launch}`} className={cn(rowCard, 'flex items-center justify-between gap-3 px-4 py-3')}>{inner}</Link>
                      </li>
                    ) : (
                      <li key={t.address} className={cn(rowCard, 'flex items-center justify-between gap-3 px-4 py-3')}>{inner}</li>
                    );
                  })}
                </ul>
              )}
              <p className={cn(DARK_CARD, 'mt-4 text-[12px] leading-relaxed text-white/50')}>
                How to read this page: value per share is what one share is worth right now. It moves with the market — it is not a promise of future returns. Not financial advice.
              </p>
            </section>
          </div>
        </div>
      </section>

      {/* 6 · Glossary */}
      <section className="mx-auto max-w-6xl px-4 sm:px-6 pb-14 sm:pb-20">
        <GlossaryBox
          terms={[
            { term: 'Manager', def: 'The person (or agent) who runs a Tokenized Fund and decides what it buys — in public, under rules investors can read.' },
            { term: 'Holder', def: 'Someone who owns a share of a Tokenized Fund. Holders can sell their share or leave the fund.' },
            { term: 'Waiting period', def: 'After a manager proposes a new asset, there is a public 2-day wait before the tokenized fund can buy it. Holders can leave during the wait.' },
          ]}
        />
      </section>
    </div>
  );
}

function ActivityRowView({ row, tokenByLaunch, fundByAddress }: {
  row: ActivityRow;
  tokenByLaunch: Map<string, { name: string; symbol: string; imageUri: string; tokenAddress: string }>;
  fundByAddress: Map<string, { name: string; symbol: string }>;
}) {
  if (row.kind === 'trade') {
    const meta = tokenByLaunch.get(row.launch.toLowerCase());
    return (
      <li className={cn(rowCard, 'flex items-center gap-3 px-4 py-3')}>
        <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full', row.isBuy ? 'bg-emerald-500/15 text-emerald-400' : 'bg-red-500/15 text-red-300')}>
          {row.isBuy ? <ArrowDownLeft className="h-4 w-4" /> : <ArrowUpRight className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] text-white">
            {row.isBuy ? 'Bought' : 'Sold'} {row.tokens.toLocaleString('en-US', { maximumFractionDigits: 0 })} {meta?.symbol ?? 'tokens'} for {row.eth < 0.01 && row.eth > 0 ? '<0.01' : row.eth.toFixed(3)} ETH
          </p>
          <p className="mt-0.5 text-[12px] text-white/45">
            {shortenAddress(row.trader)} · {timeAgo(row.timestamp)}
            {meta ? <> · <Link href={`/token/${row.launch}`} className="text-white/60 hover:text-white">{meta.symbol}</Link></> : null}
          </p>
        </div>
        <a href={getExplorerTxUrl(row.txHash)} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[12px] text-white/50 hover:text-white">View</a>
      </li>
    );
  }
  if (row.kind === 'mint') {
    const fund = fundByAddress.get(row.fund.toLowerCase());
    return (
      <li className={cn(rowCard, 'flex items-center gap-3 px-4 py-3')}>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 text-white/70"><Plus className="h-4 w-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] text-white">Minted 1 {fund?.symbol ?? 'Tokenized Fund'} share{fund ? ` — ${fund.name}` : ''}</p>
          <p className="mt-0.5 text-[12px] text-white/45">{shortenAddress(row.to)} · {timeAgo(row.timestamp)}</p>
        </div>
        <a href={getExplorerTxUrl(row.txHash)} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[12px] text-white/50 hover:text-white">View</a>
      </li>
    );
  }
  return (
    <li className={cn(rowCard, 'flex items-center gap-3 px-4 py-3')}>
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-400"><Sparkles className="h-4 w-4" /></span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] text-white">New staking pool: {row.name}</p>
        <p className="mt-0.5 text-[12px] text-white/45">Stake {row.stakeSymbol}, earn {row.rewardSymbol} · {timeAgo(row.timestamp)}</p>
      </div>
      <Link href="/stake" className="shrink-0 text-[12px] text-white/50 hover:text-white">Stake</Link>
    </li>
  );
}
