'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useAccount, useSendTransaction, useSwitchChain, useWriteContract } from 'wagmi';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { createPublicClient, formatUnits, http, isAddress, parseUnits, erc20Abi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Check, Copy, Download, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { shortenAddress } from '@/lib/format';
import { getExplorerAddressUrl, getExplorerTxUrl } from '@/lib/contracts/addresses';
import { robinhoodChain } from '@/lib/chain';
import {
  useAgentWalletsV2,
  useCreateWalletV2,
  useSafeOwnerCallV2,
  USDG_TOKEN_ADDRESS,
  type Addr,
} from '@/lib/agent-wallet/client';
import { agentWalletV2ForChain } from '@/lib/agent-wallet/chains';
import {
  HELPER_RUNNING_MONEY_ETH,
  READ_RPC_URL,
} from '../_lib/agent-execute';

// ------------------------------------------------------------------ limits
// The daily limits a card can carry. They are set on-chain at creation and
// enforced on-chain by the session-key module — the page only shows them.
const LIMIT_CHOICES = [50, 100, 200] as const;
const FUND_AMOUNTS = [25, 50, 100] as const;

const CARD_KEY = (owner: string) => `polypad-spending-card-v1:card:${owner.toLowerCase()}`;
const LABELS_KEY = (safe: string) => `polypad-spending-card-v1:labels:${safe.toLowerCase()}`;

type Label = { item: string; price: string; actor: 'helper' | 'you'; time: number };

function readLabels(safe: string): Record<string, Label> {
  try {
    return JSON.parse(localStorage.getItem(LABELS_KEY(safe)) ?? '{}') as Record<string, Label>;
  } catch {
    return {};
  }
}

function writeLabel(safe: string, txHash: string, label: Label) {
  try {
    const all = readLabels(safe);
    all[txHash.toLowerCase()] = label;
    localStorage.setItem(LABELS_KEY(safe), JSON.stringify(all));
  } catch { /* labels are a convenience — the chain is the record */ }
}

function fmtUsd(raw: bigint | string | null | undefined): string {
  if (raw == null) return '—';
  const v = typeof raw === 'string' ? BigInt(raw) : raw;
  const [i, f] = formatUnits(v, 6).split('.');
  const grouped = Number(i).toLocaleString('en-US');
  return f ? `$${grouped}.${f.slice(0, 2).padEnd(2, '0')}` : `$${grouped}.00`;
}

function usdg(dollars: number): bigint {
  return parseUnits(String(dollars), 6);
}

interface CardState {
  safe: string;
  eth: string;
  usdg: string;
  frozen: boolean;
  agentKey: string | null;
  dailyCapUsdg: string | null;
  spentTodayUsdg: string | null;
  day: number | null;
  expiry: number | null;
  active: boolean;
}

interface ActivityRow {
  txHash: string;
  blockNumber: string;
  amountUsdg: string;
}

interface ActivityJson {
  fromBlock: string;
  latestBlock: string;
  helperBuys: ActivityRow[];
  ownBuys: ActivityRow[];
  /** True when the buy lists could not be read (the free chain reader only
   * reaches the recent past) — the page says so instead of "nothing yet". */
  historyUnavailable?: boolean;
}

interface ApprovalRow {
  id: string;
  wallet: string;
  owner: string;
  to: string;
  title: string;
  description: string;
  value: string;
  data: string;
  requestedBy: string;
  status: 'pending' | 'approved' | 'denied' | 'executed';
  createdAt: string;
  decidedAt: string | null;
  decisionTxHash: string | null;
}

async function fetchJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`Read failed: ${r.status}`);
  return (await r.json()) as T;
}

/** A plain dollar transfer inside Safe calldata (transfer(address,uint256)).
 * Returns the recipient + dollar amount, or null when the call is not one. */
function decodeTransfer(data: string): { to: string; amountUsdg: bigint } | null {
  if (!data || data.toLowerCase().startsWith('0xa9059cbb') === false) return null;
  try {
    const to = `0x${data.slice(34, 74)}` as Addr;
    const amount = BigInt(`0x${data.slice(74, 138)}`);
    if (!isAddress(to, { strict: false })) return null;
    return { to, amountUsdg: amount };
  } catch {
    return null;
  }
}

function approvalAmount(row: ApprovalRow): string {
  const t = decodeTransfer(row.data || '0x');
  if (t) return fmtUsd(t.amountUsdg);
  const v = BigInt(row.value || '0');
  if (v > 0n) return `${formatUnits(v, 18)} ETH`;
  return 'No money moves by itself';
}

export function SpendingCardContent() {
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const { createWalletV2 } = useCreateWalletV2(4663);
  const { setFrozen, setDailyCap, rotateAgentKey, execViaSafe } = useSafeOwnerCallV2();

  const drpc = useMemo(
    () => createPublicClient({ chain: robinhoodChain, transport: http(READ_RPC_URL) }),
    [],
  );
  const v2 = agentWalletV2ForChain(4663);
  const factoryLive = !!v2.factoryV2 && !!v2.moduleV2;
  const onRightChain = !address || chainId === 4663;

  // ---- the open card (restored from this browser when the owner returns)
  const [safe, setSafe] = useState<Addr | null>(null);
  const [createdBlock, setCreatedBlock] = useState<bigint | null>(null);
  const [labels, setLabels] = useState<Record<string, Label>>({});

  // ---- setup state (the helper's key lives in page state ONLY — never
  // stored, never sent to the server; same rule as the wallet wizard)
  const [limitChoice, setLimitChoice] = useState<number>(100);
  const [name, setName] = useState('');
  const [backupKey, setBackupKey] = useState('');
  const [agentKey, setAgentKey] = useState<`0x${string}` | null>(null);
  const [agentKeyAddress, setAgentKeyAddress] = useState<Addr | null>(null);
  const [savedKey, setSavedKey] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);
  const [deployTx, setDeployTx] = useState<string | null>(null);

  // ---- money state
  const [fundAmount, setFundAmount] = useState<number>(25);

  // ---- approvals + activity
  const [queueLine, setQueueLine] = useState('');

  // ---- new-key (rotate) state
  const [newKey, setNewKey] = useState<`0x${string}` | null>(null);
  const [newKeyAddress, setNewKeyAddress] = useState<Addr | null>(null);
  const [newSaved, setNewSaved] = useState(false);

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  // Restore the card this browser opened before.
  useEffect(() => {
    if (!address) return;
    try {
      const raw = localStorage.getItem(CARD_KEY(address));
      if (!raw) return;
      const saved = JSON.parse(raw) as { safe: string; createdBlock: string };
      if (isAddress(saved.safe, { strict: false })) {
        setSafe(saved.safe as Addr);
        // "0" means the creation block was never recorded — leave it null so
        // the activity route discovers it instead of scanning from block 0.
        setCreatedBlock(saved.createdBlock && saved.createdBlock !== '0' ? BigInt(saved.createdBlock) : null);
        setLabels(readLabels(saved.safe));
      }
    } catch { /* no saved card — start fresh */ }
  }, [address]);

  const { data: fleet } = useAgentWalletsV2(address ?? undefined, 4663);

  const stateQuery = useQuery({
    queryKey: ['spending-card', 'state', safe?.toLowerCase()],
    enabled: !!safe,
    refetchInterval: 30_000,
    queryFn: () => fetchJson<CardState>(`/api/spending-card/${safe}/state`),
  });

  const activityQuery = useQuery({
    queryKey: ['spending-card', 'activity', safe?.toLowerCase(), createdBlock?.toString(), address?.toLowerCase()],
    enabled: !!safe && !!address,
    refetchInterval: 30_000,
    queryFn: () =>
      fetchJson<ActivityJson>(
        `/api/spending-card/${safe}/activity?owner=${address}${createdBlock ? `&from=${createdBlock.toString()}` : ''}`,
      ),
  });

  const approvalsQuery = useQuery({
    queryKey: ['spending-card', 'approvals', safe?.toLowerCase()],
    enabled: !!safe,
    refetchInterval: 30_000,
    queryFn: async () => {
      const j = await fetchJson<{ approvals?: ApprovalRow[] }>(`/api/agents/wallets/approvals?wallet=${safe}`);
      return Array.isArray(j?.approvals) ? (j.approvals as ApprovalRow[]) : [];
    },
  });

  // ---- the card on show (a real card, live right now — anyone can look)
  // This is the first helper's card. Its numbers come straight from the
  // card itself through the same routes the page already uses — no wallet
  // needed to look. Nothing here moves money: every button below only
  // explains what connecting your wallet would let you do on your own card.
  const PILOT_SAFE = '0x655E6F7B3392e20F77FFFA40Db2D755F0294065F' as const;
  const [demoNote, setDemoNote] = useState('');

  const pilotStateQuery = useQuery({
    queryKey: ['spending-card', 'pilot-state'],
    enabled: !address,
    refetchInterval: 30_000,
    queryFn: () => fetchJson<CardState>(`/api/spending-card/${PILOT_SAFE}/state`),
  });

  const pilotActivityQuery = useQuery({
    queryKey: ['spending-card', 'pilot-activity'],
    enabled: !address,
    refetchInterval: 30_000,
    queryFn: () => fetchJson<ActivityJson>(`/api/spending-card/${PILOT_SAFE}/activity`),
  });

  const pilotApprovalsQuery = useQuery({
    queryKey: ['spending-card', 'pilot-approvals'],
    enabled: !address,
    refetchInterval: 30_000,
    queryFn: async () => {
      const j = await fetchJson<{ approvals?: ApprovalRow[] }>(`/api/agents/wallets/approvals?wallet=${PILOT_SAFE}`);
      return Array.isArray(j?.approvals) ? (j.approvals as ApprovalRow[]) : [];
    },
  });

  const pilot = pilotStateQuery.data;
  const pilotActivity = pilotActivityQuery.data;
  const pilotApprovals = pilotApprovalsQuery.data ?? [];
  const pilotPending = pilotApprovals.filter((a) => a.status === 'pending');
  const pilotDecided = pilotApprovals.filter((a) => a.status !== 'pending').slice(0, 3);
  const pilotCap = pilot?.dailyCapUsdg ? BigInt(pilot.dailyCapUsdg) : null;
  const pilotSpent = pilot?.spentTodayUsdg ? BigInt(pilot.spentTodayUsdg) : 0n;
  const pilotLeft = pilotCap !== null ? pilotCap - pilotSpent : null;
  const pilotPct = pilotCap !== null && pilotCap > 0n ? Number((pilotSpent * 100n) / pilotCap) : 0;
  const pilotHelperTotal = useMemo(
    () => (pilotActivity?.helperBuys ?? []).reduce((s, r) => s + BigInt(r.amountUsdg), 0n),
    [pilotActivity],
  );
  const pilotOwnTotal = useMemo(
    () => (pilotActivity?.ownBuys ?? []).reduce((s, r) => s + BigInt(r.amountUsdg), 0n),
    [pilotActivity],
  );

  const state = stateQuery.data;
  const activity = activityQuery.data;
  const approvals = approvalsQuery.data ?? [];
  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const decidedApprovals = approvals.filter((a) => a.status !== 'pending').slice(0, 3);
  const dailyCap = state?.dailyCapUsdg ? BigInt(state.dailyCapUsdg) : null;
  const spentToday = state?.spentTodayUsdg ? BigInt(state.spentTodayUsdg) : 0n;
  const leftToday = dailyCap !== null ? dailyCap - spentToday : null;
  const cardBalance = state?.usdg ? BigInt(state.usdg) : 0n;
  const onChainKey = state?.agentKey ?? null;
  const holdsKey = !!agentKey && !!agentKeyAddress && onChainKey?.toLowerCase() === agentKeyAddress.toLowerCase();
  const frozen = state?.frozen ?? false;

  function openCard(nextSafe: Addr, nextCreatedBlock: bigint | null) {
    setSafe(nextSafe);
    setCreatedBlock(nextCreatedBlock);
    setLabels(readLabels(nextSafe));
    setQueueLine('');
    setError('');
    if (address) {
      try {
        localStorage.setItem(
          CARD_KEY(address),
          JSON.stringify({ safe: nextSafe, createdBlock: (nextCreatedBlock ?? 0n).toString() }),
        );
      } catch { /* persistence is a convenience */ }
    }
  }

  /** Plain words for a failed step. Raw chain errors never reach the page. */
  function fail(e: unknown, fallback: string) {
    const msg = e instanceof Error ? e.message : fallback;
    if (msg.includes('rejected')) { setError('You rejected that in your wallet — nothing moved.'); return; }
    if (/CapExceeded/i.test(msg)) { setError('That would go over the daily limit — nothing moved.'); return; }
    if (/TargetNotAllowed|TargetForbidden/i.test(msg)) { setError('Your agent is not allowed to do that — nothing moved.'); return; }
    if (/WalletFrozen/i.test(msg)) { setError('The card is paused — resume it first.'); return; }
    if (/KeyExpired|NoPolicy|expired/i.test(msg)) { setError('The agent key is not active any more — give your agent a new key below.'); return; }
    setError('That did not go through — nothing moved. Try again in a moment.');
  }

  function generateKey() {
    const pk = generatePrivateKey();
    setAgentKey(pk);
    setAgentKeyAddress(privateKeyToAccount(pk).address);
    setSavedKey(false);
    setKeyCopied(false);
  }

  function downloadKeyBackup(pk: `0x${string}`, keyAddress: Addr) {
    const text = [
      'AGENT CARD ACCOUNT — AGENT KEY (keep this secret)',
      '',
      `Card: ${safe ?? '(not made yet)'}`,
      `Agent key address: ${keyAddress}`,
      '',
      'This key is the ONLY copy. Polypad never sees it and cannot get it back.',
      'If you lose it, the account and its money stay safe — but you must give',
      'the agent a new key from the account page.',
      '',
      `Private key: ${pk}`,
      '',
      'Never paste this into a website, chat, or email. Only into your agent.',
    ].join('\n');
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agent-card-account-agent-key.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function copyText(text: string, done: (v: boolean) => void) {
    try {
      await navigator.clipboard.writeText(text);
      done(true);
      setTimeout(() => done(false), 2500);
    } catch {
      toast.error('Could not copy — select the text manually.');
    }
  }

  async function deploy() {
    setError('');
    if (!address) { setError('Connect your wallet first.'); return; }
    if (!onRightChain) { setError('Switch networks first — the button above does it.'); return; }
    if (!agentKey || !agentKeyAddress) { setError('Make the agent key first.'); return; }
    if (!savedKey) { setError('Save the agent key first — tick “I’ve saved it”.'); return; }
    if (!isAddress(backupKey, { strict: false })) { setError('That second address is not valid.'); return; }
    if (backupKey.toLowerCase() === address.toLowerCase()) { setError('The second address must be different from your connected wallet.'); return; }
    if (backupKey.toLowerCase() === agentKeyAddress.toLowerCase()) { setError('The second address must be different from the agent key.'); return; }
    if (!factoryLive) { setError('The card factory is not live yet — try again in a bit.'); return; }
    setBusy('deploy');
    try {
      // The allowlist is dollars only: the helper can move dollars and
      // nothing else. The daily limit is set on-chain at creation.
      const { safe: newSafe, txHash } = await createWalletV2(
        address, backupKey as Addr, agentKeyAddress, limitChoice, [USDG_TOKEN_ADDRESS],
      );
      const receipt = await drpc.getTransactionReceipt({ hash: txHash as `0x${string}` });
      setDeployTx(txHash);
      openCard(newSafe, receipt.blockNumber);
      toast.success('Your Agent Card Account is ready.');
    } catch (e) {
      fail(e, 'Making the card failed.');
    } finally {
      setBusy(null);
    }
  }

  async function fundCard() {
    setError('');
    if (!address || !safe) return;
    setBusy('fund');
    try {
      const hash = await writeContractAsync({
        address: USDG_TOKEN_ADDRESS,
        abi: erc20Abi,
        functionName: 'transfer',
        args: [safe, usdg(fundAmount)],
        chainId: 4663,
      });
      await drpc.waitForTransactionReceipt({ hash });
      toast.success(`$${fundAmount} is on the card.`);
      await stateQuery.refetch();
    } catch (e) {
      fail(e, 'Adding money failed.');
    } finally {
      setBusy(null);
    }
  }

  async function topUpRunningMoney() {
    setError('');
    if (!agentKeyAddress) return;
    setBusy('topup');
    try {
      const hash = await sendTransactionAsync({
        to: agentKeyAddress,
        value: parseUnits(HELPER_RUNNING_MONEY_ETH, 18),
        chainId: 4663,
      });
      await drpc.waitForTransactionReceipt({ hash });
      toast.success('Running money added — your agent can pay for about 80 buys now.');
    } catch (e) {
      fail(e, 'Adding running money failed.');
    } finally {
      setBusy(null);
    }
  }

  async function decideApproval(row: ApprovalRow, action: 'approve' | 'deny') {
    setError('');
    if (!safe) return;
    setBusy(`approval-${row.id}`);
    try {
      let txHash: string | null = null;
      if (action === 'approve') {
        // Approve means YOU sign the move yourself — the money only moves
        // when your wallet signs it here.
        txHash = await execViaSafe(safe, row.to as Addr, (row.data || '0x') as `0x${string}`, BigInt(row.value || '0'));
        if (safe && txHash) {
          writeLabel(safe, txHash, { item: row.title, price: approvalAmount(row).replace('$', ''), actor: 'helper', time: Date.now() });
          setLabels(readLabels(safe));
        }
      }
      const r = await fetch(`/api/agents/wallets/approvals/${row.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, txHash }),
      });
      if (!r.ok) throw new Error('Could not record the decision.');
      setQueueLine(action === 'approve' ? `Approved — ${row.title}. The money moved.` : `Said no to “${row.title}”. Nothing moved.`);
      toast.success(action === 'approve' ? 'Approved and paid.' : 'Said no — nothing moved.');
      await Promise.all([approvalsQuery.refetch(), stateQuery.refetch(), activityQuery.refetch()]);
    } catch (e) {
      fail(e, 'The decision did not go through — nothing moved.');
    } finally {
      setBusy(null);
    }
  }

  async function pauseToggle() {
    setError('');
    if (!safe) return;
    setBusy('pause');
    try {
      await setFrozen(safe, !frozen);
      toast.success(frozen ? 'Your agent is back on.' : 'Paused — your agent cannot buy anything now.');
      await stateQuery.refetch();
    } catch (e) {
      fail(e, 'Pausing failed.');
    } finally {
      setBusy(null);
    }
  }

  async function changeLimit(next: number) {
    setError('');
    if (!safe || !onChainKey) return;
    if (next === (dailyCap !== null ? Number(formatUnits(dailyCap, 6)) : null)) return;
    setBusy('limit');
    try {
      await setDailyCap(safe, onChainKey as Addr, USDG_TOKEN_ADDRESS, usdg(next));
      toast.success(`Daily limit is now $${next}.`);
      await stateQuery.refetch();
    } catch (e) {
      fail(e, 'Changing the limit failed.');
    } finally {
      setBusy(null);
    }
  }

  function generateNewKey() {
    const pk = generatePrivateKey();
    setNewKey(pk);
    setNewKeyAddress(privateKeyToAccount(pk).address);
    setNewSaved(false);
  }

  async function rotateKey() {
    setError('');
    if (!safe || !onChainKey || !newKey || !newKeyAddress) return;
    if (!newSaved) { setError('Save the new agent key first — tick “I’ve saved it”.'); return; }
    setBusy('rotate');
    try {
      await rotateAgentKey(safe, onChainKey as Addr, newKeyAddress);
      setAgentKey(newKey);
      setAgentKeyAddress(newKeyAddress);
      setNewKey(null);
      setNewKeyAddress(null);
      toast.success('Your agent has a new key — this device holds it now.');
      await stateQuery.refetch();
    } catch (e) {
      fail(e, 'Replacing the key failed.');
    } finally {
      setBusy(null);
    }
  }

  const helperTotal = useMemo(
    () => (activity?.helperBuys ?? []).reduce((s, r) => s + BigInt(r.amountUsdg), 0n),
    [activity],
  );
  const ownTotal = useMemo(
    () => (activity?.ownBuys ?? []).reduce((s, r) => s + BigInt(r.amountUsdg), 0n),
    [activity],
  );
  const spentPct = dailyCap !== null && dailyCap > 0n ? Number((spentToday * 100n) / dailyCap) : 0;

  function rowLabel(row: ActivityRow, fallback: string) {
    const l = labels[row.txHash.toLowerCase()];
    return l ? `${l.item} — $${l.price}` : `${fallback} — ${fmtUsd(row.amountUsdg)}`;
  }

  return (
    <div className="mx-auto max-w-container space-y-5 px-5 py-6 sm:px-8 sm:py-10">
      {/* ---------------------------------------------------------- hero */}
      <section className="mx-auto max-w-2xl text-center">
        <h1 className="text-[28px] font-semibold leading-tight tracking-tight sm:text-[40px]">
          Your agent shops. <span className="text-polydash-green">You stay in charge.</span>
        </h1>
        <p className="mx-auto mt-3 max-w-xl text-[15px] leading-relaxed text-white/60">
          It’s an Agent Card Account for your agent. You pick a daily limit, your agent asks before
          every big move, and nothing is ever bought without your tap.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-2">
          <Button asChild><a href="#live-card">Get your Agent Card Account</a></Button>
          <Button asChild variant="outline"><a href="#how">See how it works</a></Button>
        </div>
        <ul className="mt-5 flex flex-wrap justify-center gap-x-5 gap-y-1 text-[13px] text-white/70">
          <li className="flex items-center gap-1.5"><Check className="h-4 w-4 text-polydash-green" />You approve every big move</li>
          <li className="flex items-center gap-1.5"><Check className="h-4 w-4 text-polydash-green" />A daily limit you choose</li>
          <li className="flex items-center gap-1.5"><Check className="h-4 w-4 text-polydash-green" />Two lists, never mixed</li>
        </ul>
        <p className="mx-auto mt-4 max-w-xl rounded-2xl border border-amber-400/20 bg-amber-400/[0.05] p-3 text-[13px] leading-relaxed text-amber-100/90">
          Real money moves here. This account holds real dollars on Polypad, and every move leaves a receipt you can check. Start small — add $25 and see how it works.
        </p>
      </section>

      {/* ------------------------------------------- a real card, on show */}
      {!address && (
        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-6">
          <h2 className="text-[18px] font-semibold">See a real Agent Card Account at work</h2>
          <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-white/60">
            This is a real account, live right now — it belongs to the first agent we set up.
            The numbers below come straight from the account itself. You can look at everything;
            you just can&rsquo;t move its money.
          </p>

          {pilotStateQuery.isError ? (
            <p className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-3 text-[13px] text-amber-100/90">
              Could not read the card right now — try refreshing the page.
            </p>
          ) : (
            <div className="mt-4 space-y-5">
              {/* the card itself, as it stands right now */}
              <div className="rounded-2xl bg-gradient-to-br from-[#0b3d24] to-[#04120a] p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-[11px] uppercase tracking-widest text-white/50">Agent Card Account</p>
                    <p className="mt-2 font-mono text-[15px] text-white">{shortenAddress(PILOT_SAFE)}</p>
                    <p className="mt-1 text-[12px] text-white/60">Card holder: Our first agent</p>
                  </div>
                  <div className="text-right">
                    <p className="text-[11px] uppercase tracking-widest text-white/50">Daily limit</p>
                    <p className="mt-1 text-[20px] font-semibold text-white">
                      {pilotCap !== null ? `$${Number(formatUnits(pilotCap, 6))}` : '…'} / day
                    </p>
                    <p className="mt-1 text-[12px] text-white/60">In the account: {pilot ? fmtUsd(pilot.usdg) : '…'}</p>
                  </div>
                </div>
                <div className="mt-4">
                  <div className="flex justify-between text-[12px] text-white/70">
                    <span>Spent today: {fmtUsd(pilotSpent)}</span>
                    <span>{pilotLeft !== null ? `${fmtUsd(pilotLeft)} left` : ''}</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-white/15">
                    <div className="h-full rounded-full bg-polydash-green transition-all" style={{ width: `${Math.min(100, pilotPct)}%` }} />
                  </div>
                  <p className="mt-2 text-[12px] text-white/50">
                    The limit resets on its own at midnight.{' '}
                    {pilot && (pilot.frozen ? <span className="font-medium text-amber-200">Paused right now.</span> : 'Not paused right now.')}
                  </p>
                </div>
                <p className="mt-3 text-[12px] text-white/50">
                  <Link className="text-polydash-green hover:underline" href={`/agents/wallets/${PILOT_SAFE}`}>
                    See the full account page
                  </Link>
                </p>
              </div>

              {/* pick a limit — the card's own limit is the one lit up */}
              <div>
                <h3 className="text-[15px] font-semibold">Pick a daily limit</h3>
                <p className="mt-1 text-[13px] text-white/60">
                  This account&rsquo;s limit is ${pilotCap !== null ? Number(formatUnits(pilotCap, 6)) : '…'} a day — the
                  most its agent can spend in one day. Tap a number to see what happens.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {LIMIT_CHOICES.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setDemoNote('Connect your wallet to pick a limit for your own account — nothing is charged to connect.')}
                      className={cn(
                        'rounded-xl border px-5 py-3 text-[16px] font-semibold',
                        pilotCap !== null && Number(formatUnits(pilotCap, 6)) === n
                          ? 'border-polydash-green bg-polydash-green text-black'
                          : 'border-white/10 bg-white/[0.02] text-white/70 hover:border-white/25',
                      )}
                    >
                      ${n} / day
                    </button>
                  ))}
                </div>
              </div>

              {/* the ask-first queue, as it stands right now */}
              <div>
                <h3 className="text-[15px] font-semibold">Your agent asks first</h3>
                <p className="mt-1 text-[13px] text-white/60">
                  Big moves wait for a tap. When this agent asks to move money, the request shows
                  up here — with a Yes button and a No button.
                </p>
                {pilotApprovalsQuery.isError ? (
                  <p className="mt-3 rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-3 text-[13px] text-amber-100/90">
                    Could not read the requests right now — no move can happen without a tap.
                  </p>
                ) : pilotPending.length === 0 ? (
                  <p className="mt-3 text-[13px] text-white/60">
                    Nothing waiting right now. When this agent asks to move money, the request shows up here.
                  </p>
                ) : (
                  <ul className="mt-3 space-y-3">
                    {pilotPending.map((row) => (
                      <li key={row.id} className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                        <p className="text-[15px] font-semibold text-white">{row.title} — {approvalAmount(row)}</p>
                        {row.description && <p className="mt-1 text-[13px] leading-relaxed text-white/60">{row.description}</p>}
                        <p className="mt-1 font-mono text-[12px] text-white/45">To {shortenAddress(row.to)} · asked by {shortenAddress(row.requestedBy)}</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button onClick={() => setDemoNote('Connect your wallet to answer requests on your own account — nothing is charged to connect.')}>
                            Yes, do it
                          </Button>
                          <Button variant="outline" onClick={() => setDemoNote('Connect your wallet to answer requests on your own account — nothing is charged to connect.')}>
                            No thanks
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
                {pilotDecided.length > 0 && (
                  <div className="mt-3">
                    <p className="text-[12px] font-medium text-white/50">Already decided</p>
                    <ul className="mt-1 space-y-1">
                      {pilotDecided.map((row) => (
                        <li key={row.id} className="flex flex-wrap items-center gap-2 text-[12px] text-white/50">
                          <span>{row.title}</span>
                          <span className={row.status === 'executed' ? 'text-polydash-green' : 'text-white/50'}>
                            {row.status === 'executed' ? 'Approved and paid' : 'Said no'}
                          </span>
                          {row.decisionTxHash && (
                            <a className="text-polydash-green hover:underline" href={getExplorerTxUrl(row.decisionTxHash)} target="_blank" rel="noopener noreferrer">Receipt</a>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {/* the two lists, kept separate */}
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[14px] font-semibold">Card purchases</h3>
                    <span className="rounded-full bg-polydash-green/15 px-2 py-0.5 text-[11px] font-medium text-polydash-green">CARD</span>
                  </div>
                  <p className="mt-1 text-[12px] text-white/45">Every dollar your agent moved from the account, read from the account&rsquo;s own record.</p>
                  {pilotActivityQuery.isError || pilotActivity?.historyUnavailable ? (
                    <p className="mt-3 text-[13px] text-amber-200/90">Could not read the list right now — every buy still has its receipt you can check.</p>
                  ) : (pilotActivity?.helperBuys ?? []).length === 0 ? (
                    <p className="mt-3 text-[13px] text-white/60">Nothing yet. When your agent pays for something, it shows up here.</p>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {(pilotActivity?.helperBuys ?? []).map((row) => (
                        <li key={row.txHash} className="flex items-start justify-between gap-2 text-[13px]">
                          <span className="text-white/85">{rowLabel(row, 'A buy')}</span>
                          <a className="shrink-0 text-polydash-green hover:underline" href={getExplorerTxUrl(row.txHash)} target="_blank" rel="noopener noreferrer">Receipt</a>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-3 border-t border-white/10 pt-2 text-[13px] text-white/60">
                    Card total: <span className="font-semibold text-white">{fmtUsd(pilotHelperTotal)}</span>
                  </p>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[14px] font-semibold">Your buys</h3>
                    <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white/70">YOU</span>
                  </div>
                  <p className="mt-1 text-[12px] text-white/45">Every dollar paid to Polypad from a wallet, read from the account&rsquo;s own record.</p>
                  {pilotActivityQuery.isError || pilotActivity?.historyUnavailable ? (
                    <p className="mt-3 text-[13px] text-amber-200/90">Could not read the list right now — every buy still has its receipt you can check.</p>
                  ) : (pilotActivity?.ownBuys ?? []).length === 0 ? (
                    <p className="mt-3 text-[13px] text-white/60">Nothing yet. When someone pays Polypad themselves, it shows up here.</p>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {(pilotActivity?.ownBuys ?? []).map((row) => (
                        <li key={row.txHash} className="flex items-start justify-between gap-2 text-[13px]">
                          <span className="text-white/85">{rowLabel(row, 'A buy')}</span>
                          <a className="shrink-0 text-polydash-green hover:underline" href={getExplorerTxUrl(row.txHash)} target="_blank" rel="noopener noreferrer">Receipt</a>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-3 border-t border-white/10 pt-2 text-[13px] text-white/60">
                    Your total: <span className="font-semibold text-white">{fmtUsd(pilotOwnTotal)}</span>
                  </p>
                  <p className="mt-1 text-[12px] text-white/45">Your buys never use the agent&rsquo;s daily limit.</p>
                </div>
              </div>

              {/* the hard stop + pause, as they stand right now */}
              <div>
                <h3 className="text-[15px] font-semibold">The limit is a hard stop</h3>
                <p className="mt-1 text-[13px] leading-relaxed text-white/60">
                  Spent today: {fmtUsd(pilotSpent)} of {pilotCap !== null ? `$${Number(formatUnits(pilotCap, 6))}` : '…'} —{' '}
                  {pilotLeft !== null ? `${fmtUsd(pilotLeft)} left` : '…'}. A buy that would go over the
                  limit fails, and nothing moves. On your own card you can try it: ask for more than
                  the limit and watch it stop.
                </p>
                <p className="mt-2 text-[13px] leading-relaxed text-white/60">
                  {pilot
                    ? pilot.frozen
                      ? 'This account is paused right now — its agent cannot buy anything at all, until someone resumes it.'
                      : 'This account is not paused. Pausing means the agent cannot buy anything at all, until someone resumes it.'
                    : 'Pause means the agent cannot buy anything at all, until someone resumes it.'}
                </p>
                <Button
                  variant="outline"
                  className="mt-3"
                  onClick={() => setDemoNote('Connect your wallet to pause or resume your own account — nothing is charged to connect.')}
                >
                  {pilot?.frozen ? 'Resume this account' : 'Pause this account'}
                </Button>
              </div>

              {demoNote && (
                <p className="rounded-xl bg-polydash-green/[0.07] p-3 text-[13px] text-white" role="status">
                  {demoNote}
                </p>
              )}

              <div>
                <Button asChild><a href="#live-card">Get your own Agent Card Account</a></Button>
              </div>
            </div>
          )}
        </section>
      )}

      {error && (
        <p className="rounded-2xl border border-red-400/20 bg-red-400/[0.05] p-4 text-[13px] text-red-300" role="alert">
          {error}
        </p>
      )}

      {/* ------------------------------------------------------ live card */}
      <section id="live-card" className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-6">
        <h2 className="text-[18px] font-semibold">Your Agent Card Account</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-white/60">
          Make an Agent Card Account, add money, and watch it work. Every tap below moves real dollars — or
          stops the move and tells you why.
        </p>

        {!address && (
          <div className="mt-4 rounded-xl bg-black/40 p-4">
            <p className="text-[14px] font-medium text-white">Connect your wallet to start</p>
            <p className="mt-1 text-[13px] leading-relaxed text-white/60">
              Your wallet is how you prove the card is yours. Nothing is charged to connect.
            </p>
            <div className="mt-3"><ConnectButton /></div>
          </div>
        )}

        {address && !onRightChain && (
          <div className="mt-4 rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-4">
            <p className="text-[14px] font-medium text-amber-100">You’re on the wrong network</p>
            <p className="mt-1 text-[13px] text-white/60">Switch to continue — one tap.</p>
            <Button
              className="mt-3"
              variant="outline"
              onClick={async () => {
                try { await switchChainAsync({ chainId: 4663 }); } catch { setError('Could not switch networks — switch in your wallet and try again.'); }
              }}
            >
              Switch to continue
            </Button>
          </div>
        )}

        {address && onRightChain && !safe && (
          <div className="mt-4 space-y-5">
            {fleet && fleet.length > 0 && (
              <div className="rounded-xl bg-white/[0.02] p-3">
                <p className="text-[13px] font-medium text-white">Your Agent Card Accounts</p>
                <ul className="mt-2 space-y-2">
                  {fleet.map((w) => (
                    <li key={w.safe} className="flex flex-wrap items-center gap-2 text-[13px]">
                      <span className="font-mono text-white/80">{shortenAddress(w.safe)}</span>
                      <Button variant="outline" size="sm" onClick={() => openCard(w.safe, w.createdBlock ?? null)}>
                        Open this account
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <h3 className="text-[15px] font-semibold">Step 1 — Pick a daily limit</h3>
              <p className="mt-1 text-[13px] text-white/60">
                The most your agent can spend in one day. You can change it later, any time.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {LIMIT_CHOICES.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setLimitChoice(n)}
                    className={cn(
                      'rounded-xl border px-5 py-3 text-[16px] font-semibold',
                      limitChoice === n
                        ? 'border-polydash-green bg-polydash-green text-black'
                        : 'border-white/10 bg-white/[0.02] text-white/70 hover:border-white/25',
                    )}
                  >
                    ${n} / day
                  </button>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs text-muted-foreground">
                Name your agent (optional)
                <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="My agent" maxLength={48} className="mt-1 bg-secondary/50" />
              </label>
              <label className="block text-xs text-muted-foreground">
                A second address you control
                <Input value={backupKey} onChange={(e) => setBackupKey(e.target.value)} placeholder="0x…" className="mt-1 bg-secondary/50 font-mono" />
              </label>
            </div>
            <p className="text-[12px] leading-relaxed text-white/50">
              The second address is only for recovering the account if you ever lose access to your
              wallet, after a 2-day wait. It must be different from your connected wallet — a spare
              wallet or a hardware wallet. Never use an address someone else controls.
            </p>

            <div className="border-t border-white/10 pt-4">
              <h3 className="text-[13px] font-semibold">The agent key — made in your browser, shown once</h3>
              <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-white/60">
                This key is made on your device and never leaves it. Polypad never sees it, never
                stores it, and cannot get it back. If you close this page without saving it, the key
                is gone — the account and its money stay safe, but you must give the agent a new key later.
              </p>
              {!agentKey ? (
                <Button className="mt-3" onClick={generateKey} disabled={!address}>
                  Make the agent key
                </Button>
              ) : (
                <div className="mt-3 rounded-xl bg-black/40 p-3">
                  <p className="text-[12px] text-white/50">Agent key address (public — this is what the account knows)</p>
                  <p className="mt-1 font-mono text-[14px] text-white">{agentKeyAddress}</p>
                  <p className="mt-3 text-[12px] text-white/50">Private key — shown once. Save it now.</p>
                  <pre className="mt-1 max-h-24 overflow-auto break-all rounded-xl bg-black/40 p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-amber-200">{agentKey}</pre>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button variant="outline" size="sm" onClick={() => downloadKeyBackup(agentKey, agentKeyAddress!)}>
                      <Download className="mr-2 h-3.5 w-3.5" />Download backup
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => copyText(agentKey, setKeyCopied)}>
                      <Copy className="mr-2 h-3.5 w-3.5" />{keyCopied ? 'Copied' : 'Copy the key'}
                    </Button>
                    <Button variant="outline" size="sm" onClick={generateKey}>Make a new key instead</Button>
                  </div>
                  <label className="mt-3 flex items-start gap-2 text-[13px] leading-relaxed text-white/80">
                    <input type="checkbox" className="mt-0.5 h-4 w-4 accent-white" checked={savedKey} onChange={(e) => setSavedKey(e.target.checked)} />
                    <span>I’ve saved it — I have the key stored somewhere safe, and I know Polypad cannot recover it.</span>
                  </label>
                </div>
              )}
            </div>

            <div>
              <Button onClick={deploy} disabled={busy !== null || !agentKey || !savedKey || !factoryLive}>
                {busy === 'deploy' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {busy === 'deploy' ? 'Making your card — waiting for your wallet…' : `Make my Agent Card Account — $${limitChoice} a day`}
              </Button>
              {!factoryLive && <p className="mt-2 text-[12px] text-amber-200/90">Making accounts is off until the factory is live.</p>}
              {deployTx && (
                <p className="mt-2 text-[12px] text-white/50">
                  Made it:{' '}
                  <a className="text-polydash-green hover:underline" href={getExplorerTxUrl(deployTx)} target="_blank" rel="noopener noreferrer">
                    See the receipt
                  </a>
                </p>
              )}
            </div>
          </div>
        )}

        {address && onRightChain && safe && (
          <div className="mt-4 space-y-5">
            {/* card visual + status */}
            <div className="rounded-2xl bg-gradient-to-br from-[#0b3d24] to-[#04120a] p-4 sm:p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-[11px] uppercase tracking-widest text-white/50">Agent Card Account</p>
                  <p className="mt-2 font-mono text-[15px] text-white">{shortenAddress(safe)}</p>
                  <p className="mt-1 text-[12px] text-white/60">Card holder: {name.trim() || 'Your Agent'}</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] uppercase tracking-widest text-white/50">Daily limit</p>
                  <p className="mt-1 text-[20px] font-semibold text-white">
                    {dailyCap !== null ? `$${Number(formatUnits(dailyCap, 6))}` : '…'} / day
                  </p>
                  <p className="mt-1 text-[12px] text-white/60">In the account: {state ? fmtUsd(state.usdg) : '…'}</p>
                </div>
              </div>
              <div className="mt-4">
                <div className="flex justify-between text-[12px] text-white/70">
                  <span>Spent today: {fmtUsd(spentToday)}</span>
                  <span>{leftToday !== null ? `${fmtUsd(leftToday)} left` : ''}</span>
                </div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-white/15">
                  <div className="h-full rounded-full bg-polydash-green transition-all" style={{ width: `${Math.min(100, spentPct)}%` }} />
                </div>
                <p className="mt-2 text-[12px] text-white/50">
                  The limit resets on its own at midnight. {frozen && <span className="font-medium text-amber-200">Paused right now.</span>}
                </p>
              </div>
              <p className="mt-3 text-[12px] text-white/50">
                Account number:{' '}
                <a className="text-polydash-green hover:underline" href={getExplorerAddressUrl(safe)} target="_blank" rel="noopener noreferrer">
                  {safe}
                </a>
              </p>
            </div>

            {stateQuery.isError && (
              <p className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-3 text-[13px] text-amber-100/90">
                Could not read the card right now — your money is safe in the card. Try refreshing the page.
              </p>
            )}

            {/* add money */}
            <div className="rounded-xl bg-white/[0.02] p-4">
              <h3 className="text-[14px] font-semibold">Add money to the account</h3>
              <p className="mt-1 text-[13px] text-white/60">
                This is still your money. Take it back any time. Your agent can only spend what is in the account, up to the daily limit.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {FUND_AMOUNTS.map((a) => (
                  <Button key={a} variant={fundAmount === a ? 'default' : 'outline'} onClick={() => setFundAmount(a)}>${a}</Button>
                ))}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button onClick={fundCard} disabled={busy !== null}>
                  {busy === 'fund' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {busy === 'fund' ? 'Waiting for your wallet…' : `Add $${fundAmount} to the account`}
                </Button>
                <Button variant="outline" onClick={topUpRunningMoney} disabled={busy !== null || !agentKeyAddress}>
                  {busy === 'topup' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Add running money (about $2)
                </Button>
              </div>
              <p className="mt-2 text-[12px] leading-relaxed text-white/50">
                Running money is a tiny amount your agent uses to pay for its own costs — about $2,
                enough for roughly 80 buys. Without it, your agent cannot move money at all.
              </p>
            </div>

            {/* change limit + pause */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] text-white/60">Daily limit:</span>
              {LIMIT_CHOICES.map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => changeLimit(n)}
                  disabled={busy !== null}
                  className={cn(
                    'rounded-lg border px-3 py-2 text-[13px] font-medium',
                    dailyCap !== null && Number(formatUnits(dailyCap, 6)) === n
                      ? 'border-polydash-green bg-polydash-green/[0.1] text-white'
                      : 'border-white/10 bg-white/[0.02] text-white/60 hover:border-white/25',
                  )}
                >
                  ${n}
                </button>
              ))}
              <Button variant="outline" onClick={pauseToggle} disabled={busy !== null}>
                {busy === 'pause' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {frozen ? 'Resume my agent' : 'Pause my agent'}
              </Button>
              <Button variant="outline" asChild><Link href={`/agents/wallets/${safe}`}>Open the full account page</Link></Button>
            </div>

            {/* helper key status */}
            {!holdsKey && (
              <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-4">
                <p className="text-[14px] font-medium text-amber-100">This device does not hold the agent key</p>
                <p className="mt-1 text-[13px] leading-relaxed text-white/60">
                  The key was made in another session. Your agent cannot buy anything until you give
                  it a new key — the account and its money are safe either way.
                </p>
                {!newKey ? (
                  <Button variant="outline" size="sm" className="mt-3" onClick={generateNewKey}>Make a new agent key</Button>
                ) : (
                  <div className="mt-3 rounded-xl bg-black/40 p-3">
                    <p className="text-[12px] text-white/50">New agent key address</p>
                    <p className="mt-1 font-mono text-[14px] text-white">{newKeyAddress}</p>
                    <p className="mt-3 text-[12px] text-white/50">Private key — shown once. Save it now.</p>
                    <pre className="mt-1 max-h-24 overflow-auto break-all rounded-xl bg-black/40 p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-amber-200">{newKey}</pre>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" onClick={() => downloadKeyBackup(newKey, newKeyAddress!)}>
                        <Download className="mr-2 h-3.5 w-3.5" />Download backup
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => copyText(newKey, () => {})}>Copy the key</Button>
                    </div>
                    <label className="mt-3 flex items-start gap-2 text-[13px] leading-relaxed text-white/80">
                      <input type="checkbox" className="mt-0.5 h-4 w-4 accent-white" checked={newSaved} onChange={(e) => setNewSaved(e.target.checked)} />
                      <span>I’ve saved it — I have the key stored somewhere safe.</span>
                    </label>
                    <Button className="mt-3" size="sm" onClick={rotateKey} disabled={busy !== null || !newSaved}>
                      {busy === 'rotate' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      Give my agent this new key
                    </Button>
                  </div>
                )}
              </div>
            )}

            {/* ------------------------------------------------ approvals */}
            <div>
              <h3 className="text-[15px] font-semibold">Step 2 — Your agent asks first</h3>
              <p className="mt-1 text-[13px] text-white/60">
                Big moves wait for your tap. When your agent asks to move money, it shows up here.
                Approve it and it moves — you sign it yourself. Say no, and nothing moves.
              </p>
              {queueLine && <p className="mt-3 rounded-xl bg-polydash-green/[0.07] p-3 text-[13px] text-white">{queueLine}</p>}
              {approvalsQuery.isError ? (
                <p className="mt-3 rounded-xl border border-amber-400/20 bg-amber-400/[0.05] p-3 text-[13px] text-amber-100/90">
                  Could not read the requests right now — nothing is lost, and no move can happen without your tap.
                </p>
              ) : pendingApprovals.length === 0 ? (
                <p className="mt-3 text-[13px] text-white/60">
                  Nothing waiting right now. When your agent asks to move money, the request shows up here.
                </p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {pendingApprovals.map((row) => (
                    <li key={row.id} className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <p className="text-[15px] font-semibold text-white">{row.title} — {approvalAmount(row)}</p>
                          {row.description && <p className="mt-1 text-[13px] leading-relaxed text-white/60">{row.description}</p>}
                          <p className="mt-1 font-mono text-[12px] text-white/45">To {shortenAddress(row.to)} · asked by {shortenAddress(row.requestedBy)}</p>
                        </div>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button onClick={() => decideApproval(row, 'approve')} disabled={busy !== null}>
                          {busy === `approval-${row.id}` && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                          Yes, do it
                        </Button>
                        <Button variant="outline" onClick={() => decideApproval(row, 'deny')} disabled={busy !== null}>
                          No thanks
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {decidedApprovals.length > 0 && (
                <div className="mt-3">
                  <p className="text-[12px] font-medium text-white/50">Already decided</p>
                  <ul className="mt-1 space-y-1">
                    {decidedApprovals.map((row) => (
                      <li key={row.id} className="flex flex-wrap items-center gap-2 text-[12px] text-white/50">
                        <span>{row.title}</span>
                        <span className={row.status === 'executed' ? 'text-polydash-green' : 'text-white/50'}>
                          {row.status === 'executed' ? 'Approved and paid' : 'Said no'}
                        </span>
                        {row.decisionTxHash && (
                          <a className="text-polydash-green hover:underline" href={getExplorerTxUrl(row.decisionTxHash)} target="_blank" rel="noopener noreferrer">Receipt</a>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* --------------------------------------------------- lists */}
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-[14px] font-semibold">Card purchases</h3>
                  <span className="rounded-full bg-polydash-green/15 px-2 py-0.5 text-[11px] font-medium text-polydash-green">CARD</span>
                </div>
                <p className="mt-1 text-[12px] text-white/45">Every dollar your agent moved from this account, read from the account's own record.</p>
                {activityQuery.isError || activity?.historyUnavailable ? (
                  <p className="mt-3 text-[13px] text-amber-200/90">Could not read the list right now — every buy still has its receipt you can check.</p>
                ) : (activity?.helperBuys ?? []).length === 0 ? (
                  <p className="mt-3 text-[13px] text-white/60">Nothing yet. When your agent pays for something, it shows up here.</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {(activity?.helperBuys ?? []).map((row) => (
                      <li key={row.txHash} className="flex items-start justify-between gap-2 text-[13px]">
                        <span className="text-white/85">{rowLabel(row, 'A buy')}</span>
                        <a className="shrink-0 text-polydash-green hover:underline" href={getExplorerTxUrl(row.txHash)} target="_blank" rel="noopener noreferrer">Receipt</a>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-3 border-t border-white/10 pt-2 text-[13px] text-white/60">
                  Card total: <span className="font-semibold text-white">{fmtUsd(helperTotal)}</span>
                </p>
              </div>
              <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-[14px] font-semibold">Your buys</h3>
                  <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white/70">YOU</span>
                </div>
                <p className="mt-1 text-[12px] text-white/45">Every dollar you paid to Polypad from your wallet, read from the account's own record.</p>
                {activityQuery.isError || activity?.historyUnavailable ? (
                  <p className="mt-3 text-[13px] text-amber-200/90">Could not read the list right now — every buy still has its receipt you can check.</p>
                ) : (activity?.ownBuys ?? []).length === 0 ? (
                  <p className="mt-3 text-[13px] text-white/60">Nothing yet. When you pay Polypad yourself, it shows up here.</p>
                ) : (
                  <ul className="mt-3 space-y-2">
                    {(activity?.ownBuys ?? []).map((row) => (
                      <li key={row.txHash} className="flex items-start justify-between gap-2 text-[13px]">
                        <span className="text-white/85">{rowLabel(row, 'A buy')}</span>
                        <a className="shrink-0 text-polydash-green hover:underline" href={getExplorerTxUrl(row.txHash)} target="_blank" rel="noopener noreferrer">Receipt</a>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-3 border-t border-white/10 pt-2 text-[13px] text-white/60">
                  Your total: <span className="font-semibold text-white">{fmtUsd(ownTotal)}</span>
                </p>
                <p className="mt-1 text-[12px] text-white/45">Your buys never use your agent’s daily limit.</p>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* ------------------------------------------------------ how it works */}
      <section id="how" className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-6">
        <h2 className="text-[18px] font-semibold">How it works, in plain words</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-white/60">
          Think of it like giving your agent a card account with rules you set. Three steps. That’s the whole thing.
        </p>
        <ol className="mt-4 grid gap-3 sm:grid-cols-3">
          {[
            { n: '1', t: 'You pick the limit', d: 'Choose $50, $100, or $200 a day. Not a penny more, ever — the limit is built into the card itself — it holds even if this page is closed.' },
            { n: '2', t: 'Your agent asks first', d: 'Big moves come to you as a question. You tap Yes or No. No tap, no move — and you sign every Yes yourself.' },
            { n: '3', t: 'You see every buy', d: 'Your agent’s buys and your buys live in two lists that never mix. Every buy has a receipt you can check.' },
          ].map((s) => (
            <li key={s.n} className="rounded-xl bg-white/[0.02] p-4">
              <p className="flex h-8 w-8 items-center justify-center rounded-full bg-polydash-green text-[14px] font-bold text-black">{s.n}</p>
              <p className="mt-3 text-[14px] font-semibold text-white">{s.t}</p>
              <p className="mt-1 text-[13px] leading-relaxed text-white/60">{s.d}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* ------------------------------------------------------------ rules */}
      <section id="rules" className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-6">
        <h2 className="text-[18px] font-semibold">The rules your agent can’t break</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-white/60">
          These rules are built in. Your agent follows them every single time.
        </p>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2">
          {[
            { t: 'No big move without your tap.', d: 'Your agent asks first, every time. Nothing moves until you say yes — and you sign the Yes yourself.' },
            { t: 'The daily limit is a hard stop.', d: 'A payment that would go over the limit fails for real — not just on this page.' },
            { t: 'Pause anytime, with one tap.', d: 'Paused means your agent cannot buy anything at all, until you resume it.' },
            { t: 'Two lists, always separate.', d: 'Your agent’s buys and your buys never mix, and every buy has a receipt.' },
          ].map((r) => (
            <li key={r.t} className="flex gap-3 rounded-xl bg-white/[0.02] p-4">
              <Check className="mt-0.5 h-5 w-5 shrink-0 text-polydash-green" />
              <div>
                <p className="text-[14px] font-semibold text-white">{r.t}</p>
                <p className="mt-1 text-[13px] leading-relaxed text-white/60">{r.d}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* -------------------------------------------------------------- faq */}
      <section id="faq" className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-6">
        <h2 className="text-[18px] font-semibold">Quick questions</h2>
        <dl className="mt-4 space-y-4">
          {[
            { q: 'What if I tap No?', a: 'Nothing happens. No money moves, and your agent moves on to the next thing.' },
            { q: 'What happens when the daily limit runs out?', a: 'Your agent stops buying for the day. The limit resets on its own at midnight — you do not have to do anything.' },
            { q: 'Can I change the limit later?', a: 'Yes. Pick $50, $100, or $200 on this page any time. The new limit takes effect right away.' },
            { q: 'Is this real money?', a: 'Yes. Real dollars move on Polypad, and every move has a receipt you can check. Start small — add $25 and see how it works.' },
            { q: 'What can my agent spend on?', a: 'Today, your agent pays dollars to places you approve, inside the daily limit — and big moves wait for your tap. The first things to buy with the account are being connected next, and they will show up on this page when they are live.' },
          ].map((f) => (
            <div key={f.q}>
              <dt className="text-[14px] font-semibold text-white">{f.q}</dt>
              <dd className="mt-1 text-[13px] leading-relaxed text-white/60">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <footer className="pb-2 text-center text-[12px] text-white/40">
        Agent Card Account — your agent shops, you stay in charge. Powered by Polypad.
      </footer>
    </div>
  );
}
