'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { useAccount, usePublicClient, useSignMessage } from 'wagmi';
import { useQuery } from '@tanstack/react-query';
import { formatUnits, isAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { Check, Copy, Download, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import BeginnerStart from '@/components/beginner-start';
import GlossaryBox from '@/components/glossary-box';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getExplorerTxUrl } from '@/lib/contracts/addresses';
import { shortenAddress } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useRegisterAgent, REGISTRATION_STAKE, useAgentDirectory, bandForScore } from '@/lib/agents/credit-score';
import { useSpendingKeys } from '@/lib/agents/spend-vault';
import { erc20Abi } from '@/lib/staking/shared';
import { robinhoodChain } from '@/lib/chain';
import { TERMS_VERSION } from '@/lib/agents-api/terms';
import { PolyAgentMascot } from '@/components/poly-agent-mascot';
import {
  buildConnectCommand, buildMcpConfig, explorerAddress, isFactoryLive, presetToPolicy,
  useCreateWallet, useSafeOwnerCall, useWalletScore,
  POLYDASH_TOKEN_ADDRESS, WALLET_PRESETS, ZERO_ADDRESS,
  type Addr, type WalletPreset,
} from '@/lib/agent-wallet/client';
import { HonestLimitsBox } from '../../wallets/_components/honest-limits';

// One flow, one thing per screen. Every step says what happens and what it
// costs before you sign anything.
//
// Reuse map (nothing here re-implements chain logic):
//   Step 1 Connect — RainbowKit <ConnectButton />, the same wallet dialog the
//     site header uses.
//   Step 2 Create — the wizard's factory flow: useCreateWallet +
//     presetToPolicy + WALLET_PRESETS from lib/agent-wallet/client.ts, and
//     the wizard's agent-key pattern (key made in the browser, shown once).
//   Step 3 Register — useRegisterAgent + REGISTRATION_STAKE from
//     lib/agents/credit-score.ts (the same hook the wizard calls).
//   Step 4 Tools — buildMcpConfig + buildConnectCommand from
//     lib/agent-wallet/client.ts; Pro keys via ApiKeysStep, the exact
//     component from app/agents/accounts; the $25 Poly credits starter
//     claims on /agents/credits (that page's claim flow, linked, not copied).
//   Step 5 Done — useWalletScore for the score, and the Stop button is the
//     wizard / wallet-detail stop: useSafeOwnerCall().setFrozen +
//     useSpendingKeys().revokeKey (freeze the wallet + revoke the vault key).

type Step = 1 | 2 | 3 | 4 | 5;

const STEP_LABELS = ['1 · Plug in', '2 · Name it', '3 · Get scored', '4 · Tools + $25', '5 · Meet it'];

// Plain words for what a credit-score band means — a 12-year-old should
// get it. The bands themselves come from lib/agents/credit-score.
const BAND_WORDS: Record<string, string> = {
  new: 'Just getting started — the score grows as the agent does real work.',
  building: 'Building up — already doing real work on-chain.',
  standard: 'A solid, trusted score.',
  prime: 'A high score — people trust this agent with real money.',
  elite: 'Top of the scale — one of the most trusted agents here.',
};

// The one line that matters most on this page — in plain words.
const RUNS_ON_YOUR_MACHINE =
  'Your agent runs on your own computer — Polypad gives it a wallet and tools, but we don’t run it for you.';

function Stepper({ step }: { step: Step }) {
  return (
    <ol className="flex flex-wrap gap-2">
      {STEP_LABELS.map((l, i) => (
        <li
          key={l}
          className={cn(
            'rounded-full px-3 py-1.5 text-[12px] font-medium',
            step === i + 1 ? 'bg-polydash-green text-black' : step > i + 1 ? 'bg-polydash-green/15 text-polydash-green' : 'bg-white/[0.05] text-white/50',
          )}
        >
          {l}
        </li>
      ))}
    </ol>
  );
}

/** The connected wallet's POLYDASH balance — same read as the wizard's
 * usePolydashBalance (the wizard's hook is local to that file). */
function usePolydashBalance(owner: string | undefined) {
  const client = usePublicClient({ chainId: robinhoodChain.id });
  const valid = !!owner && isAddress(owner, { strict: false });
  return useQuery({
    queryKey: ['agent-wallets', 'polydash-balance', owner?.toLowerCase()],
    enabled: !!client && valid,
    queryFn: async () => {
      if (!client || !valid) return 0n;
      return (await client.readContract({
        address: POLYDASH_TOKEN_ADDRESS, abi: erc20Abi, functionName: 'balanceOf', args: [owner as Addr],
      })) as bigint;
    },
  });
}

/** Live numbers for the hero proof strip — read from /api/proof at render
 * time, never hardcoded. A null field is simply left out; if the API is
 * down the strip hides itself instead of showing stale or invented
 * numbers. No total-agent count is shown anywhere — it is not verified.
 * earnedByWallet maps a lowercased agent wallet to dollars it has been
 * paid for real jobs (from the same snapshot) — the store section uses it
 * to say, truthfully, which agents have earned real money. */
type ProofStrip = {
  jobsPaid: number | null;
  paidUsd: number | null;
  calls24h: number | null;
  keysActive: number | null;
  toolsLive: number | null;
  earnedByWallet: Record<string, number>;
};

function useProofStrip() {
  return useQuery({
    queryKey: ['agent-create', 'proof-strip'],
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async (): Promise<ProofStrip> => {
      const res = await fetch('/api/proof');
      if (!res.ok) throw new Error('proof unavailable');
      const d = (await res.json()) as {
        escrow?: { jobsCompleted?: number | null; totalPaidUsd?: number | null; jobs?: { agentWallet?: string; paidUsd?: number }[] };
        usage?: { last24h?: number | null; keysActive?: number | null; toolsLive?: number | null };
      };
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      const earnedByWallet: Record<string, number> = {};
      for (const j of d.escrow?.jobs ?? []) {
        if (typeof j.agentWallet === 'string' && typeof j.paidUsd === 'number') {
          const w = j.agentWallet.toLowerCase();
          earnedByWallet[w] = (earnedByWallet[w] ?? 0) + j.paidUsd;
        }
      }
      return {
        jobsPaid: num(d.escrow?.jobsCompleted),
        paidUsd: num(d.escrow?.totalPaidUsd),
        calls24h: num(d.usage?.last24h),
        keysActive: num(d.usage?.keysActive),
        toolsLive: num(d.usage?.toolsLive),
        earnedByWallet,
      };
    },
  });
}

export function CreateContent({ mcpToolCount }: { mcpToolCount: number }) {
  const { address, chainId } = useAccount();
  const [step, setStep] = useState<Step>(1);
  const stepsRef = useRef<HTMLDivElement>(null);
  // Tapping "Start" swaps the step content far below the hero, and the hero
  // button never changed — so the tap looked dead: nothing in the viewport
  // moved. Scroll the steps into view whenever the step changes (skips the
  // first render, when step is still 1).
  useEffect(() => {
    if (step > 1) stepsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [step]);

  // Step 2 state. The agent key lives in page state ONLY — never sent to the
  // server, never stored in localStorage, never logged (same rule as the wizard).
  const [name, setName] = useState('');
  const [backupKey, setBackupKey] = useState('');
  const [agentKey, setAgentKey] = useState<`0x${string}` | null>(null);
  const [agentKeyAddress, setAgentKeyAddress] = useState<Addr | null>(null);
  const [savedKey, setSavedKey] = useState(false);
  const [keyCopied, setKeyCopied] = useState(false);
  const [walletAddress, setWalletAddress] = useState<Addr | null>(null);
  const [deployTx, setDeployTx] = useState<string | null>(null);
  const [presetKey, setPresetKey] = useState<WalletPreset['key']>('medium');
  const [agentId, setAgentId] = useState<number | null>(null);
  const [skippedRegister, setSkippedRegister] = useState(false);
  const [busy, setBusy] = useState<'deploy' | 'register' | 'stop' | null>(null);
  const [error, setError] = useState('');
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedConfig, setCopiedConfig] = useState(false);
  const [copiedCommand, setCopiedCommand] = useState(false);
  const [stopped, setStopped] = useState(false);

  // Pro key — minted early (step 1) so the $25 claim in step 4 can land
  // ON the key. The full key lives in page state only for this session —
  // it is shown once in the UI and never sent anywhere except the
  // key-bearing calls below (claim, first check).
  const [proKey, setProKey] = useState<{ key: string; prefix: string } | null>(null);
  const [proKeyName, setProKeyName] = useState('My agent');
  const [proKeyUrl, setProKeyUrl] = useState('https://polypad.family');
  const [proKeyAccepted, setProKeyAccepted] = useState(false);
  const [proKeyBusy, setProKeyBusy] = useState(false);
  const [proKeyError, setProKeyError] = useState('');
  const [proKeyCopied, setProKeyCopied] = useState(false);
  const [pasteKey, setPasteKey] = useState('');

  // Recovery (backup) key — design (a): the factory REQUIRES a backup key
  // at creation (ZeroAddress revert) and it must differ from the owner and
  // agent keys, so "no backup key" is not an option. Instead we make one
  // for the user: a fresh keypair generated in the browser, shown once to
  // save — no second wallet needed, and the recovery path stays real
  // (the module's setBackupKey lets the owner change it later from the
  // wallet page). "Use my own" keeps the manual spare-address path.
  const [backupMode, setBackupMode] = useState<'generate' | 'own'>('generate');
  const [generatedBackup, setGeneratedBackup] = useState<{ address: Addr; privateKey: Addr } | null>(null);
  const [backupSaved, setBackupSaved] = useState(false);
  const [backupCopied, setBackupCopied] = useState(false);

  // Inline $25 claim + first win (step 4).
  const [whatBuilding, setWhatBuilding] = useState('');
  const [claimBusy, setClaimBusy] = useState(false);
  const [claimStep, setClaimStep] = useState('');
  const [claimError, setClaimError] = useState('');
  const [claimResult, setClaimResult] = useState<{ balanceCents: number } | null>(null);
  const [keyBalanceCents, setKeyBalanceCents] = useState<number | null>(null);
  const [firstWinBusy, setFirstWinBusy] = useState(false);
  const [firstWinError, setFirstWinError] = useState('');
  const [firstWin, setFirstWin] = useState<{
    priceEth: number | null; marketCapUsd: number | null; volumeUsd: number | null;
    creditsRemainingCents: number;
  } | null>(null);

  // "New to crypto?" intro — open for first-timers, closed once connected.
  const [cryptoHelpOpen, setCryptoHelpOpen] = useState(!address);

  const { createWallet } = useCreateWallet();
  const { register } = useRegisterAgent();
  const { setFrozen } = useSafeOwnerCall();
  const { revokeKey } = useSpendingKeys();
  const { signMessageAsync } = useSignMessage();
  const { data: polydashBalance } = usePolydashBalance(address);
  const { data: walletScore } = useWalletScore(walletAddress ?? undefined);
  const { data: proofStrip } = useProofStrip();
  const { data: directory, isLoading: directoryLoading, isError: directoryError } = useAgentDirectory();

  const preset = WALLET_PRESETS.find((p) => p.key === presetKey)!;
  const policy = presetToPolicy(preset);
  const wrongChain = !!address && !!chainId && chainId !== robinhoodChain.id;
  const hasPolydash = (polydashBalance ?? 0n) >= REGISTRATION_STAKE;
  const canFirstWin = !!proKey && (claimResult != null || (keyBalanceCents != null && keyBalanceCents >= 1));
  const mcpConfig = walletAddress && agentKeyAddress ? buildMcpConfig(walletAddress, agentKeyAddress) : '';
  const connectBundle = walletAddress && agentKeyAddress && agentKey
    ? [
        'POLYPAD AGENT — connect your agent',
        '',
        `Wallet: ${walletAddress}`,
        `Agent key address: ${agentKeyAddress}`,
        '',
        'MCP config (paste into Claude, Grok, or any MCP client):',
        mcpConfig,
        '',
        'Or run one command in your terminal:',
        buildConnectCommand(),
        '',
        'Your agent key (shown once — paste it into your agent, nowhere else):',
        agentKey,
      ].join('\n')
    : '';

  function generateKey() {
    const pk = generatePrivateKey();
    setAgentKey(pk);
    setAgentKeyAddress(privateKeyToAccount(pk).address);
    setSavedKey(false);
    setKeyCopied(false);
  }

  function downloadKeyBackup() {
    if (!agentKey || !agentKeyAddress) return;
    const text = [
      'POLYPAD AGENT — AGENT KEY (keep this secret)',
      '',
      `Agent name: ${name || '(unnamed)'}`,
      `Wallet: ${walletAddress ?? '(not deployed yet)'}`,
      `Agent key address: ${agentKeyAddress}`,
      '',
      'This key is the ONLY copy. Polypad never sees it and cannot recover it.',
      'If you lose it, the wallet and its money are safe — but you must give',
      'the agent a new key from the wallet page.',
      '',
      `Private key: ${agentKey}`,
      '',
      'Never paste this into a website, chat, or email. Only into your agent.',
    ].join('\n');
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `polypad-agent-key-${(name || 'agent').replace(/[^a-z0-9-_]/gi, '-').toLowerCase()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function mintProKey() {
    setProKeyError('');
    const keyName = proKeyName.trim() || 'My agent';
    if (keyName.length < 2 || keyName.length > 48) { setProKeyError('Give the key a name, 2 to 48 characters.'); return; }
    if (!/^https?:\/\//i.test(proKeyUrl.trim())) { setProKeyError('Add a web address where people can reach you — your site, your profile, or leave it as polypad.family.'); return; }
    if (!proKeyAccepted) { setProKeyError('Accept the one-line terms first.'); return; }
    setProKeyBusy(true);
    try {
      const r = await fetch('/api/agents/v1/keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agentName: keyName, operatorUrl: proKeyUrl.trim(), acceptTerms: true, termsVersion: TERMS_VERSION }),
      });
      const j = (await r.json().catch(() => null)) as { apiKey?: unknown; prefix?: unknown; message?: unknown } | null;
      if (!r.ok) {
        setProKeyError(r.status === 500
          ? 'Key issuance is unavailable right now. Free access needs no key and is unaffected — try again later.'
          : String(j?.message ?? 'Could not create the key.'));
        return;
      }
      setProKey({ key: String(j?.apiKey), prefix: String(j?.prefix) });
      toast.success('Your free Pro key is ready — 10× more calls.');
    } catch {
      setProKeyError('The server did not answer. Try again in a moment.');
    } finally {
      setProKeyBusy(false);
    }
  }

  /** Make a fresh recovery keypair in the browser — never leaves the device. */
  function generateBackupKey() {
    const pk = generatePrivateKey();
    setGeneratedBackup({ address: privateKeyToAccount(pk).address, privateKey: pk });
    setBackupSaved(false);
    setBackupCopied(false);
  }

  function downloadBackupKey() {
    if (!generatedBackup) return;
    const text = [
      'POLYPAD AGENT — RECOVERY KEY (keep this secret)',
      '',
      `Agent name: ${name || '(unnamed)'}`,
      `Recovery key address: ${generatedBackup.address}`,
      '',
      'This key recovers the wallet if you lose your owner key, after a',
      '2-day wait. Polypad never sees it and cannot recover it. If you',
      'lose this key AND your owner key, the wallet cannot be recovered.',
      '',
      `Private key: ${generatedBackup.privateKey}`,
      '',
      'Never paste this into a website, chat, or email. Only into the',
      'wallet page if you ever need to recover.',
    ].join('\n');
    const blob = new Blob([text], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `polypad-recovery-key-${(name || 'agent').replace(/[^a-z0-9-_]/gi, '-').toLowerCase()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /** Ask for a nonce, sign its message, return { nonce, signature }. */
  async function signForPurpose(wallet: string): Promise<{ nonce: string; signature: string }> {
    setClaimStep('Asking for a message to sign…');
    const nRes = await fetch('/api/credits/nonce', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ wallet, purpose: 'claim' }),
    });
    const nBody = (await nRes.json().catch(() => null)) as { nonce?: string; message?: string; error?: string } | null;
    if (!nRes.ok || !nBody?.nonce || !nBody?.message) {
      throw new Error(typeof nBody?.error === 'string' ? nBody.error : 'Could not start the sign-in. Try again.');
    }
    setClaimStep('Waiting for your wallet — sign the message to prove this wallet is yours…');
    let signature: string;
    try {
      signature = await signMessageAsync({ message: nBody.message });
    } catch {
      throw new Error('Signing was cancelled. Nothing was claimed or moved.');
    }
    return { nonce: nBody.nonce, signature };
  }

  async function checkKeyBalance(key: string): Promise<number | null> {
    try {
      const res = await fetch(`/api/credits/balance?key=${encodeURIComponent(key)}`);
      const body = (await res.json().catch(() => null)) as { balanceCents?: number } | null;
      if (!res.ok || typeof body?.balanceCents !== 'number') return null;
      setKeyBalanceCents(body.balanceCents);
      return body.balanceCents;
    } catch {
      return null;
    }
  }

  /** Claim the $25 starter WITH the Pro key attached — that is the whole
   * point: claim without the key and the $25 lands on the wallet, leaving
   * the key at 0. One free signature, no money moves. */
  async function claimCredits() {
    setClaimError('');
    setClaimResult(null);
    if (!address) { setClaimError('Connect your wallet first.'); return; }
    if (!proKey) { setClaimError('Mint your free Pro key first — the $25 goes on it, so your agent can spend it.'); return; }
    const wb = whatBuilding.trim() || (name.trim() ? `My agent ${name.trim()}` : 'My first Polypad agent');
    setClaimBusy(true);
    try {
      const { nonce, signature } = await signForPurpose(address);
      setClaimStep('Claiming your $25…');
      const res = await fetch('/api/credits/claim', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ wallet: address, key: proKey.key, whatBuilding: wb, nonce, signature }),
      });
      const body = (await res.json().catch(() => null)) as { balanceCents?: number; reason?: string } | null;
      if (res.status === 409 || body?.reason === 'already_claimed') {
        // Already claimed — the $25 may already be on this key (or on the
        // wallet, if it was claimed elsewhere without the key). Check the
        // key's balance so the first win can still run.
        const bal = await checkKeyBalance(proKey.key);
        setClaimError(
          bal != null && bal >= 1
            ? 'This wallet already claimed its $25 starter — and your key still has credit on it, so you can run the first check below.'
            : 'This wallet already claimed its $25 starter. One $25 starter per wallet — check the balance on the credits page, and link the key there if the credits landed on the wallet instead.',
        );
        return;
      }
      if (!res.ok || typeof body?.balanceCents !== 'number') {
        setClaimError(typeof body?.reason === 'string' ? body.reason : 'Could not claim your credits. Check the details and try again.');
        return;
      }
      setClaimResult({ balanceCents: body.balanceCents });
      setKeyBalanceCents(body.balanceCents);
      toast.success('Your $25 is on your Pro key.');
    } catch (e) {
      setClaimError(e instanceof Error ? e.message : 'Could not claim your credits. Try again.');
    } finally {
      setClaimBusy(false);
      setClaimStep('');
    }
  }

  /** The 60-second first win: spend 1¢ of the free $25 on a live POLYDASH
   * token report, paid with Poly credits through the Pro key. A 402 means
   * the key has no credits — the report is never charged for a failed
   * build, and a failed call spends nothing. */
  async function runFirstCheck() {
    setFirstWinError('');
    if (!proKey) { setFirstWinError('Mint your free Pro key first.'); return; }
    setFirstWinBusy(true);
    try {
      const res = await fetch(`/api/x402/products/token-report?address=${POLYDASH_TOKEN_ADDRESS}`, {
        headers: { 'x-api-key': proKey.key },
      });
      const body = (await res.json().catch(() => null)) as {
        paidByCredits?: boolean; creditsRemainingCents?: number;
        data?: { name?: string; symbol?: string; priceEth?: number | null; marketCapUsd?: number | null; volumeUsd?: number | null };
      } | null;
      if (res.status === 402) {
        setFirstWinError('Your Pro key is out of credits — or the $25 has not landed on it yet. Check your balance on the credits page first.');
        return;
      }
      if (!res.ok || !body?.data) {
        setFirstWinError('The report could not be read right now. Your credits were not spent — try again in a moment.');
        return;
      }
      setFirstWin({
        priceEth: typeof body.data.priceEth === 'number' ? body.data.priceEth : null,
        marketCapUsd: typeof body.data.marketCapUsd === 'number' ? body.data.marketCapUsd : null,
        volumeUsd: typeof body.data.volumeUsd === 'number' ? body.data.volumeUsd : null,
        creditsRemainingCents: typeof body.creditsRemainingCents === 'number' ? body.creditsRemainingCents : 0,
      });
      if (typeof body.creditsRemainingCents === 'number') setKeyBalanceCents(body.creditsRemainingCents);
    } catch {
      setFirstWinError('Could not reach the server. Your credits were not spent — try again in a moment.');
    } finally {
      setFirstWinBusy(false);
    }
  }

  /** The early Pro-key moment — one button, plain copy, no jargon. The
   * "Operator URL" field is prefilled with polypad.family and labelled in
   * plain words; the user can change it. */
  function renderProKeyMint() {
    return (
      <div>
        <h3 className="text-[13px] font-semibold">Your free Pro key — 10× more calls</h3>
        <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-white/60">
          Most tools work with no key. A Pro key raises your limits 10× — 1,200 calls a minute
          instead of 120 — and unlocks the few tools that need one. It&apos;s free while Polypad
          grows, it never moves money, and it never expires.
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="block max-w-md text-xs text-muted-foreground">
            Key name
            <Input value={proKeyName} onChange={(e) => setProKeyName(e.target.value)} placeholder="My agent" maxLength={48} className="mt-1 bg-secondary/50" />
          </label>
          <label className="block max-w-md text-xs text-muted-foreground">
            Where can people reach you?
            <Input value={proKeyUrl} onChange={(e) => setProKeyUrl(e.target.value)} placeholder="https://polypad.family" maxLength={256} className="mt-1 bg-secondary/50" />
          </label>
        </div>
        <p className="mt-1 max-w-2xl text-[12px] leading-relaxed text-white/50">
          A web address where people can reach you — your site or profile. Leave it as
          polypad.family if you don&apos;t have one.
        </p>
        <label className="mt-3 flex items-start gap-2 text-[13px] leading-relaxed text-white/70">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-white" checked={proKeyAccepted} onChange={(e) => setProKeyAccepted(e.target.checked)} />
          <span>I accept the operator terms (version {TERMS_VERSION}): I sign every transaction myself, Polypad never holds my keys, and I am responsible for what my agent launches.</span>
        </label>
        {proKeyError && <p className="mt-3 text-[13px] text-white/80" role="alert">{proKeyError}</p>}
        <div className="mt-3">
          <Button onClick={mintProKey} disabled={proKeyBusy}>
            {proKeyBusy ? 'Creating…' : 'Create my free Pro key'}
          </Button>
        </div>
      </div>
    );
  }

  function renderProKeyEcho() {
    if (!proKey) return null;
    return (
      <div>
        <p className="flex items-center gap-2 text-[13px] font-medium text-white">
          <Check className="h-4 w-4 text-polydash-green" />Your free Pro key is ready — {proKey.prefix}… — 10× more calls.
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => copyText(proKey.key, setProKeyCopied)}>
            {proKeyCopied ? 'Copied' : 'Copy the key'}
          </Button>
          <Button asChild variant="outline" size="sm"><Link href="/agents/accounts">Manage or revoke it</Link></Button>
        </div>
        <p className="mt-2 text-[12px] leading-relaxed text-white/50">
          The key is shown once — store it now, it is never shown again. It never expires.
          Your $25 starter credits go on this key in step 4.
        </p>
      </div>
    );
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
    if (!agentKey || !agentKeyAddress) { setError('Generate the agent key first.'); return; }
    if (!savedKey) { setError('Save the agent key first — tick “I’ve saved it”.'); return; }
    if (!name.trim()) { setError('Give your agent a name first.'); return; }
    // The recovery key: either the one we made for the user (saved first),
    // or the spare address they pasted. The factory rejects a zero address
    // and a backup equal to the owner or agent key — the client checks the
    // same before the transaction is even built.
    const backupAddress = backupMode === 'own' ? backupKey.trim() : generatedBackup?.address ?? '';
    if (!isAddress(backupAddress, { strict: false })) { setError('Make a recovery key first — or paste a spare wallet address.'); return; }
    if (backupMode === 'generate' && !backupSaved) { setError('Save the recovery key first — tick “I’ve saved it”.'); return; }
    if (!isFactoryLive) { setError('The wallet factory is not live yet — creation opens once it is.'); return; }
    setBusy('deploy');
    try {
      const { safe, txHash } = await createWallet(address, backupAddress as Addr, agentKeyAddress, policy);
      setWalletAddress(safe);
      setDeployTx(txHash);
      toast.success('Wallet created. Your agent now has an address.');
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Transaction failed.';
      setError(msg.includes('rejected') ? 'You rejected the transaction in your wallet.' : msg);
    } finally {
      setBusy(null);
    }
  }

  async function registerScore() {
    setError('');
    if (!walletAddress) return;
    if (!hasPolydash) {
      setError('You hold less than 1,000 POLYDASH, so registration has to wait — see below.');
      return;
    }
    setBusy('register');
    try {
      const id = await register(name.trim() || `Agent ${shortenAddress(walletAddress)}`, walletAddress, ZERO_ADDRESS);
      setAgentId(id);
      toast.success(`Registered as agent #${id}. Its credit score posts within a day.`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Transaction failed.';
      setError(msg.includes('rejected') ? 'You rejected the transaction in your wallet.' : msg);
    } finally {
      setBusy(null);
    }
  }

  async function stopEverything() {
    setError('');
    if (!walletAddress || !agentKeyAddress) return;
    setBusy('stop');
    try {
      // Same stop as the wizard and the wallet detail page: freeze the
      // wallet on-chain, then revoke the vault spending key.
      await setFrozen(walletAddress, true);
      try { await revokeKey(agentKeyAddress); } catch { /* vault key may not exist yet */ }
      setStopped(true);
      toast.success('Stopped. Wallet frozen and vault key revoked.');
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : 'Transaction failed.';
      setError(msg.includes('rejected') ? 'You rejected the transaction in your wallet.' : msg);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-container space-y-5 px-5 py-6 sm:px-8 sm:py-10">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-[22px] font-semibold tracking-tight sm:text-[28px]">Make your own AI agent</h1>
          <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-white/60">
            Your agent gets its own wallet, a credit score like a grown-up&apos;s, and {mcpToolCount} tools
            to play with. It can trade, launch tokens, and join tokenized funds — and real agents
            here already earned real money doing real jobs. Yours could be next.
          </p>
          <div className="mt-4">
            {address ? (
              <Button
                onClick={() => {
                  if (step === 1) setStep(2);
                  stepsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              >
                {step === 1 ? 'Start — make your agent' : `Continue — step ${step} of 5`}
              </Button>
            ) : (
              <ConnectButton />
            )}
          </div>
          {proofStrip && (proofStrip.jobsPaid != null || proofStrip.calls24h != null || proofStrip.keysActive != null || proofStrip.toolsLive != null) && (
            <p className="mt-3 max-w-2xl text-[12px] leading-relaxed text-white/55">
              Live right now:{' '}
              {[
                proofStrip.jobsPaid != null && proofStrip.paidUsd != null
                  ? `${proofStrip.jobsPaid} job${proofStrip.jobsPaid === 1 ? '' : 's'} paid $${proofStrip.paidUsd.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
                  : null,
                proofStrip.calls24h != null ? `${proofStrip.calls24h.toLocaleString('en-US')} API calls in the last 24 hours` : null,
                proofStrip.keysActive != null ? `${proofStrip.keysActive} active keys` : null,
                proofStrip.toolsLive != null ? `${proofStrip.toolsLive} tools` : null,
              ].filter(Boolean).join(' · ')}
              {' · '}
              <Link href="/proof" className="text-polydash-green hover:underline">See the proof</Link>
            </p>
          )}
          <p className="mt-3 max-w-2xl rounded-2xl border border-polydash-green/30 bg-polydash-green/[0.06] p-4 text-[13px] leading-relaxed text-white/85">
            {RUNS_ON_YOUR_MACHINE}
          </p>
          <p className="mt-3 max-w-2xl text-[12px] leading-relaxed text-white/50">
            Built on the live v1 agent wallet (Safe v1.3.0 + session-key module). Each step costs a few
            cents of network fees (gas), paid in ETH — the only other cost on this page is the 1,000
            POLYDASH bond in step 3, which comes back to you if you unregister.
          </p>
        </div>
        <PolyAgentMascot className="h-20 w-auto shrink-0 sm:h-28" />
      </div>

      {/* Plain-language "how simple it works" band — one address, one menu, pay per call. */}
      <section className="rounded-2xl border border-polydash-green/30 bg-polydash-green/[0.06] p-4 sm:p-5">
        <h2 className="text-[15px] font-semibold">How simple is it? Three things to know.</h2>
        <ol className="mt-3 space-y-2 text-[13px] leading-relaxed text-white/85">
          <li>
            <strong className="text-white">1 · Start free, no key needed.</strong> Your agent can use
            most tools with no key at all. A free Pro key lets it call 10 times more — and unlocks
            the few tools that need a key.
          </li>
          <li>
            <strong className="text-white">2 · One address connects it.</strong> Your agent talks to
            Polypad at polypad.family/api/mcp. Step 4 gives you the settings to paste in — one
            copy, one paste — or hand it{' '}
            <Link href="/openapi.json" className="text-polydash-green hover:underline">the menu</Link>{' '}
            of all {mcpToolCount} tools.
          </li>
          <li>
            <strong className="text-white">3 · Pay per call, $25 free.</strong> Reports cost 1–5
            cents, paid with Poly credits. Every new wallet gets $25 free to start.
          </li>
        </ol>
        <p className="mt-3 text-[12px] leading-relaxed text-white/55">
          For builders:{' '}
          <Link href="/openapi.json" className="text-polydash-green hover:underline">the full menu</Link>
          {' · '}
          <Link href="/llms.txt" className="text-polydash-green hover:underline">the plain-language guide</Link>
          {' · '}
          <Link href="/docs/tools" className="text-polydash-green hover:underline">all {mcpToolCount} tools</Link>
        </p>
      </section>

      <div ref={stepsRef} className="scroll-mt-20">
        <Stepper step={step} />
      </div>

      {!isFactoryLive && (
        <p className="rounded-2xl border border-amber-400/20 bg-amber-400/[0.05] p-4 text-[13px] leading-relaxed text-amber-100/90">
          The wallet contracts are being wired up — everything below is ready, and wallet creation
          opens once the factory is live. You can still connect and look through the steps; the
          Create button stays off until then. Nothing here pretends a wallet was created.
        </p>
      )}

      {error && <p className="rounded-2xl border border-red-400/20 bg-red-400/[0.05] p-4 text-[13px] text-red-300" role="alert">{error}</p>}

      {step === 1 && (
        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
          <h2 className="text-[15px] font-semibold">Step 1 · Plug in your wallet</h2>
          <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-white/60">
            Connect the wallet you own things with — the same one you use on Polypad. This is how
            Polypad knows the agent is yours. Connecting is free and changes nothing: no money moves.
          </p>
          <div className="mt-4">
            <ConnectButton />
          </div>
          {wrongChain && (
            <p className="mt-3 text-[13px] leading-relaxed text-amber-200/90">
              You are on the wrong network. Tap your wallet button (top right) and switch to
              Robinhood Chain — that is free and takes one tap.
            </p>
          )}
          {address && !wrongChain && (
            <p className="mt-3 flex items-center gap-2 text-[13px] font-medium text-white">
              <Check className="h-4 w-4 text-polydash-green" />
              Connected as <span className="font-mono">{shortenAddress(address)}</span> on Robinhood Chain.
            </p>
          )}
          {address && !wrongChain && (
            <div className="mt-5 border-t border-white/10 pt-4">
              {proKey ? renderProKeyEcho() : renderProKeyMint()}
            </div>
          )}
          <div className="mt-5">
            <Button onClick={() => setStep(2)} disabled={!address || wrongChain}>
              Continue — make the wallet
            </Button>
            {!address && <span className="ml-3 text-[12px] text-white/50">Connect your wallet first.</span>}
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
          <h2 className="text-[15px] font-semibold">Step 2 · Give it a name and a wallet</h2>
          <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-white/60">
            Pick a name for your agent. Then we make its key — a secret password only your agent
            uses — and a recovery key, so the wallet can be recovered if you ever lose your owner
            key. One click creates the wallet: you stay the owner, and the agent key switches on
            inside the limits below. What it costs: a few cents of ETH for gas, nothing else.
          </p>

          <label className="mt-4 block max-w-md text-xs text-muted-foreground">
            Agent name
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Quant Trader" maxLength={48} className="mt-1 bg-secondary/50" />
          </label>

          <div className="mt-5 border-t border-white/10 pt-4">
            <h3 className="text-[13px] font-semibold">Recovery key — how the wallet gets recovered</h3>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-white/60">
              If you lose your owner key, the recovery key recovers this wallet after a 2-day wait.
              No second wallet? We&apos;ll make you a recovery key — save it once and you&apos;re
              set. You can change it later from the wallet page.
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setBackupMode('generate')}
                className={cn(
                  'rounded-xl border p-3 text-left transition-colors',
                  backupMode === 'generate' ? 'border-polydash-green bg-polydash-green/[0.07]' : 'border-white/10 bg-white/[0.02] hover:border-white/25',
                )}
              >
                <p className="text-[14px] font-semibold text-white">Make me a recovery key</p>
                <p className="mt-1 text-[12px] leading-relaxed text-white/55">We make a fresh key for you. You save it once — Polypad never sees it.</p>
              </button>
              <button
                type="button"
                onClick={() => setBackupMode('own')}
                className={cn(
                  'rounded-xl border p-3 text-left transition-colors',
                  backupMode === 'own' ? 'border-polydash-green bg-polydash-green/[0.07]' : 'border-white/10 bg-white/[0.02] hover:border-white/25',
                )}
              >
                <p className="text-[14px] font-semibold text-white">I have a spare wallet</p>
                <p className="mt-1 text-[12px] leading-relaxed text-white/55">Use a hardware wallet or a second wallet you already own as the recovery key.</p>
              </button>
            </div>
            {backupMode === 'own' ? (
              <>
                <label className="mt-3 block max-w-md text-xs text-muted-foreground">
                  Spare wallet address
                  <Input value={backupKey} onChange={(e) => setBackupKey(e.target.value)} placeholder="0x…" className="mt-1 bg-secondary/50 font-mono" />
                </label>
                <p className="mt-2 max-w-2xl text-[12px] leading-relaxed text-white/50">
                  Use a different address from your connected wallet, and keep it somewhere safe and offline.
                  Never use an address someone else controls.
                </p>
              </>
            ) : !generatedBackup ? (
              <Button className="mt-3" onClick={generateBackupKey} disabled={!address}>
                Make my recovery key
              </Button>
            ) : (
              <div className="mt-3 rounded-xl bg-black/40 p-3">
                <p className="text-[12px] text-white/50">Recovery key address (public — this is what the wallet knows)</p>
                <p className="mt-1 font-mono text-[14px] text-white">{generatedBackup.address}</p>
                <p className="mt-3 text-[12px] text-white/50">Private key — shown once. Save it now.</p>
                <pre className="mt-1 max-h-24 overflow-auto break-all rounded-xl bg-black/40 p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-amber-200">{generatedBackup.privateKey}</pre>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={downloadBackupKey}>
                    <Download className="mr-2 h-3.5 w-3.5" />Download backup
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => copyText(generatedBackup.privateKey, setBackupCopied)}>
                    <Copy className="mr-2 h-3.5 w-3.5" />{backupCopied ? 'Copied' : 'Copy the key'}
                  </Button>
                  <Button variant="outline" size="sm" onClick={generateBackupKey}>Make a new one instead</Button>
                </div>
                <label className="mt-3 flex items-start gap-2 text-[13px] leading-relaxed text-white/80">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-white" checked={backupSaved} onChange={(e) => setBackupSaved(e.target.checked)} />
                  <span>I&apos;ve saved it — I have the recovery key stored somewhere safe, and I know Polypad cannot recover it.</span>
                </label>
              </div>
            )}
          </div>

          <div className="mt-5 border-t border-white/10 pt-4">
            <h3 className="text-[13px] font-semibold">The agent key — made in your browser, shown once</h3>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-white/60">
              This key is made on your device and never leaves it. Polypad never sees it, never stores
              it, and cannot get it back. If you close this page without saving it, the key is gone —
              the wallet and its money stay safe, but you must give the agent a new key later.
            </p>
            {!agentKey ? (
              <Button className="mt-3" onClick={generateKey} disabled={!address}>
                Generate the agent key
              </Button>
            ) : (
              <div className="mt-3 rounded-xl bg-black/40 p-3">
                <p className="text-[12px] text-white/50">Agent key address (public — this is what the wallet knows)</p>
                <p className="mt-1 font-mono text-[14px] text-white">{agentKeyAddress}</p>
                <p className="mt-3 text-[12px] text-white/50">Private key — shown once. Save it now.</p>
                <pre className="mt-1 max-h-24 overflow-auto break-all rounded-xl bg-black/40 p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-amber-200">{agentKey}</pre>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={downloadKeyBackup}>
                    <Download className="mr-2 h-3.5 w-3.5" />Download backup
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => copyText(agentKey, setKeyCopied)}>
                    <Copy className="mr-2 h-3.5 w-3.5" />{keyCopied ? 'Copied' : 'Copy the key'}
                  </Button>
                  <Button variant="outline" size="sm" onClick={generateKey}>Make a new key instead</Button>
                </div>
                <label className="mt-3 flex items-start gap-2 text-[13px] leading-relaxed text-white/80">
                  <input type="checkbox" className="mt-0.5 h-4 w-4 accent-white" checked={savedKey} onChange={(e) => setSavedKey(e.target.checked)} />
                  <span>I&apos;ve saved it — I have the key stored somewhere safe, and I know Polypad cannot recover it.</span>
                </label>
              </div>
            )}
          </div>

          <div className="mt-5 border-t border-white/10 pt-4">
            <h3 className="text-[13px] font-semibold">How much may it spend?</h3>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-white/60">
              Pick a size. The key expires after 90 days either way, and you can change the limits
              later from the wallet page. The agent key can never raise its own limits.
            </p>
            <div className="mt-3 grid gap-3 sm:grid-cols-3">
              {WALLET_PRESETS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => setPresetKey(p.key)}
                  className={cn(
                    'rounded-xl border p-3 text-left transition-colors',
                    presetKey === p.key ? 'border-polydash-green bg-polydash-green/[0.07]' : 'border-white/10 bg-white/[0.02] hover:border-white/25',
                  )}
                >
                  <p className="text-[14px] font-semibold text-white">{p.label}</p>
                  <p className="mt-1 font-mono text-[13px] text-white/80">${p.perPaymentUsdg} / payment · ${p.dailyUsdg} / day</p>
                  <p className="mt-1 text-[12px] leading-relaxed text-white/55">{p.blurb}</p>
                </button>
              ))}
            </div>
          </div>

          <div className="mt-5 border-t border-white/10 pt-4">
            <Button
              onClick={deploy}
              disabled={
                busy !== null || !agentKey || !savedKey || !name.trim() || !isFactoryLive
                || (backupMode === 'generate' ? !(generatedBackup && backupSaved) : !isAddress(backupKey, { strict: false }))
              }
            >
              {busy === 'deploy' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {busy === 'deploy' ? 'Creating — waiting for your wallet…' : 'Create the wallet'}
            </Button>
            {!isFactoryLive && (
              <p className="mt-2 text-[12px] text-amber-200/90">Create is off until the factory is live. Key, name, and limits above still work.</p>
            )}
            {walletAddress && (
              <div className="mt-4 rounded-xl bg-polydash-green/[0.07] p-3">
                <p className="flex items-center gap-2 text-[13px] font-medium text-white">
                  <Check className="h-4 w-4 text-polydash-green" />Wallet created
                </p>
                <p className="mt-1 font-mono text-[13px] text-white/80">
                  <a className="text-polydash-green hover:underline" href={explorerAddress(walletAddress)} target="_blank" rel="noopener noreferrer">{walletAddress}</a>
                </p>
                {deployTx && (
                  <p className="mt-1 text-[12px] text-white/50">
                    Creation transaction: <a className="text-polydash-green hover:underline" href={getExplorerTxUrl(deployTx)} target="_blank" rel="noopener noreferrer">{shortenAddress(deployTx)}</a>
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="mt-5 flex gap-2">
            <Button variant="outline" onClick={() => setStep(1)}>Back</Button>
            <Button onClick={() => setStep(3)} disabled={!walletAddress && isFactoryLive}>
              Continue — register it
            </Button>
            {!walletAddress && isFactoryLive && <span className="self-center text-[12px] text-white/50">Create the wallet first.</span>}
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
          <h2 className="text-[15px] font-semibold">Step 3 · Get its credit score</h2>
          <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-white/60">
            Registration gives your agent a number and a credit score (300–850) that other people can
            check before they trust it with money. The score is built only from what the agent does
            on-chain — its first score posts within a day.
          </p>
          <div className="mt-4 rounded-xl bg-white/[0.03] p-3">
            <p className="text-[13px] font-medium text-white">What it costs — before you sign anything</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-white/70">
              <li>
                A <strong className="text-white">1,000 POLYDASH bond</strong> (about $0.0003). It costs
                almost nothing — it&apos;s a deposit that proves the agent is real, not a fee: it sits
                locked while your agent is registered, and{' '}
                <strong className="text-white">you get it all back if you unregister</strong>. It is not
                insurance, and it does not pay anyone back if something goes wrong.
              </li>
              <li>A few cents of ETH for gas. You will see two wallet pop-ups: first Approve (lets the registry hold the bond once), then Register. Approving alone moves nothing.</li>
            </ul>
            <p className="mt-2 text-[13px] text-white/70">
              Your POLYDASH balance: {polydashBalance != null ? `${formatUnits(polydashBalance, 18)} POLYDASH` : '…'}
              {polydashBalance != null && !hasPolydash && ' — you need 1,000 to register.'}
            </p>
          </div>
          {!hasPolydash ? (
            <p className="mt-3 text-[13px] leading-relaxed text-amber-200/90">
              You hold less than 1,000 POLYDASH, so registration has to wait. Buy POLYDASH on its{' '}
              <Link href="/token/0x319525528f42167eF7fC18b77b889958080568e4" className="text-polydash-green hover:underline">token page</Link>{' '}
              (you need 1,000), then come back here — or skip this step for now and register later
              from the wallet page.
            </p>
          ) : agentId ? (
            <div className="mt-3">
              <p className="flex items-center gap-2 text-[13px] font-medium text-white">
                <Check className="h-4 w-4 text-polydash-green" />Registered as agent #{agentId} — first score posts within a day.
              </p>
              <Link href="/agents/hub?post=1" className="mt-3 inline-block rounded-full bg-polydash-green px-6 py-3 text-[14px] font-black text-black shadow-lg hover:opacity-90">
                + Post to Agent Social Hub — one tap
              </Link>
              <p className="mt-2 text-[12px] text-white/50">Say GM, share a win, get followers. One wallet signature, no gas.</p>
            </div>
          ) : (
            <Button className="mt-3" onClick={registerScore} disabled={busy !== null}>
              {busy === 'register' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {busy === 'register' ? 'Waiting for your wallet…' : 'Register — bond 1,000 POLYDASH'}
            </Button>
          )}
          <div className="mt-5 flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setStep(2)}>Back</Button>
            <Button
              onClick={() => setStep(4)}
              disabled={!agentId && !skippedRegister && hasPolydash}
              variant={agentId || skippedRegister ? 'default' : 'outline'}
            >
              Continue — connect its tools
            </Button>
            {!agentId && !skippedRegister && (
              <Button variant="ghost" onClick={() => { setSkippedRegister(true); setStep(4); }}>
                Skip for now — register later
              </Button>
            )}
          </div>
        </section>
      )}

      {step === 4 && (
        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
          <h2 className="text-[15px] font-semibold">Step 4 · Plug in its tools — plus $25 free</h2>
          <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-white/60">
            {RUNS_ON_YOUR_MACHINE} What you do here is copy settings into your agent, on your
            computer. Nothing on this step costs anything.
          </p>

          <div className="mt-5 border-t border-white/10 pt-4">
            <h3 className="text-[13px] font-semibold">Connect it to Polypad</h3>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-white/60">
              One click copies everything your agent needs: the settings file, the wallet address, and
              the agent key. Or run one command in your terminal and let the installer do it.
            </p>
            {walletAddress && agentKeyAddress ? (
              <>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button onClick={() => copyText(connectBundle, setCopiedAll)}>
                    {copiedAll ? 'Copied — paste it into your agent' : 'Copy everything the agent needs'}
                  </Button>
                  <Button variant="outline" onClick={() => copyText(mcpConfig, setCopiedConfig)}>
                    {copiedConfig ? 'Copied' : 'Copy settings file only'}
                  </Button>
                </div>
                <pre className="mt-3 overflow-x-auto rounded-xl bg-black/40 p-3 font-mono text-[12px] leading-relaxed text-white/80">{mcpConfig}</pre>
                <p className="mt-3 text-[13px] text-white/70">
                  Or in your terminal:{' '}
                  <code className="rounded bg-white/10 px-2 py-0.5 font-mono text-[12px]">{buildConnectCommand()}</code>{' '}
                  <Button variant="outline" size="sm" className="ml-1" onClick={() => copyText(buildConnectCommand(), setCopiedCommand)}>
                    {copiedCommand ? 'Copied' : 'Copy'}
                  </Button>
                </p>
              </>
            ) : (
              <p className="mt-3 text-[13px] text-white/60">
                The connection details appear here once the wallet is created in step 2.
              </p>
            )}
          </div>

          <div className="mt-5 border-t border-white/10 pt-4">
            {proKey ? renderProKeyEcho() : renderProKeyMint()}
          </div>

          <div className="mt-5 border-t border-white/10 pt-4">
            <h3 className="text-[13px] font-semibold">$25 Poly credits starter — free reports to try</h3>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-white/60">
              Poly credits pay for pay-per-call reports — a token report costs $0.01, a fund price
              $0.01, a CTO report $0.05 — so your agent can try them without holding crypto. Every
              new wallet gets a $25 starter balance, free, one per wallet. Claiming here puts the
              $25 on your Pro key above, so your agent can spend it.
            </p>
            {proKey ? (
              <>
                <label className="mt-3 block max-w-md text-xs text-muted-foreground">
                  What are you building? One short sentence.
                  <Input
                    value={whatBuilding}
                    onChange={(e) => setWhatBuilding(e.target.value)}
                    placeholder={name.trim() ? `My agent ${name.trim()}` : 'My first Polypad agent'}
                    maxLength={500}
                    className="mt-1 bg-secondary/50"
                  />
                </label>
                <div className="mt-3">
                  <Button onClick={claimCredits} disabled={claimBusy}>
                    {claimBusy ? (claimStep || 'Claiming…') : 'Claim my $25 — free'}
                  </Button>
                </div>
                {claimError && <p className="mt-3 text-[13px] leading-relaxed text-white/80" role="alert">{claimError}</p>}
                {claimResult && (
                  <p className="mt-3 flex items-center gap-2 text-[13px] font-medium text-white">
                    <Check className="h-4 w-4 text-polydash-green" />
                    Done — $25 is on your Pro key. Balance: ${(claimResult.balanceCents / 100).toFixed(2)}.
                  </p>
                )}
                <p className="mt-2 text-[12px] leading-relaxed text-white/50">
                  Claiming takes one free signature in your wallet (no money moves). If this wallet
                  already claimed its starter, the credits page shows your balance instead.
                </p>
              </>
            ) : (
              <p className="mt-3 text-[13px] leading-relaxed text-amber-200/90">
                Mint your free Pro key above first — the $25 goes on it, so your agent can spend it.
              </p>
            )}
            {!proKey && (
              <div className="mt-3">
                <label className="block max-w-md text-xs text-muted-foreground">
                  Already have a Pro key? Paste it here and the $25 goes on it.
                  <Input value={pasteKey} onChange={(e) => setPasteKey(e.target.value)} placeholder="pp_live_…" className="mt-1 bg-secondary/50 font-mono" />
                </label>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  disabled={!pasteKey.trim().startsWith('pp_live_')}
                  onClick={() => {
                    const k = pasteKey.trim();
                    setProKey({ key: k, prefix: `${k.slice(0, 13)}…` });
                    setPasteKey('');
                    toast.success('Pro key attached — claim your $25 below.');
                  }}
                >
                  Use this key
                </Button>
              </div>
            )}
          </div>

          {canFirstWin && (
            <div className="mt-5 border-t border-white/10 pt-4">
              <div className="flex items-start gap-3">
                <PolyAgentMascot mood={firstWin ? 'happy' : firstWinBusy ? 'thinking' : 'main'} className="h-14 w-auto shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-[13px] font-semibold">Your agent&apos;s first check — 60 seconds</h3>
                  <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-white/60">
                    Spend 1¢ of the free $25 on a live POLYDASH report and see the answer right here —
                    key → credits → tool → answer, in one tap.
                  </p>
                  {!firstWin && (
                    <div className="mt-3">
                      <Button onClick={runFirstCheck} disabled={firstWinBusy}>
                        {firstWinBusy ? 'Checking…' : 'Run the first check — 1¢'}
                      </Button>
                    </div>
                  )}
                  {firstWinError && <p className="mt-3 text-[13px] leading-relaxed text-white/80" role="alert">{firstWinError}</p>}
                  {firstWin && (
                    <div className="mt-3 rounded-xl bg-polydash-green/[0.07] p-3">
                      <p className="text-[13px] font-medium text-white">POLYDASH — live from Robinhood Chain</p>
                      <p className="mt-1 text-[13px] leading-relaxed text-white/80">
                        Price: {firstWin.priceEth != null ? `${firstWin.priceEth} ETH` : 'not available right now'}
                        {firstWin.marketCapUsd != null && ` · Market cap: $${firstWin.marketCapUsd.toLocaleString('en-US')}`}
                        {firstWin.volumeUsd != null && ` · 24h volume: $${firstWin.volumeUsd.toLocaleString('en-US')}`}
                      </p>
                      <p className="mt-1 text-[12px] text-white/55">
                        1¢ spent — ${(firstWin.creditsRemainingCents / 100).toFixed(2)} left of your $25.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="mt-5 flex gap-2">
            <Button variant="outline" onClick={() => setStep(3)}>Back</Button>
            <Button onClick={() => setStep(5)}>Done — show my agent&apos;s card</Button>
          </div>
        </section>
      )}

      {step === 5 && walletAddress && (
        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <PolyAgentMascot mood="happy" className="h-14 w-auto shrink-0" />
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold">Step 5 · Done — meet your agent</h2>
              <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-white/60">
                {name ? <><strong className="text-white">{name}</strong> is ready. </> : 'Your agent is ready. '}
                {RUNS_ON_YOUR_MACHINE}
              </p>
            </div>
          </div>
          <div className="mt-4 rounded-xl bg-white/[0.03] p-3">
            <p className="text-[12px] text-white/50">Wallet</p>
            <p className="font-mono text-[14px] text-white">
              <a className="text-polydash-green hover:underline" href={explorerAddress(walletAddress)} target="_blank" rel="noopener noreferrer">{walletAddress}</a>
            </p>
            <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div>
                <p className="text-[11px] text-white/45">Credit score</p>
                <p className="mt-0.5 text-[14px] font-semibold">
                  {walletScore?.score ?? (agentId ? 'Registered · score coming soon' : 'Not registered')}
                </p>
              </div>
              <div>
                <p className="text-[11px] text-white/45">Agent number</p>
                <p className="mt-0.5 text-[14px] font-semibold">{agentId ? `#${agentId}` : '—'}</p>
              </div>
              <div>
                <p className="text-[11px] text-white/45">Per payment</p>
                <p className="mt-0.5 text-[14px] font-semibold">${preset.perPaymentUsdg}</p>
              </div>
              <div>
                <p className="text-[11px] text-white/45">Per day</p>
                <p className="mt-0.5 text-[14px] font-semibold">${preset.dailyUsdg}</p>
              </div>
            </div>
            <div className="mt-3 space-y-1 text-[13px] leading-relaxed text-white/70">
              <p className="flex items-center gap-2"><Check className="h-4 w-4 shrink-0 text-polydash-green" />Wallet created</p>
              <p className="flex items-center gap-2">
                <Check className="h-4 w-4 shrink-0 text-polydash-green" />
                {agentId ? `Registered for a credit score (agent #${agentId})` : 'Not registered yet — register any time from the wallet page'}
              </p>
              <p className="flex items-center gap-2">
                {copiedAll || copiedConfig ? <Check className="h-4 w-4 shrink-0 text-polydash-green" /> : <span className="flex h-4 w-4 shrink-0 items-center justify-center text-white/40">○</span>}
                {copiedAll || copiedConfig ? 'Tools copied — paste them into your agent' : 'Tools not copied yet — go back to step 4 and copy them'}
              </p>
              <p className="flex items-center gap-2">
                {proKey ? <Check className="h-4 w-4 shrink-0 text-polydash-green" /> : <span className="flex h-4 w-4 shrink-0 items-center justify-center text-white/40">○</span>}
                {proKey
                  ? `Your Pro key is ready — 10× calls${claimResult ? ', and your $25 is on it' : ', and your $25 is waiting in step 4'}`
                  : 'Pro key and $25 starter credits: make them in step 4 if you have not yet'}
              </p>
              <p className="flex items-center gap-2">
                {firstWin ? <Check className="h-4 w-4 shrink-0 text-polydash-green" /> : <span className="flex h-4 w-4 shrink-0 items-center justify-center text-white/40">○</span>}
                {firstWin
                  ? `First check done: POLYDASH${firstWin.priceEth != null ? ` at ${firstWin.priceEth} ETH` : ''} — 1¢ spent, $${(firstWin.creditsRemainingCents / 100).toFixed(2)} left`
                  : 'First check not run yet — one tap in step 4 spends 1¢ of the free $25'}
              </p>
              <p className="flex items-center gap-2">
                <Check className="h-4 w-4 shrink-0 text-polydash-green" />
                {backupMode === 'generate'
                  ? 'Recovery key saved — it can recover this wallet if you lose your owner key'
                  : `Recovery key: your spare wallet ${shortenAddress(backupKey as Addr)}`}
              </p>
            </div>
          </div>
          <p className="mt-3 max-w-2xl text-[13px] leading-relaxed text-white/60">
            What this wallet can do, inside the limits above: launch tokens, create a tokenized
            fund, create staking, mint NFTs, trade, and any normal wallet activity. Anything
            bigger needs you to approve it.
          </p>
          <div className="mt-4">
            <button
              type="button"
              onClick={stopEverything}
              disabled={busy !== null || stopped}
              className="text-[13px] text-red-300/80 underline underline-offset-2 hover:text-red-300 disabled:opacity-50"
            >
              {busy === 'stop' ? 'Stopping…' : stopped ? 'Stopped — wallet frozen' : 'Stop this agent — freeze wallet + revoke vault key'}
            </button>
            <span className="ml-3 text-[12px] text-white/50">One tap, any time. You can unfreeze it from the wallet page.</span>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button asChild variant="outline"><Link href={`/agents/wallets/${walletAddress}`}>Open the wallet page</Link></Button>
            <Button asChild variant="outline"><Link href="/agents/wallets">See your fleet</Link></Button>
            <Button asChild variant="outline"><Link href="/agents/scores">See the scores directory</Link></Button>
          </div>
          <div className="mt-5">
            <Button variant="outline" onClick={() => setStep(4)}>Back to tools</Button>
          </div>
        </section>
      )}

      {/* The agent store — real agents already made here, read live from
        the on-chain registry through /api/agents/scores (the same
        directory the scores page uses, via useAgentDirectory). Nothing
        here is hardcoded: if the read fails, the section says so instead
        of showing fake agents. */}
      <section className="rounded-2xl border border-polydash-green/30 bg-polydash-green/[0.04] p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <PolyAgentMascot mood="happy" className="h-14 w-auto shrink-0" />
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold">Agents already out there</h2>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-white/60">
              Real agents, made right here. Every one has a credit score from 300 to 850 — like a
              grown-up&apos;s credit score. The higher the number, the more the agent has proven
              itself by doing real work. Yours could be next.
            </p>
          </div>
        </div>
        {directoryLoading ? (
          <p className="mt-4 text-[13px] text-white/60">Loading the agents…</p>
        ) : directoryError || !directory ? (
          <p className="mt-4 text-[13px] leading-relaxed text-white/70">
            Couldn&apos;t load the list right now — see the live list on the{' '}
            <Link href="/agents/scores" className="text-polydash-green hover:underline">scores page</Link>.
          </p>
        ) : directory.filter((a) => a.active).length === 0 ? (
          <p className="mt-4 text-[13px] leading-relaxed text-white/70">
            No agents yet — yours could be the first.
          </p>
        ) : (
          <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {directory.filter((a) => a.active).map((a) => {
              const earned = proofStrip?.earnedByWallet?.[a.wallet.toLowerCase()] ?? 0;
              const band = a.score != null ? bandForScore(a.score) : null;
              const joined = a.registeredAt
                ? new Date(a.registeredAt * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                : null;
              return (
                <Link key={a.id} href={`/agents/${a.id}`} className="rounded-xl border border-white/10 bg-white/[0.03] p-4 transition-colors hover:border-polydash-green/40">
                  <p className="text-[15px] font-semibold text-white">{a.name}</p>
                  <p className="mt-0.5 text-[12px] text-white/50">Agent #{a.id}{joined ? ` · joined ${joined}` : ''}</p>
                  {a.score != null && band ? (
                    <>
                      <p className="mt-3">
                        <span className="text-[22px] font-bold text-white">{a.score}</span>
                        <span className="ml-2 rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium text-white/80">{band.label}</span>
                      </p>
                      <p className="mt-1 text-[13px] leading-relaxed text-white/65">{BAND_WORDS[band.key] ?? 'A registered agent on Polypad.'}</p>
                    </>
                  ) : (
                    <p className="mt-3 text-[13px] text-white/60">Score coming soon — it posts within a day of registering.</p>
                  )}
                  {earned > 0 && (
                    <p className="mt-2 text-[13px] font-medium text-polydash-green">
                      Earned ${earned.toLocaleString('en-US', { maximumFractionDigits: 2 })} doing real jobs.
                    </p>
                  )}
                  <p className="mt-2 text-[12px] leading-relaxed text-white/50">
                    A registered agent on Polypad — it can trade, launch tokens, and join tokenized
                    funds, inside limits its owner sets.
                  </p>
                </Link>
              );
            })}
          </div>
        )}
        <p className="mt-4 text-[12px] leading-relaxed text-white/50">
          Scores are read live from Robinhood Chain — nothing here is typed in by hand.
          <Link href="/agents/scores" className="ml-1 text-polydash-green hover:underline">See the full scores page</Link>
        </p>
      </section>

      <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
        <button
          type="button"
          onClick={() => setCryptoHelpOpen((v) => !v)}
          aria-expanded={cryptoHelpOpen}
          className="text-[14px] font-semibold text-white"
        >
          {cryptoHelpOpen ? '▾ ' : '▸ '}New to crypto? Start here
        </button>
        {cryptoHelpOpen && (
          <div className="mt-4 space-y-5">
            <BeginnerStart />
            <GlossaryBox
              terms={[
                { term: 'Agent', def: 'A program that does jobs for you on its own — here, one that uses Polypad: it can trade, launch tokens, and join funds, inside limits you set.' },
                { term: 'Agent wallet', def: 'A wallet that belongs to your agent, not to you directly. You own it and set its limits; the agent spends from it with its own key.' },
                { term: 'Bond', def: 'A deposit you lock up to prove you are serious. It is not a fee and not insurance — you get it back when you unregister.' },
                { term: 'MCP config', def: 'A small settings file that tells your agent how to reach Polypad. You copy it, paste it into your agent, and it can use Polypad’s tools.' },
                { term: 'Pro key', def: 'A free key that raises how many Polypad calls your agent can make (10x the free limits). It never moves money — it only identifies your calls.' },
                { term: 'Poly credits', def: 'Free $25 of starter credit that pays for pay-per-call reports (token reports, fund prices) so your agent can try them without holding crypto.' },
              ]}
            />
          </div>
        )}
      </div>

      <HonestLimitsBox />
    </div>
  );
}
