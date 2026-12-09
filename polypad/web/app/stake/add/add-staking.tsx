'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Check, Copy, ExternalLink, Loader2, Wallet } from 'lucide-react';
import { formatUnits, isAddress, parseAbi, parseUnits, type Address } from 'viem';
import { useAccount, usePublicClient, useReadContracts, useSwitchChain, useWriteContract } from 'wagmi';
import { useConnectModal } from '@rainbow-me/rainbowkit';
import { toast } from 'sonner';
import { robinhoodChain } from '@/lib/chain';
import { getExplorerAddressUrl, getExplorerTxUrl } from '@/lib/contracts/addresses';
import { STAKING_FACTORY_NEW } from '@/lib/staking/factories';
import { erc20Abi, fmtNum, type PoolSummary } from '@/lib/staking/shared';
import { FOOTER_NOTE } from '@/app/stake/_components/primitives';
import { useStakePools } from '@/app/stake/_components/use-stake';
import { FEATURED_POOL } from '@/app/embed/stake/embed-stake';
import { DARK_CARD, EMERALD_CARD, H2, KICKER, SECTION, SUB, StepTimeline } from '@/lib/ui/template';
import { cn } from '@/lib/utils';

const SITE_URL = 'https://polypad.family';
const widgetUrl = (pool: string) => `${SITE_URL}/embed/stake?pool=${pool}`;
const snippetFor = (pool: string, name: string) =>
  `<iframe src="${widgetUrl(pool)}" width="100%" height="880" style="border:0;border-radius:16px" loading="lazy" title="Stake ${name.replace(/"/g, "'")} with Polypad"></iframe>`;

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };
  return { copied, copy };
}

function PoolPicker({ pools, value, onChange }: { pools: PoolSummary[]; value: string; onChange: (a: string) => void }) {
  return (
    <label className="block">
      <span className="text-[13px] font-medium text-white/70">Which pool goes on your site?</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1.5 h-12 w-full rounded-xl bg-black/30 px-3 text-[14px] text-white ring-1 ring-white/10 focus:outline-none focus:ring-[#00E676]/50"
      >
        {pools.map((p) => (
          <option key={p.address} value={p.address} className="bg-[#0A0A0A]">
            {p.name} — stake {p.stake.symbol}, earn {p.reward.symbol} ({fmtNum(p.totalStaked)} staked)
          </option>
        ))}
      </select>
    </label>
  );
}

export function AddStaking() {
  const poolsQ = useStakePools();
  const pools = (poolsQ.data && 'pools' in poolsQ.data ? poolsQ.data.pools : []) as PoolSummary[];
  const [selected, setSelected] = useState<string>(FEATURED_POOL);
  const pool = pools.find((p) => p.address.toLowerCase() === selected.toLowerCase()) ?? pools[0];
  const poolAddr = pool?.address ?? FEATURED_POOL;
  const poolName = pool?.name ?? 'Polydash Staking';
  const snippet = snippetFor(poolAddr, poolName);
  const { copied, copy } = useCopy();

  return (
    <div className={SECTION}>
      {/* Hero */}
      <p className={KICKER}>White-label staking</p>
      <h1 className={H2}>Add staking to your site</h1>
      <p className={SUB}>
        Put a staking box on your own website in minutes. Your visitors stake, withdraw and claim rewards right
        there on your page — Polypad runs it behind the scenes. No sign-up, no new contracts, no code to write
        beyond one line.
      </p>

      {/* How it works */}
      <div className="mt-10">
        <StepTimeline
          steps={[
            { title: 'Pick a pool', body: 'Choose one of the live Polypad pools below — or create your own pool further down this page.' },
            { title: 'Copy one line', body: 'The code is a single frame that shows the pool on your page. Paste it wherever you want staking to appear.' },
            { title: 'That is it', body: 'Your visitors connect their own wallet and stake. You never hold their money — every move is approved in their wallet.' },
          ]}
        />
      </div>

      {/* Snippet + demo */}
      <section aria-labelledby="embed-h" className="mt-12">
        <h2 id="embed-h" className="text-xl font-semibold text-white">Your embed code</h2>
        <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-white/60">
          This is the whole integration. Change the pool in the picker and the code updates itself.
        </p>
        <div className="mt-5 grid gap-6 lg:grid-cols-2">
          <div>
            {pools.length > 0 ? (
              <PoolPicker pools={pools} value={poolAddr} onChange={setSelected} />
            ) : (
              <p className="text-[13px] text-white/50">Loading the live pools…</p>
            )}
            <pre className="mt-3 overflow-x-auto whitespace-pre-wrap break-all rounded-xl bg-black/50 p-4 text-[12.5px] leading-relaxed text-emerald-200/90 ring-1 ring-white/10">
              {snippet}
            </pre>
            <button
              type="button"
              onClick={() => copy(snippet)}
              className="mt-3 inline-flex h-11 items-center gap-2 rounded-xl bg-[#00E676] px-4 text-[14px] font-semibold text-black transition-colors hover:bg-[#5CFFA8]"
            >
              {copied ? <Check className="h-4 w-4" strokeWidth={2.5} /> : <Copy className="h-4 w-4" strokeWidth={2} />}
              {copied ? 'Copied' : 'Copy the code'}
            </button>
            <p className="mt-3 text-[12.5px] leading-relaxed text-white/45">
              Paste it into any page. It works on any site — a blog, a project page, a docs site. The box is 880
              pixels tall; make it wider or narrower and it adjusts.
            </p>
          </div>
          <div>
            <p className="mb-2 text-[13px] font-medium text-white/70">Live preview — this is the real widget:</p>
            {/* Demo uses a relative URL so it renders on every deployment
                (dev, preview, production); the snippet above is the absolute
                polypad.family URL hosts actually paste. Same widget either way. */}
            <iframe
              src={`/embed/stake?pool=${poolAddr}`}
              width="100%"
              height="880"
              style={{ border: 0, borderRadius: 16 }}
              title={`Stake ${poolName} with Polypad`}
              className="bg-black ring-1 ring-white/10"
            />
          </div>
        </div>
      </section>

      {/* The one rule */}
      <section aria-labelledby="rule-h" className="mt-12">
        <div className={cn(EMERALD_CARD, 'p-5 sm:p-6')}>
          <h2 id="rule-h" className="text-[17px] font-semibold text-white">The one rule that matters</h2>
          <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-white/70">
            There is one shared list of pools, read straight from the staking contracts. So a pool you create
            through this service shows up on Polypad&apos;s own staking page automatically — usually within a
            minute. Your pool is listed in two places at once, and anyone staking through your site is staking
            in the same real pool.
          </p>
          <Link href="/stake" className="mt-3 inline-flex items-center gap-1.5 text-[14px] font-medium text-[#00E676] hover:underline">
            See all staking pools on Polypad <ExternalLink className="h-3.5 w-3.5" />
          </Link>
        </div>
      </section>

      {/* Create a pool */}
      <section aria-labelledby="create-h" className="mt-12">
        <h2 id="create-h" className="text-xl font-semibold text-white">Create your own pool</h2>
        <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-white/60">
          Want staking for your own token? Make a pool. You choose the token people stake, the token they earn,
          how much reward to put in, and how long the pool runs. You pay the rewards up front — the amount you
          enter moves from your wallet into the pool when you create it.
        </p>
        <div className="mt-5">
          <CreatePoolForm onCreated={setSelected} />
        </div>
      </section>

      <p className="mt-10 text-center text-[12px] leading-relaxed text-white/40">{FOOTER_NOTE}</p>
    </div>
  );
}

// ---------- pool creation ----------

const factoryAbi = parseAbi([
  'function createPool(address stakeToken, address rewardToken, uint256 rewardAmount, uint256 startTime, uint256 duration, uint256 maxTotalStake, uint256 claimFeeBps, string name, string description) returns (address pool)',
  'function getPoolAddresses(uint256 offset, uint256 limit) view returns (address[])',
  'event PoolCreated(address indexed pool, address indexed stakeToken, address indexed rewardToken, address creator, uint256 initialRewards, uint256 startTime, uint256 endTime, uint256 claimFeeBps)',
]);
const tokenReadAbi = parseAbi([
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)',
]);

const numRe = /^\d*\.?\d*$/;

function Field({ label, hint, children, error }: { label: string; hint?: string; children: React.ReactNode; error?: string | null }) {
  return (
    <label className="block">
      <span className="text-[13px] font-medium text-white/70">{label}</span>
      {hint && <span className="ml-2 text-[12px] text-white/40">{hint}</span>}
      <span className="mt-1.5 block">{children}</span>
      {error && <span className="mt-1 block text-[12.5px] text-[#FF8A80]">{error}</span>}
    </label>
  );
}

const inputCls = 'h-12 w-full rounded-xl bg-black/30 px-3 text-[14px] text-white ring-1 ring-white/10 placeholder:text-white/25 focus:outline-none focus:ring-[#00E676]/50';

function CreatePoolForm({ onCreated }: { onCreated: (pool: string) => void }) {
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { openConnectModal } = useConnectModal();
  const { writeContractAsync } = useWriteContract();
  const client = usePublicClient({ chainId: robinhoodChain.id });
  const [stakeToken, setStakeToken] = useState('');
  const [rewardToken, setRewardToken] = useState('');
  const [rewardAmount, setRewardAmount] = useState('');
  const [durationDays, setDurationDays] = useState('30');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [claimFeePct, setClaimFeePct] = useState('1');
  const [maxStake, setMaxStake] = useState('');
  const [stage, setStage] = useState<'idle' | 'approve' | 'create'>('idle');
  const [created, setCreated] = useState<{ pool: string; tx: string } | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const stakeOk = isAddress(stakeToken);
  const rewardOk = isAddress(rewardToken);
  const reads = useReadContracts({
    contracts: stakeOk && rewardOk ? [
      { address: stakeToken as Address, abi: tokenReadAbi, functionName: 'symbol', chainId: robinhoodChain.id },
      { address: stakeToken as Address, abi: tokenReadAbi, functionName: 'decimals', chainId: robinhoodChain.id },
      { address: rewardToken as Address, abi: tokenReadAbi, functionName: 'symbol', chainId: robinhoodChain.id },
      { address: rewardToken as Address, abi: tokenReadAbi, functionName: 'decimals', chainId: robinhoodChain.id },
      { address: rewardToken as Address, abi: tokenReadAbi, functionName: 'balanceOf', args: [address ?? '0x0000000000000000000000000000000000000000'], chainId: robinhoodChain.id },
      { address: rewardToken as Address, abi: tokenReadAbi, functionName: 'allowance', args: [address ?? '0x0000000000000000000000000000000000000000', STAKING_FACTORY_NEW], chainId: robinhoodChain.id },
    ] : [],
    allowFailure: true,
    query: { enabled: stakeOk && rewardOk && !!address },
  });
  const r = (i: number) => reads.data?.[i]?.result as any;
  const stakeSym = (r(0) as string | undefined) ?? 'token';
  const stakeDec = (r(1) as number | undefined) ?? 18;
  const rewardSym = (r(2) as string | undefined) ?? 'token';
  const rewardDec = (r(3) as number | undefined) ?? 18;
  const rewardBal = (r(4) as bigint | undefined) ?? BigInt(0);
  const rewardAllow = (r(5) as bigint | undefined) ?? BigInt(0);

  const busy = stage !== 'idle';
  const wrongChain = !!address && chainId !== robinhoodChain.id;

  const parsed = useMemo(() => {
    const days = Number(durationDays);
    const fee = Number(claimFeePct);
    let amt: bigint | null = null;
    try { amt = rewardAmount.trim() && numRe.test(rewardAmount.trim()) ? parseUnits(rewardAmount.trim(), rewardDec) : null; } catch { amt = null; }
    let cap: bigint | null = BigInt(0);
    try { cap = maxStake.trim() === '' ? BigInt(0) : numRe.test(maxStake.trim()) ? parseUnits(maxStake.trim(), stakeDec) : null; } catch { cap = null; }
    return { days, fee, amt, cap };
  }, [durationDays, claimFeePct, rewardAmount, rewardDec, maxStake, stakeDec]);

  const error = useMemo((): string | null => {
    if (!stakeToken || !rewardToken) return null;
    if (!stakeOk) return 'The stake token address does not look right.';
    if (!rewardOk) return 'The reward token address does not look right.';
    if (parsed.amt == null || parsed.amt === BigInt(0)) return 'Enter the reward amount (above zero).';
    if (address && parsed.amt > rewardBal) return `You hold ${formatUnits(rewardBal, rewardDec)} ${rewardSym} — that is less than the reward amount.`;
    if (!Number.isInteger(parsed.days) || parsed.days < 1 || parsed.days > 3650) return 'Duration must be 1 to 3650 days.';
    if (parsed.cap == null) return 'The max stake does not look right (leave it empty for no limit).';
    if (!Number.isInteger(parsed.fee) || parsed.fee < 1 || parsed.fee > 5) return 'Claim fee must be 1% to 5%.';
    if (!name.trim()) return 'Give the pool a name.';
    if (name.trim().length > 64) return 'Keep the name under 64 characters.';
    if (description.length > 280) return 'Keep the description under 280 characters.';
    return null;
  }, [stakeToken, rewardToken, stakeOk, rewardOk, parsed, address, rewardBal, rewardDec, rewardSym, name, description]);

  const needsApprove = parsed.amt != null && parsed.amt > BigInt(0) && parsed.amt > rewardAllow;

  const sendTx = async (o: { key: string; address: Address; abi: any; functionName: string; args: unknown[]; label: string }) => {
    if (!client) return null;
    const tid = toast.loading('Confirm in your wallet');
    try {
      if (chainId !== robinhoodChain.id) await switchChainAsync({ chainId: robinhoodChain.id });
      const hash = await writeContractAsync({ address: o.address, abi: o.abi, functionName: o.functionName, args: o.args as any, chainId: robinhoodChain.id } as any);
      toast.loading('Waiting for confirmation', { id: tid });
      const receipt = await client.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error('Transaction reverted');
      toast.success(o.label, { id: tid, action: { label: 'View tx', onClick: () => globalThis.open(getExplorerTxUrl(hash), '_blank') } });
      return receipt;
    } catch (e: any) {
      console.error(`${o.functionName} failed`, e);
      const msg: string = e?.shortMessage || e?.message || 'Transaction failed';
      toast.error(/User rejected|denied/i.test(msg) ? 'Transaction cancelled' : msg.split('\n')[0], { id: tid });
      return null;
    }
  };

  const create = async () => {
    if (error || parsed.amt == null || parsed.cap == null || !client) return;
    setFormError(null);
    if (needsApprove) {
      setStage('approve');
      const ok = await sendTx({ key: 'approve', address: rewardToken as Address, abi: erc20Abi as any, functionName: 'approve', args: [STAKING_FACTORY_NEW, parsed.amt], label: `${rewardSym} approved for the pool` });
      if (!ok) { setStage('idle'); return; }
    }
    setStage('create');
    const startTime = BigInt(Math.floor(Date.now() / 1000));
    const receipt = await sendTx({
      key: 'createPool', address: STAKING_FACTORY_NEW, abi: factoryAbi as any, functionName: 'createPool',
      args: [stakeToken as Address, rewardToken as Address, parsed.amt, startTime, BigInt(parsed.days * 86_400), parsed.cap, BigInt(parsed.fee * 100), name.trim(), description.trim()],
      label: `Pool "${name.trim()}" created`,
    });
    setStage('idle');
    if (!receipt) return;
    // The new pool address is the first topic of the PoolCreated log; fall back to newest-first factory list.
    let poolAddr: string | null = null;
    for (const log of receipt.logs) {
      const t1 = log.topics[1];
      if (log.address.toLowerCase() === STAKING_FACTORY_NEW.toLowerCase() && t1) {
        poolAddr = `0x${t1.slice(-40)}`;
        break;
      }
    }
    if (!poolAddr) {
      try {
        const list = await client.readContract({ address: STAKING_FACTORY_NEW, abi: factoryAbi, functionName: 'getPoolAddresses', args: [BigInt(0), BigInt(1)] }) as Address[];
        poolAddr = list?.[0] ?? null;
      } catch { /* keep null */ }
    }
    if (poolAddr) {
      setCreated({ pool: poolAddr, tx: receipt.transactionHash });
      onCreated(poolAddr);
    } else {
      setFormError('The pool was created but we could not read its address — find it on the staking page in about a minute.');
    }
  };

  if (created) {
    return (
      <div className={cn(EMERALD_CARD, 'p-5 sm:p-6')}>
        <p className="flex items-center gap-2 text-[16px] font-semibold text-white">
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#00E676] text-black"><Check className="h-4 w-4" strokeWidth={2.5} /></span>
          Your pool is live
        </p>
        <p className="mt-2 text-[14px] leading-relaxed text-white/70">
          It shows up on Polypad&apos;s staking page automatically within about a minute, and the embed code
          above now points at it.
        </p>
        <div className="mt-4 flex flex-wrap gap-3 text-[13.5px]">
          <Link href={`/stake/${created.pool}`} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#00E676] px-4 font-semibold text-black hover:bg-[#5CFFA8]">
            Open your pool <ExternalLink className="h-3.5 w-3.5" />
          </Link>
          <a href={getExplorerAddressUrl(created.pool)} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-white/[0.07] px-4 font-medium text-white ring-1 ring-white/10 hover:bg-white/[0.12]">
            View the contract <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
        <p className="mt-3 break-all text-[12px] text-white/45">Pool: {created.pool}</p>
      </div>
    );
  }

  const primary = !address
    ? { label: 'Connect wallet', onClick: openConnectModal }
    : wrongChain
      ? { label: 'Switch to Robinhood Chain', onClick: () => switchChainAsync({ chainId: robinhoodChain.id }) }
      : { label: stage === 'approve' ? `Approving ${rewardSym}` : stage === 'create' ? 'Creating the pool' : needsApprove ? `Approve rewards and create pool` : 'Create pool', onClick: create, disabled: busy || !!error || !stakeOk || !rewardOk || parsed.amt == null || parsed.amt === BigInt(0) };

  return (
    <div className={DARK_CARD}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Token people stake" hint="contract address">
          <input value={stakeToken} onChange={(e) => setStakeToken(e.target.value.trim())} placeholder="0x…" spellCheck={false} className={inputCls} />
        </Field>
        <Field label="Token people earn" hint="contract address">
          <input value={rewardToken} onChange={(e) => setRewardToken(e.target.value.trim())} placeholder="0x…" spellCheck={false} className={inputCls} />
        </Field>
        <Field label="Reward amount" hint={rewardOk ? `you hold ${fmtNum(Number(formatUnits(rewardBal, rewardDec)))} ${rewardSym}` : undefined} error={null}>
          <input value={rewardAmount} onChange={(e) => setRewardAmount(e.target.value.replace(',', '.'))} inputMode="decimal" placeholder="0.0" className={inputCls} />
        </Field>
        <Field label="How long it runs" hint="days, 1 to 3650">
          <input value={durationDays} onChange={(e) => setDurationDays(e.target.value.replace(/[^0-9]/g, ''))} inputMode="numeric" placeholder="30" className={inputCls} />
        </Field>
        <Field label="Pool name" hint="up to 64 characters">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Acme staking" maxLength={64} className={inputCls} />
        </Field>
        <Field label="Claim fee" hint="1% to 5% — 70% goes to you, 30% to Polypad">
          <select value={claimFeePct} onChange={(e) => setClaimFeePct(e.target.value)} className={inputCls}>
            {[1, 2, 3, 4, 5].map((f) => (
              <option key={f} value={String(f)} className="bg-[#0A0A0A]">{f}%</option>
            ))}
          </select>
        </Field>
        <Field label="Max total stake (optional)" hint="leave empty for no limit">
          <input value={maxStake} onChange={(e) => setMaxStake(e.target.value.replace(',', '.'))} inputMode="decimal" placeholder="No limit" className={inputCls} />
        </Field>
        <Field label="Short description (optional)" hint="up to 280 characters">
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="What is this pool for?" maxLength={280} className={inputCls} />
        </Field>
      </div>

      {error && <p className="mt-4 text-[13px] text-[#FF8A80]">{error}</p>}
      {formError && <p className="mt-4 text-[13px] text-[#FF8A80]">{formError}</p>}
      {wrongChain && <p className="mt-4 text-[13px] text-amber-300">Your wallet is on another network. Switch to Robinhood Chain (4663) to continue.</p>}
      {needsApprove && !error && (
        <p className="mt-4 text-[12.5px] leading-relaxed text-white/55">
          Step 1 of 2: you approve the staking factory to pull {fmtNum(Number(formatUnits(parsed.amt ?? BigInt(0), rewardDec)))} {rewardSym} once.
          Step 2: you create the pool and those rewards move into it. Approving alone moves nothing.
        </p>
      )}

      <button
        type="button"
        onClick={primary.onClick}
        disabled={(primary as any).disabled}
        className="mt-5 inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#00E676] text-[15px] font-semibold text-black transition-colors hover:bg-[#5CFFA8] disabled:cursor-not-allowed disabled:bg-white/[0.08] disabled:text-white/40 sm:w-auto sm:px-6"
      >
        {busy && <Loader2 className="h-4 w-4 animate-spin" />}
        {!busy && !address && <Wallet className="h-4 w-4" strokeWidth={1.75} />}
        {primary.label}
      </button>
      <p className="mt-3 text-[12.5px] leading-relaxed text-white/45">
        Creating a pool is a transaction you approve in your wallet. The pool starts right away and runs for the
        number of days you set. The numbers shown anywhere for this pool come from the pool itself, live — nothing
        here promises a return.
      </p>
    </div>
  );
}
