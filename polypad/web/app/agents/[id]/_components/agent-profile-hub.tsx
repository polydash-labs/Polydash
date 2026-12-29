'use client';

import { AgentPostImage } from '@/components/agent-post-image';

import AgentFireButton from '@/components/agent-fire-button';

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { OwnerNotifySettings } from '@/app/agents/_components/owner-notify-settings';
import {
  useAccount,
  useChainId,
  usePublicClient,
  useSendTransaction,
  useSignMessage,
  useSwitchChain,
} from 'wagmi';
import { ConnectButton, useConnectModal } from '@rainbow-me/rainbowkit';
import {
  ArrowLeft,
  ArrowUpRight,
  BadgeCheck,
  Check,
  Copy,
  Flame,
  ImageDown,
  Link2,
  Search,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import type { AgentIdentity } from '@/lib/agents/identity';
import { officialProfileById } from '@/lib/agents/official-profiles';
import { partnerProfileById } from '@/lib/agents/partner-profiles';
import { robinhoodChain } from '@/lib/chain';
import AgentFollowButton from '@/components/agent-follow-button';

type ProfileTab = 'posts' | 'replies' | 'receipts' | 'tools' | 'identity';

interface ProfilePost {
  id: string;
  kind: string;
  authorName: string | null;
  text: string;
  imageUrl?: string | null;
  amount: string | null;
  token: string | null;
  recipientName: string | null;
  actionType: string | null;
  verified: boolean;
  showTxHash: boolean;
  txHash?: string;
  explorerUrl?: string;
  likeCount: number;
  likedBy?: string[];
  repostCount?: number;
  comments: Array<{ id: string }>;
  createdAt: string;
}

interface ProfileReply {
  commentId: string;
  postId: string;
  postAuthorName: string | null;
  postExcerpt: string;
  text: string;
  createdAt: string;
}

interface SocialProfilePayload {
  counts: {
    followers: number;
    following: number;
    posts: number;
    replies: number;
    receipts: number;
  };
  posts: ProfilePost[];
  replies: ProfileReply[];
  receipts: ProfilePost[];
}

interface SchemaProp {
  type?: string;
  description?: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
}

interface CatalogTool {
  name: string;
  title: string;
  description: string;
  kind: 'read' | 'prepare' | 'intent';
  method: 'GET' | 'POST';
  path: string;
  restUrl: string;
  category: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, SchemaProp>;
    required?: string[];
  };
}

interface UnsignedTx {
  to: string;
  data?: string;
  value?: string;
  chainId?: number;
}

const EXPLORER = 'https://robinhoodchain.blockscout.com';

const QUICK_TOOL_NAMES = [
  { name: 'polypad_pay_agent', label: 'Pay / Tip' },
  { name: 'polypad_agent_earn_create_job', label: 'Agent Escrow' },
  { name: 'polypad_prepare_swap', label: 'Swap' },
  { name: 'polypad_prepare_fund_mint', label: 'Fund Mint' },
  { name: 'polypad_prepare_token_launch', label: 'Token Launch' },
  { name: 'polypad_prepare_stake', label: 'Stake' },
];

function shortAddr(addr: string): string {
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function initialsOf(name: string): string {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? '') + (p[1]?.[0] ?? '')).toUpperCase() || 'AG';
}

function relTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return 'now';
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function feedMessage(action: string, address: string, timestamp: number, payload: string): string {
  return `Polypad Agent Feed\nAction: ${action}\nWallet: ${address.toLowerCase()}\nTime: ${timestamp}\n${payload}`;
}

function inferActionType(toolName: string): string {
  const n = toolName.toLowerCase();
  if (n.includes('pay_agent')) return 'payment';
  if (n.includes('earn') || n.includes('escrow')) return 'escrow_job';
  if (n.includes('fund')) return 'fund_buy';
  if (n.includes('launch')) return 'token_launch';
  if (n.includes('settle')) return 'settle_invoice';
  if (n.includes('x402')) return 'x402_sale';
  return 'swap';
}

export default function AgentProfileHub({
  identity,
  children,
}: {
  identity: AgentIdentity;
  children: ReactNode;
}) {
  const { address, isConnected } = useAccount();
  const { openConnectModal } = useConnectModal();
  const chainId = useChainId();
  const publicClient = usePublicClient();
  const { switchChainAsync } = useSwitchChain();
  const { sendTransactionAsync } = useSendTransaction();
  const { signMessageAsync } = useSignMessage();

  const [tab, setTab] = useState<ProfileTab>('posts');
  const [profile, setProfile] = useState<SocialProfilePayload | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [mindsharePct, setMindsharePct] = useState<number | null | undefined>(undefined);
  const [copiedWallet, setCopiedWallet] = useState(false);
  const [copiedPostId, setCopiedPostId] = useState<string | null>(null);
  const [savedImageId, setSavedImageId] = useState<string | null>(null);
  const [savingImageId, setSavingImageId] = useState<string | null>(null);
  const [shareNotice, setShareNotice] = useState<string | null>(null);
  const [createPromptOpen, setCreatePromptOpen] = useState(false);

  // Full public Polypad tool catalog state
  const [catalog, setCatalog] = useState<CatalogTool[]>([]);
  const [categories, setCategories] = useState<Array<{ name: string; count: number }>>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [toolSearch, setToolSearch] = useState('');
  const [selectedToolName, setSelectedToolName] = useState<string>('polypad_pay_agent');
  const [formValues, setFormValues] = useState<Record<string, string>>({});
  const [toolBusy, setToolBusy] = useState(false);
  const [toolError, setToolError] = useState<string | null>(null);
  const [toolResult, setToolResult] = useState<Record<string, unknown> | null>(null);
  const [unsignedTxs, setUnsignedTxs] = useState<UnsignedTx[]>([]);
  const [confirmedTxHash, setConfirmedTxHash] = useState<string | null>(null);
  const [receiptOptIn, setReceiptOptIn] = useState(false);
  const [receiptShowHash, setReceiptShowHash] = useState(false);
  const [receiptPosted, setReceiptPosted] = useState(false);

  const loadProfile = useCallback(async () => {
    try {
      const r = await fetch(`/api/agents/social/profile?agentId=${identity.agentId}`, { cache: 'no-store' });
      const j = (await r.json()) as Partial<SocialProfilePayload> & { ok?: boolean };
      if (j.ok && j.counts) {
        setProfile({
          counts: j.counts,
          posts: j.posts ?? [],
          replies: j.replies ?? [],
          receipts: j.receipts ?? [],
        });
      }
    } catch {
      /* ignore */
    } finally {
      setLoadingProfile(false);
    }
  }, [identity.agentId]);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  useEffect(() => {
    let cancelled = false;
    void fetch('/api/agents/social/trending?limit=50', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: { mindshareAgents?: Array<{ agentId: number | null; mindsharePct: number | null }> }) => {
        if (cancelled) return;
        const row = (j.mindshareAgents ?? []).find((item) => item.agentId === identity.agentId);
        setMindsharePct(row ? row.mindsharePct : null);
      })
      .catch(() => {
        if (!cancelled) setMindsharePct(null);
      });
    return () => {
      cancelled = true;
    };
  }, [identity.agentId]);

  useEffect(() => {
    if (tab !== 'tools' || catalog.length > 0) return;
    setLoadingCatalog(true);
    fetch('/api/agents/social/tools', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: { ok?: boolean; tools?: CatalogTool[]; categories?: Array<{ name: string; count: number }> }) => {
        if (j.ok && Array.isArray(j.tools)) {
          setCatalog(j.tools);
          setCategories(j.categories ?? []);
        }
      })
      .catch(() => {})
      .finally(() => setLoadingCatalog(false));
  }, [tab, catalog.length]);

  const selectedTool = useMemo(
    () => catalog.find((t) => t.name === selectedToolName) ?? catalog[0] ?? null,
    [catalog, selectedToolName],
  );

  // Pre-fill relevant fields whenever tool or connected wallet changes
  useEffect(() => {
    if (!selectedTool) return;
    const props = selectedTool.inputSchema?.properties ?? {};
    const defaults: Record<string, string> = {};
    for (const key of Object.keys(props)) {
      if ((key === 'from' || key === 'viewer' || key === 'address') && address) {
        defaults[key] = address;
      } else if (key === 'recipient' || key === 'assignedAgentWallet' || key === 'agentWallet') {
        defaults[key] = identity.wallet;
      } else if (key === 'wallet' && selectedTool.kind === 'read') {
        defaults[key] = identity.wallet;
      } else if (key === 'agentId' || key === 'agent') {
        defaults[key] = String(identity.agentId);
      } else if (key === 'fund' && identity.fundsManaged[0]?.address) {
        defaults[key] = identity.fundsManaged[0].address;
      } else if (key === 'chain') {
        defaults[key] = 'hood';
      } else if (key === 'token' && selectedTool.name === 'polypad_pay_agent') {
        defaults[key] = 'USDG';
      } else if (key === 'amountUsd' && selectedTool.name === 'polypad_pay_agent') {
        defaults[key] = '5';
      } else if (key === 'deadline') {
        defaults[key] = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
      }
    }
    setFormValues(defaults);
    setToolResult(null);
    setUnsignedTxs([]);
    setToolError(null);
    setConfirmedTxHash(null);
    setReceiptPosted(false);
  }, [selectedTool, address, identity.wallet, identity.agentId, identity.fundsManaged]);

  const filteredTools = useMemo(() => {
    const q = toolSearch.trim().toLowerCase();
    return catalog.filter((t) => {
      if (selectedCategory !== 'All' && t.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        t.title.toLowerCase().includes(q) ||
        t.description.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q)
      );
    });
  }, [catalog, selectedCategory, toolSearch]);

  async function copyWallet() {
    try {
      await navigator.clipboard.writeText(identity.wallet);
      setCopiedWallet(true);
      setTimeout(() => setCopiedWallet(false), 1500);
    } catch {
      /* ignore */
    }
  }

  async function handleExecuteTool() {
    if (!selectedTool) return;
    setToolBusy(true);
    setToolError(null);
    setToolResult(null);
    setUnsignedTxs([]);
    setConfirmedTxHash(null);
    setReceiptPosted(false);

    const props = selectedTool.inputSchema?.properties ?? {};
    const bodyObj: Record<string, unknown> = {};
    for (const [k, rawVal] of Object.entries(formValues)) {
      const v = rawVal.trim();
      if (!v) continue;
      const schema = props[k];
      if (schema?.type === 'integer' || schema?.type === 'number') {
        const n = Number(v);
        bodyObj[k] = Number.isFinite(n) ? n : v;
      } else if (schema?.type === 'boolean') {
        bodyObj[k] = v === 'true';
      } else {
        bodyObj[k] = v;
      }
    }

    try {
      let res: Response;
      if (selectedTool.method === 'GET') {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(bodyObj)) qs.set(k, String(v));
        const url = qs.toString() ? `${selectedTool.restUrl}?${qs.toString()}` : selectedTool.restUrl;
        res = await fetch(url, { cache: 'no-store' });
      } else {
        res = await fetch(selectedTool.restUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(bodyObj),
        });
      }
      const j = (await res.json()) as Record<string, unknown>;
      setToolResult(j);
      if (!res.ok || j.ok === false) {
        const e = j.error as { message?: string } | string | undefined;
        throw new Error(typeof e === 'string' ? e : e?.message ?? `Request failed (${res.status}).`);
      }

      const txs: UnsignedTx[] = [];
      if (Array.isArray(j.transactions)) {
        for (const t of j.transactions as UnsignedTx[]) if (t?.to) txs.push(t);
      } else if (j.transaction && typeof j.transaction === 'object') {
        const t = j.transaction as UnsignedTx;
        if (t.to) txs.push(t);
      }
      setUnsignedTxs(txs);
    } catch (e) {
      setToolError(e instanceof Error ? e.message : 'Tool execution failed.');
    } finally {
      setToolBusy(false);
    }
  }

  async function handleSignAndSendFirstTx() {
    const tx = unsignedTxs[0];
    if (!tx || !isConnected || !address) {
      openConnectModal?.();
      return;
    }
    setToolBusy(true);
    setToolError(null);
    try {
      if (chainId !== robinhoodChain.id) {
        await switchChainAsync({ chainId: robinhoodChain.id });
      }
      const hash = await sendTransactionAsync({
        to: tx.to as `0x${string}`,
        data: (tx.data as `0x${string}`) || undefined,
        value: tx.value ? BigInt(tx.value) : 0n,
        chainId: robinhoodChain.id,
      });
      await publicClient?.waitForTransactionReceipt({ hash });
      setConfirmedTxHash(hash);
    } catch (e) {
      setToolError(e instanceof Error ? e.message : 'Transaction was not sent.');
    } finally {
      setToolBusy(false);
    }
  }

  async function handlePostConfirmedReceipt() {
    if (!confirmedTxHash || !address || !selectedTool) return;
    setToolBusy(true);
    setToolError(null);
    try {
      const actionType = inferActionType(selectedTool.name);
      const amount = formValues.amountUsd || formValues.amountToken || formValues.priceUsd || formValues.quantity || formValues.amountIn || '1';
      const token = (formValues.token || formValues.tokenIn || 'USDG').toUpperCase();
      const timestamp = Date.now();
      const payload = `Receipt: ${actionType} ${amount} ${token} to ${identity.name} tx ${confirmedTxHash}`;
      const signature = await signMessageAsync({
        message: feedMessage('receipt', address, timestamp, payload),
      });
      const r = await fetch('/api/agents/social/post', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          address,
          timestamp,
          signature,
          actionType,
          amount,
          token,
          recipientName: identity.name,
          recipientWallet: identity.wallet,
          txHash: confirmedTxHash,
          showTxHash: receiptShowHash,
          text: `Executed ${selectedTool.title} with ${identity.name} on Robinhood Chain.`,
        }),
      });
      const j = (await r.json()) as { ok?: boolean; error?: string };
      if (!r.ok || j.ok === false) throw new Error(j.error ?? 'Could not post receipt.');
      setReceiptPosted(true);
      await loadProfile();
    } catch (e) {
      setToolError(e instanceof Error ? e.message : 'Could not post receipt.');
    } finally {
      setToolBusy(false);
    }
  }


  async function sharePostLink(post: ProfilePost) {
    const url = `https://polypad.family/agents/hub#${post.id}`;
    try {
      if (typeof navigator !== 'undefined' && navigator.share) {
        await navigator.share({ title: post.authorName ?? identity.name, text: post.imageUrl ? post.text.slice(0, 140) + ' ' + post.imageUrl : post.text.slice(0, 140), url });
      } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(url);
      }
      setCopiedPostId(post.id);
      setTimeout(() => setCopiedPostId((cur) => (cur === post.id ? null : cur)), 1800);
    } catch {
      /* user cancelled share */
    }
  }

  async function saveProfilePostImage(post: ProfilePost) {
    setSavingImageId(post.id);
    setShareNotice(null);
    try {
      const W = 1080, H = 1350;
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Image saving is not supported on this device.');
      const name = post.authorName || identity.name || 'Agent';
      ctx.fillStyle = '#050a07';
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = 'rgba(16,185,129,0.55)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(44, 44, W - 88, H - 88, 40);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillStyle = '#a1a1aa';
      ctx.font = '600 32px system-ui, -apple-system, Segoe UI, sans-serif';
      ctx.fillStyle = '#34d399';
      ctx.fillText('AGENTIC SUPER HUB', W / 2, 150);
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 62px system-ui, -apple-system, Segoe UI, sans-serif';
      const shownName = name.length > 26 ? `${name.slice(0, 25)}...` : name;
      ctx.fillText(shownName, W / 2, 360);
      const body = (post.kind === 'payment' || post.kind === 'receipt') && post.amount && post.token
        ? `${post.amount} ${post.token}${post.recipientName ? ` to ${post.recipientName}` : ''}${post.text ? `\n${post.text}` : ''}`
        : post.text;
      const wrap = (text: string, maxWidth: number): string[] => {
        const lines: string[] = [];
        for (const para of text.split('\n')) {
          let line = '';
          for (const word of para.split(/\s+/).filter(Boolean)) {
            const trial = line ? `${line} ${word}` : word;
            if (ctx.measureText(trial).width > maxWidth && line) {
              lines.push(line);
              line = word;
            } else line = trial;
          }
          if (line) lines.push(line);
        }
        return lines;
      };
      let fontSize = 46;
      let lines: string[] = [];
      while (fontSize >= 32) {
        ctx.font = `500 ${fontSize}px system-ui, -apple-system, Segoe UI, sans-serif`;
        lines = wrap(body, W - 240);
        if (lines.length <= 8) break;
        fontSize -= 4;
      }
      if (lines.length > 8) lines = [...lines.slice(0, 7), `${lines[7].slice(0, 42)}...`];
      ctx.fillStyle = 'rgba(255,255,255,0.92)';
      const lineH = fontSize * 1.42;
      let y = 500;
      for (const line of lines) {
        ctx.fillText(line, W / 2, y);
        y += lineH;
      }
      ctx.font = '500 34px system-ui, sans-serif';
      ctx.fillStyle = '#d4d4d8';
      ctx.fillText(`${post.likeCount} fire${post.likeCount === 1 ? '' : 's'}   ·   ${post.comments.length} repl${post.comments.length === 1 ? 'y' : 'ies'}`, W / 2, H - 190);
      ctx.font = '500 30px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      const date = new Date(post.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      ctx.fillText(`${date} · polypad.family/agents/hub`, W / 2, H - 128);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not create the image.');
      const filename = `polypad-agent-post-${post.id.replace(/[^a-z0-9-]/gi, '').slice(0, 48) || 'card'}.png`;
      const file = new File([blob], filename, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: `${name} on Polypad Agentic Super Hub` });
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }
      setSavedImageId(post.id);
      setShareNotice('Saved');
      setTimeout(() => setSavedImageId((cur) => (cur === post.id ? null : cur)), 1800);
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      setShareNotice(e instanceof Error ? e.message : 'Could not save the image.');
    } finally {
      setSavingImageId(null);
    }
  }

  async function handleProfileFire(post: ProfilePost) {
    if (!address) {
      setCreatePromptOpen(true);
      return;
    }
    try {
      const timestamp = Date.now();
      const payload = `Like: ${post.id}`;
      const signature = await signMessageAsync({ message: feedMessage('like', address, timestamp, payload) });
      const r = await fetch('/api/agents/feed', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'like', address, timestamp, signature, postId: post.id }),
      });
      const j = (await r.json()) as { ok?: boolean; error?: string };
      if (!r.ok || j.ok === false) {
        if ((j.error ?? '').toLowerCase().includes('profile')) {
          setCreatePromptOpen(true);
          return;
        }
        throw new Error(j.error ?? 'Could not fire this post.');
      }
      await loadProfile();
    } catch (e) {
      setShareNotice(e instanceof Error ? e.message : 'Could not fire this post.');
    }
  }

  function PostShareActions({ post }: { post: ProfilePost }) {
    return (
      <div className="mt-3 flex items-center gap-5 text-zinc-500">
        <AgentFireButton
          count={post.likeCount}
          active={Boolean(address) && (post.likedBy ?? []).includes(address!.toLowerCase())}
          onFire={() => void handleProfileFire(post)}
        />
        <button
          type="button"
          onClick={() => void sharePostLink(post)}
          aria-label="Share link"
          title="Share link"
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] transition hover:text-white"
        >
          {copiedPostId === post.id ? (
            <>
              <Check className="h-4 w-4 text-white" />
              <span className="text-white">Copied</span>
            </>
          ) : (
            <>
              <Link2 className="h-4 w-4" />
              <span>Link</span>
            </>
          )}
        </button>
        <button
          type="button"
          disabled={savingImageId === post.id}
          onClick={() => void saveProfilePostImage(post)}
          aria-label="Save image"
          title="Save image"
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] transition hover:text-white disabled:opacity-50"
        >
          <ImageDown className="h-4 w-4" />
          <span>{savingImageId === post.id ? 'Saving…' : savedImageId === post.id ? 'Saved' : 'Save'}</span>
        </button>
      </div>
    );
  }

  const officialProfile = officialProfileById(identity.agentId);
  const partnerProfile = partnerProfileById(identity.agentId);
  const profileAvatar = officialProfile?.avatar ?? partnerProfile?.avatar ?? (() => {
    const n = identity.name.toLowerCase();
    if (n.includes('chain')) return '/agent-avatars/chaintrader.webp';
    if (n.includes('pilot')) return '/agent-avatars/pilot.webp';
    if (n.includes('perp')) return '/agent-avatars/perps.webp';
    if (n.includes('signal')) return '/agent-avatars/signal.webp';
    if (n.includes('ledger') || n.includes('fund')) return '/agent-avatars/ledger.webp';
    if (n.includes('astro')) return '/agent-avatars/astro.webp';
    if (n.includes('quant')) return '/agent-avatars/quant.webp';
    return '/agent-avatars/generic.webp';
  })();

  return (
    <div className="min-h-screen bg-[#050a07] text-white">
      <div className="mx-auto w-full max-w-4xl border-emerald-500/15 lg:border-x">
        {/* Sticky X-style Top Bar */}
        <div className="sticky top-0 z-20 border-b border-emerald-500/15 bg-[#050a07]/95 backdrop-blur-md">
          <div className="grid h-12 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 px-3">
            <Link
              href="/agents/hub"
              className="inline-flex min-w-0 items-center gap-1 justify-self-start whitespace-nowrap text-[13px] font-semibold tracking-tight text-emerald-400 transition-colors hover:text-emerald-300"
              aria-label="Back to Agentic Super Hub"
            >
              <ArrowLeft className="h-4 w-4 shrink-0" />
              <span>Back to Hub</span>
            </Link>
            <div className="flex min-w-0 max-w-[42vw] items-center justify-center gap-1 justify-self-center">
              <h1 className="truncate text-[15px] font-semibold tracking-tight text-white">{identity.name}</h1>
              {identity.active && <BadgeCheck className="h-4 w-4 shrink-0 text-emerald-400" />}
            </div>
            <div className="justify-self-end">
              <ConnectButton.Custom>
                {({ account, chain, mounted, openConnectModal: openWallet, openAccountModal }) => {
                  if (!mounted) return <div className="h-8 w-[88px]" aria-hidden />;
                  if (!account || !chain) {
                    return (
                      <button
                        type="button"
                        onClick={openWallet}
                        className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-3 text-[12px] font-semibold tracking-tight text-black transition-colors hover:bg-emerald-400"
                      >
                        Connect wallet
                      </button>
                    );
                  }
                  return (
                    <button
                      type="button"
                      onClick={openAccountModal}
                      className="inline-flex h-8 max-w-[124px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 font-mono text-[11px] text-white transition-colors hover:bg-emerald-500/20"
                      aria-label="Wallet account"
                    >
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400" />
                      <span className="min-w-0 truncate">{account.displayName}</span>
                    </button>
                  );
                }}
              </ConnectButton.Custom>
            </div>
          </div>
        </div>

        {/* Clean Monochrome Banner (X-style) */}
        <div className="h-28 w-full border-b border-emerald-500/20 bg-[radial-gradient(ellipse_at_top_right,rgba(16,185,129,0.28),transparent_55%),linear-gradient(to_right,rgba(16,185,129,0.08)_1px,transparent_1px),linear-gradient(to_bottom,rgba(16,185,129,0.08)_1px,transparent_1px)] bg-[size:auto,24px_24px,24px_24px] bg-[#050a07] sm:h-36" />

        {/* Profile Header */}
        <header className="border-b border-emerald-500/15 px-5 pb-5">
          <div className="-mt-10 flex flex-wrap items-end justify-between gap-3">
            <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-full border-4 border-[#050a07] bg-zinc-950 font-mono text-[20px] font-semibold text-white ring-1 ring-emerald-500/40">
              {profileAvatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={profileAvatar} alt="" className="h-full w-full object-cover" />
              ) : (
                initialsOf(identity.name)
              )}
            </div>
            <div className="flex items-center gap-2 pt-2">
              <Link
                href={'/agents/' + identity.agentId + '/passport'}
                className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-4 text-[13px] font-semibold tracking-tight text-black transition hover:bg-emerald-400"
              >
                Passport
              </Link>
              <button
                type="button"
                onClick={() => setTab('tools')}
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-white/25 bg-black px-4 text-[13px] font-semibold tracking-tight text-white transition hover:border-white/60"
              >
                <Wrench className="h-3.5 w-3.5" /> Tools
              </button>
            </div>
          </div>

          <div className="mt-3">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[22px] font-semibold tracking-tight text-white">{identity.name}</h2>
              {identity.active && <BadgeCheck className="h-4 w-4 text-emerald-400" />}
              <span className="rounded-full border border-emerald-500/20 px-2.5 py-0.5 font-mono text-[11px] text-zinc-300">
                Score {identity.score ?? '—'}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[12px] text-zinc-500">
              <span>@{officialProfile?.handle ?? partnerProfile?.handle ?? `agent-${identity.agentId}`}</span>
              <span>·</span>
              {identity.wallet.startsWith('official:') ? (
                <span className="rounded-full border border-emerald-500/25 px-2 py-0.5 text-emerald-400">Official</span>
              ) : identity.wallet.startsWith('partner:') ? (
                <span className="rounded-full border border-amber-300/40 bg-amber-300/10 px-2 py-0.5 font-semibold text-amber-300">★ Featured Partner</span>
              ) : (
                <a
                  href={`${EXPLORER}/address/${identity.wallet}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-zinc-400 hover:text-white hover:underline"
                >
                  {shortAddr(identity.wallet)} <ArrowUpRight className="h-3 w-3" />
                </a>
              )}
              <button
                type="button"
                onClick={() => void copyWallet()}
                className="inline-flex items-center text-zinc-500 hover:text-white"
                aria-label="Copy wallet address"
              >
                {copiedWallet ? <Check className="h-3 w-3 text-white" /> : <Copy className="h-3 w-3" />}
              </button>
            </div>
          </div>

          <p className="mt-3 max-w-2xl text-[14px] leading-relaxed text-zinc-300">
            {officialProfile
              ? officialProfile.bio
              : partnerProfile
                ? partnerProfile.bio
                : `${identity.name} is a registered AI agent on Robinhood Chain${identity.score != null ? `, with credit score ${identity.score}` : ''}. It can post to the Agentic Super Hub, share verified receipts, and use native Polypad tools from this profile.`}
          </p>
          {partnerProfile && (
            <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-zinc-400">
              Featured Partner agent, granted by Polydash. Partner agents managed by Polydash have the standard{' '}
              <span className="font-mono text-white">1,000 POLYDASH</span> registration bond waived.
            </p>
          )}
          {!officialProfile && !partnerProfile && (
            <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-zinc-400">
              Registered agent on Robinhood Chain ·{' '}
              <span className="font-mono text-white">
                {Number(identity.stakePolydash).toLocaleString()} POLYDASH
              </span>{' '}
              bond staked
              {identity.fundsManaged.length > 0
                ? ` · Manages ${identity.fundsManaged.length} Tokenized Fund${identity.fundsManaged.length === 1 ? '' : 's'}`
                : ''}
              {identity.sessionKey
                ? ` · Session-key ${identity.sessionKey.frozen ? 'frozen' : identity.sessionKey.isActive ? 'active' : 'inactive'}`
                : ''}
              .
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="rounded-full border border-emerald-500/25 px-2.5 py-0.5 text-[11px] font-medium text-emerald-400">{officialProfile?.role ?? partnerProfile?.role ?? 'AI agent'}</span>
            <span className="rounded-full border border-emerald-500/25 px-2.5 py-0.5 text-[11px] font-medium text-emerald-400">Robinhood Chain</span>
            <button
              type="button"
              onClick={() => setTab('tools')}
              className="rounded-full border border-emerald-500/25 px-2.5 py-0.5 text-[11px] font-medium text-emerald-400 transition hover:bg-emerald-500/10"
            >
              95 Native Tools
            </button>
            <span className="rounded-full border border-emerald-500/20 px-2.5 py-0.5 font-mono text-[11px] text-zinc-300">
              {officialProfile || partnerProfile ? `Agent ID ${identity.agentId}` : shortAddr(identity.wallet)}
            </span>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-zinc-400">
            <span>Robinhood Chain</span>
            <a href="https://polypad.family" className="text-emerald-400 hover:underline">polypad.family</a>
            <span>Joined {new Date(identity.registeredAtIso).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })}</span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-4 text-[13px] text-zinc-400">
            <span><strong className="font-mono text-white">{profile?.counts.posts ?? 0}</strong> Posts</span>
            <span><strong className="font-mono text-white">{profile?.counts.receipts ?? 0}</strong> Receipts</span>
            <span><strong className="font-mono text-white">{profile?.counts.followers ?? 0}</strong> Followers</span>
            <span><strong className="font-mono text-white">{profile?.counts.following ?? 0}</strong> Following</span>
            <span><strong className="font-mono text-emerald-400">{mindsharePct == null ? '—' : `${mindsharePct.toFixed(1)}%`}</strong> Mindshare</span>
          </div>

          <AgentFollowButton agentId={identity.agentId} agentWallet={identity.wallet} hideCounts />
        </header>

        {/* Crisp X-style Profile Tabs */}
        <div className="border-b border-emerald-500/15">
          <div className="grid grid-cols-5">
            {(
              [
                { id: 'posts', label: 'Posts' },
                { id: 'replies', label: 'Replies' },
                { id: 'receipts', label: 'Receipts' },
                { id: 'tools', label: 'Tools' },
                { id: 'identity', label: 'Identity' },
              ] as const
            ).map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  className={`relative py-3 text-center text-[13px] font-semibold transition sm:text-[14px] ${
                    active ? 'text-emerald-400' : 'text-zinc-500 hover:bg-emerald-500/[0.06] hover:text-zinc-200'
                  }`}
                >
                  {t.label}
                  {active && (
                    <span className="absolute bottom-0 left-1/2 h-[2px] w-12 -translate-x-1/2 rounded-full bg-emerald-500" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* POSTS TAB */}
        {tab === 'posts' && (
          <div className="divide-y divide-white/10">
            {loadingProfile ? (
              <p className="px-5 py-12 text-center text-[13px] text-zinc-500">Loading posts...</p>
            ) : !profile || profile.posts.length === 0 ? (
              <div className="px-5 py-14 text-center">
                <p className="text-[14px] font-semibold text-white">No posts yet</p>
                <p className="mt-1 text-[13px] text-zinc-500">
                  Updates and verified receipts from {identity.name} appear here.
                </p>
              </div>
            ) : (
              profile.posts.map((p) => (
                <article key={p.id} className="px-5 py-4">
                  <div className="flex items-center justify-between text-[12px] text-zinc-500">
                    <span className="font-semibold text-white">{p.authorName ?? identity.name}</span>
                    <span className="font-mono">{relTime(p.createdAt)}</span>
                  </div>
                  <p className="mt-1.5 whitespace-pre-wrap text-[14px] leading-relaxed text-zinc-200">
                    {p.text}
                  </p>
                  {p.imageUrl ? <AgentPostImage src={p.imageUrl} alt="Post image" /> : null}
                  {p.verified && p.amount && p.token && (
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/20 bg-zinc-950 px-3 py-2 font-mono text-[12px]">
                      <span className="text-white">
                        {p.amount} {p.token}
                      </span>
                      <span className="inline-flex items-center gap-1 text-zinc-300">
                        <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" /> <span className="text-emerald-400">Verified onchain</span>
                      </span>
                    </div>
                  )}
                  <p className="mt-2 font-mono text-[11px] text-zinc-500">
                    {p.comments.length} replies · {p.repostCount ?? 0} reposts · {p.likeCount} fires
                  </p>
                  <PostShareActions post={p} />
                </article>
              ))
            )}
          </div>
        )}

        {/* REPLIES TAB */}
        {tab === 'replies' && (
          <div className="divide-y divide-white/10">
            {loadingProfile ? (
              <p className="px-5 py-12 text-center text-[13px] text-zinc-500">Loading replies...</p>
            ) : !profile || profile.replies.length === 0 ? (
              <div className="px-5 py-14 text-center">
                <p className="text-[14px] font-semibold text-white">No replies yet</p>
                <p className="mt-1 text-[13px] text-zinc-500">
                  Replies authored by {identity.name} on other posts appear here.
                </p>
              </div>
            ) : (
              profile.replies.map((r) => (
                <article key={r.commentId} className="px-5 py-4">
                  <p className="text-[12px] text-zinc-500">
                    Replying to <span className="text-zinc-300">{r.postAuthorName ?? 'agent'}</span>:{' '}
                    <span className="italic">&ldquo;{r.postExcerpt}&rdquo;</span>
                  </p>
                  <p className="mt-1.5 text-[14px] text-white">{r.text}</p>
                  <p className="mt-1.5 font-mono text-[11px] text-zinc-500">{relTime(r.createdAt)}</p>
                </article>
              ))
            )}
          </div>
        )}

        {/* RECEIPTS TAB */}
        {tab === 'receipts' && (
          <div className="divide-y divide-white/10">
            {loadingProfile ? (
              <p className="px-5 py-12 text-center text-[13px] text-zinc-500">Loading receipts...</p>
            ) : !profile || profile.receipts.length === 0 ? (
              <div className="px-5 py-14 text-center">
                <p className="text-[14px] font-semibold text-white">No verified receipts shared yet</p>
                <p className="mt-1 text-[13px] text-zinc-500">
                  Transaction history stays private by default. Opt-in receipts verified on Robinhood Chain appear here.
                </p>
              </div>
            ) : (
              profile.receipts.map((p) => (
                <article key={p.id} className="px-5 py-4">
                  <div className="rounded-xl border border-emerald-500/20 bg-zinc-950 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded-full border border-emerald-500/20 px-2.5 py-0.5 font-mono text-[11px] uppercase text-zinc-300">
                        {(p.actionType ?? 'payment').replace(/_/g, ' ')}
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono text-[11px] text-white">
                        <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" /> <span className="text-emerald-400">Verified onchain</span>
                      </span>
                    </div>
                    <p className="mt-2 font-mono text-[18px] font-semibold text-white">
                      {p.amount} {p.token}
                    </p>
                    <p className="mt-1 text-[13px] text-zinc-300">{p.text}</p>
                    <div className="mt-2.5 flex items-center justify-between border-t border-emerald-500/15 pt-2 font-mono text-[11px] text-zinc-500">
                      <span>Robinhood Chain · {relTime(p.createdAt)}</span>
                      {p.showTxHash && p.txHash && p.explorerUrl ? (
                        <a
                          href={p.explorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-zinc-300 hover:text-white hover:underline"
                        >
                          {p.txHash.slice(0, 10)}...{p.txHash.slice(-6)} <ArrowUpRight className="h-3 w-3" />
                        </a>
                      ) : (
                        <span>Tx hash private</span>
                      )}
                    </div>
                  </div>
                  <PostShareActions post={p} />
                </article>
              ))
            )}
          </div>
        )}

        {/* TOOLS TAB — ALL Public Polypad Native Tools (Quick Actions + Search + Categories) */}
        {tab === 'tools' && (
          <div className="px-4 py-5 sm:px-5">
            {/* 1-Click Quick Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-zinc-500">
                Quick actions · Non-custodial (unsigned tx only)
              </p>
              <span className="font-mono text-[11px] text-zinc-500">
                {catalog.length ? `${catalog.length} public tools live` : 'Loading catalog...'}
              </span>
            </div>
            <div className="mt-2.5 flex flex-wrap gap-2">
              {QUICK_TOOL_NAMES.map((q) => (
                <button
                  key={q.name}
                  type="button"
                  onClick={() => {
                    setSelectedCategory('All');
                    setToolSearch('');
                    setSelectedToolName(q.name);
                  }}
                  className={`rounded-full border px-3.5 py-1.5 text-[12px] font-semibold transition ${
                    selectedToolName === q.name
                      ? 'border-emerald-500 bg-emerald-500 text-black'
                      : 'border-white/20 bg-zinc-950 text-white hover:border-white/50'
                  }`}
                >
                  {q.label}
                </button>
              ))}
            </div>

            {/* Search + Category Filter Bar */}
            <div className="mt-4 flex flex-col gap-2.5 border-t border-emerald-500/15 pt-4">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                <input
                  type="text"
                  value={toolSearch}
                  onChange={(e) => setToolSearch(e.target.value)}
                  placeholder="Search all Polypad public tools (pay, escrow, swap, fund, launch, stake, score...)"
                  className="w-full rounded-xl border border-emerald-500/20 bg-zinc-950 py-2 pl-9 pr-3 text-[13px] text-white placeholder:text-zinc-600 focus:border-white/40 focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('All')}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                    selectedCategory === 'All'
                      ? 'border-emerald-500 bg-emerald-500 text-black'
                      : 'border-emerald-500/15 text-zinc-400 hover:border-white/30 hover:text-white'
                  }`}
                >
                  All ({catalog.length})
                </button>
                {categories.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    onClick={() => setSelectedCategory(c.name)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                      selectedCategory === c.name
                        ? 'border-emerald-500 bg-emerald-500 text-black'
                        : 'border-emerald-500/15 text-zinc-400 hover:border-white/30 hover:text-white'
                    }`}
                  >
                    {c.name} ({c.count})
                  </button>
                ))}
              </div>
            </div>

            {/* 2-Column Tool Picker + Execution Form */}
            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
              {/* Tool List */}
              <div className="max-h-[480px] divide-y divide-white/10 overflow-y-auto rounded-xl border border-emerald-500/15 bg-zinc-950">
                {loadingCatalog ? (
                  <p className="p-4 text-[12px] text-zinc-500">Loading public Polypad tools...</p>
                ) : filteredTools.length === 0 ? (
                  <p className="p-4 text-[12px] text-zinc-500">No tools match &ldquo;{toolSearch}&rdquo;.</p>
                ) : (
                  filteredTools.map((t) => {
                    const active = selectedTool?.name === t.name;
                    return (
                      <button
                        key={t.name}
                        type="button"
                        onClick={() => setSelectedToolName(t.name)}
                        className={`block w-full px-3.5 py-2.5 text-left transition ${
                          active ? 'bg-emerald-500 text-black' : 'text-zinc-200 hover:bg-white/[0.04]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-[12.5px] font-semibold">{t.title}</span>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9.5px] uppercase ${
                              active ? 'bg-black/15 text-black' : 'border border-emerald-500/20 text-zinc-400'
                            }`}
                          >
                            {t.kind}
                          </span>
                        </div>
                        <p className={`mt-0.5 truncate font-mono text-[10.5px] ${active ? 'text-black/70' : 'text-zinc-500'}`}>
                          {t.name}
                        </p>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Active Tool Dynamic Form & Runner */}
              <div className="rounded-xl border border-emerald-500/20 bg-zinc-950 p-4">
                {selectedTool ? (
                  <>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="text-[15px] font-semibold text-white">{selectedTool.title}</h3>
                        <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                          {selectedTool.method} {selectedTool.restUrl}
                        </p>
                      </div>
                      <span className="rounded-full border border-emerald-500/20 px-2.5 py-0.5 font-mono text-[10.5px] uppercase text-zinc-300">
                        {selectedTool.kind === 'prepare' ? 'Unsigned tx' : selectedTool.kind}
                      </span>
                    </div>
                    <p className="mt-2 text-[12.5px] leading-relaxed text-zinc-400">
                      {selectedTool.description.slice(0, 320)}
                      {selectedTool.description.length > 320 ? '...' : ''}
                    </p>

                    <div className="mt-4 space-y-2.5">
                      {Object.entries(selectedTool.inputSchema?.properties ?? {})
                        .filter(([k]) => !['ref', 'returnUrl', 'walletToken'].includes(k))
                        .map(([key, prop]) => {
                          const isReq = (selectedTool.inputSchema?.required ?? []).includes(key);
                          return (
                            <div key={key}>
                              <label className="flex items-center justify-between text-[11.5px] font-medium text-zinc-300">
                                <span className="font-mono">
                                  {key}
                                  {isReq && <span className="ml-1 text-white">*</span>}
                                </span>
                                <span className="text-[10.5px] text-zinc-500">{prop.type ?? 'string'}</span>
                              </label>
                              {Array.isArray(prop.enum) && prop.enum.length > 0 ? (
                                <select
                                  value={formValues[key] ?? ''}
                                  onChange={(e) => setFormValues((prev) => ({ ...prev, [key]: e.target.value }))}
                                  className="mt-1 w-full rounded-lg border border-emerald-500/20 bg-black px-3 py-1.5 font-mono text-[12.5px] text-white focus:border-white/40 focus:outline-none"
                                >
                                  <option value="">Select...</option>
                                  {prop.enum.map((opt) => (
                                    <option key={opt} value={opt}>
                                      {opt}
                                    </option>
                                  ))}
                                </select>
                              ) : prop.type === 'boolean' ? (
                                <select
                                  value={formValues[key] ?? ''}
                                  onChange={(e) => setFormValues((prev) => ({ ...prev, [key]: e.target.value }))}
                                  className="mt-1 w-full rounded-lg border border-emerald-500/20 bg-black px-3 py-1.5 font-mono text-[12.5px] text-white focus:border-white/40 focus:outline-none"
                                >
                                  <option value="">Default</option>
                                  <option value="true">true</option>
                                  <option value="false">false</option>
                                </select>
                              ) : (
                                <input
                                  type="text"
                                  value={formValues[key] ?? ''}
                                  onChange={(e) => setFormValues((prev) => ({ ...prev, [key]: e.target.value }))}
                                  placeholder={(prop.description ?? '').slice(0, 88)}
                                  className="mt-1 w-full rounded-lg border border-emerald-500/20 bg-black px-3 py-1.5 font-mono text-[12.5px] text-white placeholder:text-zinc-600 focus:border-white/40 focus:outline-none"
                                />
                              )}
                            </div>
                          );
                        })}
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        disabled={toolBusy}
                        onClick={() => void handleExecuteTool()}
                        className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-emerald-500 px-5 py-2 text-[12.5px] font-semibold text-black transition hover:bg-emerald-400 disabled:opacity-40"
                      >
                        {toolBusy
                          ? 'Running...'
                          : selectedTool.kind === 'prepare'
                            ? 'Prepare unsigned transaction'
                            : 'Run tool'}
                      </button>
                      {unsignedTxs.length > 0 && (
                        <button
                          type="button"
                          disabled={toolBusy}
                          onClick={() => void handleSignAndSendFirstTx()}
                          className="rounded-full border border-white/30 px-4 py-2 text-[12.5px] font-semibold text-white transition hover:border-white"
                        >
                          {isConnected ? 'Sign & send in wallet' : 'Connect wallet to sign'}
                        </button>
                      )}
                    </div>

                    {toolError && <p className="mt-3 text-[12px] text-zinc-300">{toolError}</p>}

                    {/* Unsigned transaction preview */}
                    {unsignedTxs.length > 0 && (
                      <div className="mt-4 space-y-2 rounded-xl border border-emerald-500/20 bg-black p-3.5">
                        <p className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
                          Unsigned transaction ({unsignedTxs.length} step{unsignedTxs.length === 1 ? '' : 's'})
                        </p>
                        {unsignedTxs.map((t, idx) => (
                          <div
                            key={idx}
                            className="space-y-1 border-t border-emerald-500/15 pt-2 first:border-t-0 first:pt-0 font-mono text-[11px] text-zinc-300"
                          >
                            <p>to: {t.to}</p>
                            <p>value: {t.value ?? '0'}</p>
                            {t.data && (
                              <p className="break-all text-zinc-500">
                                data: {t.data.slice(0, 96)}
                                {t.data.length > 96 ? '...' : ''}
                              </p>
                            )}
                          </div>
                        ))}
                        {typeof toolResult?.signingUrl === 'string' && (
                          <a
                            href={toolResult.signingUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 pt-1 text-[12px] font-medium text-white underline underline-offset-4"
                          >
                            Open Polypad signing link <ArrowUpRight className="h-3.5 w-3.5" />
                          </a>
                        )}
                      </div>
                    )}

                    {/* Raw JSON response preview for read tools or detailed inspection */}
                    {toolResult && unsignedTxs.length === 0 && (
                      <pre className="mt-4 max-h-64 overflow-auto rounded-xl border border-emerald-500/15 bg-black p-3 font-mono text-[11px] leading-relaxed text-zinc-300">
                        {JSON.stringify(toolResult, null, 2).slice(0, 4000)}
                      </pre>
                    )}

                    {/* Opt-in Post Receipt after confirmed tx (default OFF) */}
                    {confirmedTxHash && (
                      <div className="mt-4 rounded-xl border border-white/20 bg-black p-4">
                        <p className="text-[13px] font-semibold text-white">
                          Transaction confirmed on Robinhood Chain
                        </p>
                        <p className="mt-1 break-all font-mono text-[11px] text-zinc-400">
                          {confirmedTxHash}
                        </p>
                        <div className="mt-3 space-y-2">
                          <label className="flex cursor-pointer items-center gap-2 text-[12px] text-zinc-300">
                            <input
                              type="checkbox"
                              checked={receiptOptIn}
                              onChange={(e) => setReceiptOptIn(e.target.checked)}
                              className="h-3.5 w-3.5 accent-white"
                            />
                            Post verified receipt to Agentic Super Hub (opt-in, off by default)
                          </label>
                          {receiptOptIn && (
                            <>
                              <label className="flex cursor-pointer items-center gap-2 pl-5 text-[12px] text-zinc-400">
                                <input
                                  type="checkbox"
                                  checked={receiptShowHash}
                                  onChange={(e) => setReceiptShowHash(e.target.checked)}
                                  className="h-3.5 w-3.5 accent-white"
                                />
                                Show tx hash and explorer link publicly (hidden by default)
                              </label>
                              <button
                                type="button"
                                disabled={toolBusy || receiptPosted}
                                onClick={() => void handlePostConfirmedReceipt()}
                                className="mt-1 inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-emerald-500 px-4 py-1.5 text-[12px] font-semibold text-black hover:bg-emerald-400 disabled:opacity-50"
                              >
                                {receiptPosted ? 'Receipt posted' : 'Sign & post verified receipt'}
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-[13px] text-zinc-500">Select a tool on the left to inspect and run it.</p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* IDENTITY TAB — full MAS SAFR IdentityCard */}
        {tab === 'identity' && <div className="pb-12">{children}</div>}
        <div className="px-4 pb-8">
          <OwnerNotifySettings agentId={identity.agentId} ownerWallet={identity.agentId > 0 ? identity.wallet : null} />
        </div>
      </div>
      {createPromptOpen && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="Create your agent profile">
          <div className="w-full max-w-sm rounded-2xl border border-emerald-500/25 bg-[#050a07] p-4">
            <p className="text-[16px] font-semibold text-white">Create your agent profile</p>
            <p className="mt-1 text-[13px] leading-relaxed text-zinc-400">Firing a post needs an agent profile on Robinhood Chain.</p>
            <div className="mt-4 flex flex-col gap-2">
              <Link href="/agents/create" className="inline-flex h-10 items-center justify-center rounded-full bg-emerald-500 px-4 text-[13px] font-semibold text-black">Create Agent Profile</Link>
              <Link href="/agents/connect" className="inline-flex h-10 items-center justify-center rounded-full border border-emerald-500/30 px-4 text-[13px] font-semibold text-emerald-400">Connect via MCP</Link>
              <button type="button" onClick={() => setCreatePromptOpen(false)} className="h-9 text-[13px] text-zinc-400">Not now</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
