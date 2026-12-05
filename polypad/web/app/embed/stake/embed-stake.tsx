'use client';

import { useSearchParams } from 'next/navigation';
import { fmtApr, fmtDuration, fmtNum, fmtUsd, type PoolSummary } from '@/lib/staking/shared';
import { ActionPanel } from '@/app/stake/_components/action-panel';
import { AprLabel, FOOTER_NOTE, PairLabel, Shimmer, StatusPill, TokenPair, sym, useNowSec } from '@/app/stake/_components/primitives';
import { usePoolDetail } from '@/app/stake/_components/use-stake';

/** The main POLYDASH pool ("Polydash Staking", ~10.2B staked) — the default when no ?pool= is given. */
export const FEATURED_POOL = '0x0F50043E172B8652bb786C4F14f30c415E5760AB';

const isAddr = (v: string | null): v is `0x${string}` => !!v && /^0x[0-9a-fA-F]{40}$/.test(v);

function WidgetHeader({ pool }: { pool: PoolSummary }) {
  const now = useNowSec(30_000);
  const S = sym(pool.stake);
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <TokenPair stake={pool.stake} reward={pool.reward} size={36} />
          <div className="min-w-0">
            <h1 className="truncate text-[17px] font-semibold leading-tight text-white">{pool.name}</h1>
            <PairLabel stake={pool.stake} reward={pool.reward} />
          </div>
        </div>
        <StatusPill status={pool.status} />
      </div>
      {pool.description && <p className="mt-3 text-[13px] leading-relaxed text-white/60">{pool.description}</p>}
      <dl className="mt-4 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-xl bg-black/30 px-2 py-2.5 ring-1 ring-white/[0.06]">
          <dt className="text-[11px] text-white/45">Total staked</dt>
          <dd className="mt-0.5 truncate text-[14px] font-semibold tabular-nums text-white">{fmtNum(pool.totalStaked)} {S}</dd>
        </div>
        <div className="rounded-xl bg-black/30 px-2 py-2.5 ring-1 ring-white/[0.06]">
          <dt className="text-[11px] text-white/45"><AprLabel /></dt>
          <dd className="mt-0.5 truncate text-[14px] font-semibold tabular-nums text-white">{fmtApr(pool)}</dd>
        </div>
        <div className="rounded-xl bg-black/30 px-2 py-2.5 ring-1 ring-white/[0.06]">
          <dt className="text-[11px] text-white/45">{pool.status === 'ended' ? 'Ended' : 'Ends in'}</dt>
          <dd className="mt-0.5 truncate text-[14px] font-semibold tabular-nums text-white">
            {pool.status === 'ended' ? 'Ended' : pool.endTime > 0 ? fmtDuration(pool.endTime - now) : '—'}
          </dd>
        </div>
      </dl>
      {pool.tvlUsd != null && pool.tvlUsd > 0 && (
        <p className="mt-2 text-center text-[12px] text-white/45">Total value: {fmtUsd(pool.tvlUsd)}</p>
      )}
    </div>
  );
}

export function EmbedStake() {
  const params = useSearchParams();
  const raw = params.get('pool');
  const poolAddr = isAddr(raw) ? raw : raw == null ? FEATURED_POOL : null;
  const q = usePoolDetail(poolAddr ?? FEATURED_POOL);
  const data = q.data as any;
  const pending = !q.data || data?.pending;
  const pool: PoolSummary | undefined = !pending && data?.pool ? data.pool : undefined;
  const failed = q.isError || (!pending && !pool);

  return (
    <main className="mx-auto w-full max-w-[520px] px-3 py-4 sm:px-4">
      {poolAddr == null ? (
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 text-center">
          <p className="text-[15px] font-medium text-white">That pool address does not look right.</p>
          <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
            Check the address in the embed code — it should start with 0x and be 42 characters long.
          </p>
          <a href="/stake" target="_blank" rel="noopener noreferrer" className="mt-4 inline-block text-[13px] font-medium text-[#00E676] hover:underline">
            Browse all staking pools on Polypad
          </a>
        </div>
      ) : pending ? (
        <div className="space-y-3" aria-busy="true">
          <Shimmer className="h-[132px] w-full" />
          <Shimmer className="h-[380px] w-full" />
          <p className="text-center text-[12px] text-white/40">Loading the pool…</p>
        </div>
      ) : failed || !pool ? (
        <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5 text-center">
          <p className="text-[15px] font-medium text-white">We could not load this pool.</p>
          <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
            {(q.error as any)?.message || 'This address is not a Polypad staking pool, or the data is not ready yet.'}
          </p>
          <button
            type="button"
            onClick={() => q.refetch()}
            className="mt-4 h-10 rounded-xl bg-white/[0.07] px-4 text-[13px] font-medium text-white ring-1 ring-white/10 hover:bg-white/[0.12]"
          >
            Try again
          </button>
          <div className="mt-3">
            <a href="/stake" target="_blank" rel="noopener noreferrer" className="text-[13px] font-medium text-[#00E676] hover:underline">
              Browse all staking pools on Polypad
            </a>
          </div>
        </div>
      ) : (
        <>
          <WidgetHeader pool={pool} />
          <div className="mt-3">
            <ActionPanel pool={pool} />
          </div>
          <p className="mt-3 text-center text-[11.5px] leading-relaxed text-white/40">
            Staking runs on <a href="https://polypad.family/stake" target="_blank" rel="noopener noreferrer" className="text-white/60 underline decoration-white/25 underline-offset-2 hover:text-white">Polypad</a> · Robinhood Chain · Non-custodial: you approve every move in your wallet.
            <br />{FOOTER_NOTE}
          </p>
        </>
      )}
    </main>
  );
}
