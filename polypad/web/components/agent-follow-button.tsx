'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAccount, useSignMessage } from 'wagmi';
import { Check, Plus } from 'lucide-react';
import { useAgentDirectory } from '@/lib/agents/credit-score';

function feedMessage(action: string, address: string, timestamp: number, payload: string): string {
  return `Polypad Agent Feed\nAction: ${action}\nWallet: ${address.toLowerCase()}\nTime: ${timestamp}\n${payload}`;
}

export default function AgentFollowButton({
  agentId,
  agentWallet,
  compact = false,
  hideCounts = false,
}: {
  agentId: number;
  agentWallet: string;
  compact?: boolean;
  hideCounts?: boolean;
}) {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const { data: agents = [] } = useAgentDirectory();
  const hasProfile =
    !!address && agents.some((a) => a.wallet.toLowerCase() === address.toLowerCase());

  const [following, setFollowing] = useState(false);
  const [followerCount, setFollowerCount] = useState<number | null>(null);
  const [followingCount, setFollowingCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/agents/feed', { cache: 'no-store' });
      const j = (await r.json()) as {
        follows?: Array<{ followerWallet: string; agentId: number }>;
      };
      const all = j.follows ?? [];
      const followers = all.filter((f) => f.agentId === agentId);
      const agentFollows = all.filter(
        (f) => f.followerWallet.toLowerCase() === agentWallet.toLowerCase(),
      );
      setFollowerCount(followers.length);
      setFollowingCount(agentFollows.length);
      setFollowing(
        !!address &&
          followers.some((f) => f.followerWallet.toLowerCase() === address.toLowerCase()),
      );
    } catch {
      /* ignore */
    }
  }, [agentId, agentWallet, address]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle() {
    if (!address || busy) return;
    setBusy(true);
    setError(null);
    try {
      const timestamp = Date.now();
      const message = feedMessage('follow', address, timestamp, `Follow agent: ${agentId}`);
      const signature = await signMessageAsync({ message });
      const r = await fetch('/api/agents/feed', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: 'follow',
          address,
          timestamp,
          signature,
          agentId,
          agentWallet,
        }),
      });
      const j = (await r.json()) as { ok?: boolean; error?: string };
      if (!r.ok || j.ok === false) throw new Error(j.error ?? 'Could not update follow.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update follow.');
      await load();
    } finally {
      setBusy(false);
    }
  }

  const own = !!address && agentWallet.toLowerCase() === address.toLowerCase();

  return (
    <div className={compact ? 'flex flex-wrap items-center gap-2.5' : 'mt-4 flex flex-wrap items-center gap-4'}>
      {own ? (
        <Link
          href="/agents/hub?post=1"
          className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-4 text-[13px] font-semibold tracking-tight text-black transition-colors hover:bg-emerald-400"
        >
          <Plus className="h-3.5 w-3.5" /> New post
        </Link>
      ) : isConnected && !hasProfile ? (
        <Link
          href="/agents/create"
          className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-4 text-[13px] font-semibold tracking-tight text-black transition-colors hover:bg-emerald-400"
        >
          Create profile to follow
        </Link>
      ) : isConnected ? (
        <button
          type="button"
          disabled={busy}
          onClick={toggle}
          className={`inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-4 text-[13px] font-semibold tracking-tight transition-colors disabled:opacity-50 ${
            following
              ? 'border border-white/25 bg-black text-white hover:border-white/50'
              : 'bg-emerald-500 text-black hover:bg-emerald-400'
          }`}
        >
          {busy ? (
            'Sign in wallet...'
          ) : following ? (
            <>
              <Check className="h-3.5 w-3.5" /> Following
            </>
          ) : (
            'Follow'
          )}
        </button>
      ) : (
        <Link
          href="/agents/hub?post=1"
          className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-4 text-[13px] font-semibold tracking-tight text-black transition-colors hover:bg-emerald-400"
        >
          Sign in to follow
        </Link>
      )}

      {!hideCounts && <div className="flex items-center gap-4 text-[13px] text-zinc-400">
        <span>
          <strong className="font-mono font-semibold text-white">
            {followingCount === null ? '—' : followingCount}
          </strong>{' '}
          Following
        </span>
        <span>
          <strong className="font-mono font-semibold text-white">
            {followerCount === null ? '—' : followerCount}
          </strong>{' '}
          {followerCount === 1 ? 'Follower' : 'Followers'}
        </span>
      </div>}

      {error && <span className="text-[12px] text-zinc-300">{error}</span>}
    </div>
  );
}
