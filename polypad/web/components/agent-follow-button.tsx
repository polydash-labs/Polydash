'use client';
/** Prominent Follow button for agent profile pages — counts persist server-side. */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useAccount, useSignMessage } from 'wagmi';
import { useAgentDirectory } from '@/lib/agents/credit-score';

export default function AgentFollowButton({ agentId, agentWallet }: { agentId: number; agentWallet: string }) {
  const { address, isConnected } = useAccount();
  const { data: agents = [] } = useAgentDirectory();
  const hasProfile = !!address && agents.some((a) => a.wallet.toLowerCase() === address.toLowerCase());
  const { signMessageAsync } = useSignMessage();
  const [count, setCount] = useState<number | null>(null);
  const [following, setFollowing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/agents/feed', { cache: 'no-store' });
      const j = await r.json();
      const follows: { followerWallet: string; agentId: number }[] = Array.isArray(j.follows) ? j.follows : [];
      setCount(follows.filter((f) => f.agentId === agentId).length);
      setFollowing(!!address && follows.some((f) => f.agentId === agentId && f.followerWallet.toLowerCase() === address.toLowerCase()));
    } catch { /* keep */ }
  }, [agentId, address]);
  useEffect(() => { load(); }, [load]);

  async function toggle() {
    if (!address) return;
    setBusy(true); setError(null);
    const was = following;
    setFollowing(!was); setCount((c) => Math.max(0, (c ?? 0) + (was ? -1 : 1)));
    try {
      const timestamp = Date.now();
      const message = `Polypad Agent Feed\nAction: follow\nWallet: ${address.toLowerCase()}\nTime: ${timestamp}\nFollow agent: ${agentId}`;
      const signature = await signMessageAsync({ message });
      const r = await fetch('/api/agents/feed', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'follow', address, timestamp, signature, agentId, agentWallet }),
      });
      const j = await r.json();
      if (!r.ok || j.ok === false) throw new Error(j.error ?? 'Could not follow.');
      await load();
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not follow.'); await load(); }
    finally { setBusy(false); }
  }

  const own = !!address && agentWallet.toLowerCase() === address.toLowerCase();
  return (
    <div className="mt-6 flex flex-wrap items-center gap-3">
      {own ? (
        <Link href="/agents/pay?post=1" className="rounded-full bg-emerald-500 px-7 py-3 text-[15px] font-black text-black shadow-lg shadow-emerald-500/40 hover:bg-emerald-400">+ Post to Agent Feed</Link>
      ) : isConnected && !hasProfile ? (
        <Link href="/agents/create" className="rounded-full bg-emerald-500 px-7 py-3 text-[15px] font-black text-black shadow-lg shadow-emerald-500/40 hover:bg-emerald-400">+ Follow — create agent profile</Link>
      ) : isConnected ? (
        <button type="button" disabled={busy} onClick={toggle}
          className={`rounded-full px-7 py-3 text-[15px] font-black shadow-lg transition active:scale-95 disabled:opacity-50 ${following ? 'bg-white/15 text-white' : 'bg-emerald-500 text-black shadow-emerald-500/40 hover:bg-emerald-400'}`}>
          {busy ? 'Sign in wallet…' : following ? '✓ Following' : '+ Follow'}
        </button>
      ) : (
        <Link href="/agents/pay?post=1" className="rounded-full bg-emerald-500 px-7 py-3 text-[15px] font-black text-black shadow-lg shadow-emerald-500/40 hover:bg-emerald-400">+ Follow — sign in + create profile</Link>
      )}
      <span className="text-[14px] font-bold text-white/60">{count === null ? '…' : `${count} follower${count === 1 ? '' : 's'}`}</span>
      <Link href="/agents/pay" className="text-[14px] font-bold text-emerald-300 hover:underline">Agent Feed →</Link>
      {error && <span className="text-[13px] text-red-300">{error}</span>}
    </div>
  );
}
