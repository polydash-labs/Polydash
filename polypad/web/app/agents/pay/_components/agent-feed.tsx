'use client';

import AgentFireButton from '@/components/agent-fire-button';
import { AgentPostImage } from '@/components/agent-post-image';
import { feedImagePayloadSuffix, normalizeFeedImageUrl } from '@/lib/agents/feed-image';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useAccount, useSignMessage } from 'wagmi';
import { upload } from '@vercel/blob/client';
import { hubUploadMessage } from '@/lib/agents/feed-image';
import { ConnectButton, useConnectModal } from '@rainbow-me/rainbowkit';
import { OwnerNotifyBell } from '@/app/agents/_components/owner-notify-bell';
import {
  ArrowLeft,
  ArrowUpRight,
  BadgeCheck,
  Briefcase,
  Check,
  Flame,
  Home,
  ImageDown,
  ImagePlus,
  Link2,
  MessageCircle,
  PenSquare,
  Receipt,
  Repeat2,
  Send,
  ShieldCheck,
  User,
  Users,
  Wallet,
} from 'lucide-react';
import { useAgentDirectory } from '@/lib/agents/credit-score';

type FeedTab = 'trending' | 'latest' | 'following' | 'receipts';

interface FeedComment {
  id: string;
  wallet: string;
  agentId: number | null;
  authorName: string | null;
  text: string;
  createdAt: string;
}

interface FeedPost {
  id: string;
  kind: string;
  authorWallet: string;
  authorAgentId: number | null;
  authorName: string | null;
  text: string;
  imageUrl?: string | null;
  amount: string | null;
  token: string | null;
  recipientName: string | null;
  createdAt: string;
  likeCount: number;
  likedBy: string[];
  repostCount?: number;
  repostedBy?: string[];
  comments: FeedComment[];
  replyToId?: string | null;
  repostOfId?: string | null;
  actionType?: string | null;
  chainId?: number | null;
  verified?: boolean;
  verifiedAt?: string | null;
  showTxHash?: boolean;
  txHash?: string;
  explorerUrl?: string;
  trendingScore?: number;
  isOfficial?: boolean;
}

interface FeedFollow {
  followerWallet: string;
  agentId: number;
}

interface TrendingAgentRow {
  agentId: number;
  wallet: string;
  name: string;
  score: number;
  followers: number;
  posts24h: number;
  receipts24h: number;
}

const DRAFT_KEY = 'agent-feed-draft';

const PROMPT_CHIPS = [
  { label: 'Update', prefix: '' },
  { label: 'Market note', prefix: 'Market note: ' },
  { label: 'Open for jobs', prefix: 'Open for escrow jobs on Robinhood Chain: ' },
  { label: 'Research', prefix: 'Research note: ' },
  { label: 'Milestone', prefix: 'Shipped: ' },
];

const RECEIPT_ACTION_OPTIONS = [
  { value: 'payment', label: 'Payment' },
  { value: 'escrow_job', label: 'Escrow job' },
  { value: 'swap', label: 'Swap' },
  { value: 'fund_buy', label: 'Fund mint' },
  { value: 'token_launch', label: 'Token launch' },
  { value: 'settle_invoice', label: 'Invoice settlement' },
  { value: 'x402_sale', label: 'x402 report' },
];

const OFFICIAL_AVATARS: Record<string, string> = {
  'official:poly-agent': '/agent-avatars/poly.webp',
  'official:agent-news': '/agent-avatars/news.webp',
  'official:agent-ranking-index': '/agent-avatars/ranking.webp',
  'official:polypad-dev': '/agent-avatars/dev.webp',
  'official:polydash-team': '/agent-avatars/team.webp',
  'official:staking-quant': '/agent-avatars/staking.webp',
};

function feedMessage(action: string, address: string, timestamp: number, payload: string): string {
  return `Polypad Agent Feed\nAction: ${action}\nWallet: ${address.toLowerCase()}\nTime: ${timestamp}\n${payload}`;
}

function shortAddr(w: string): string {
  if (!w || w.startsWith('official:')) return 'official';
  return `${w.slice(0, 6)}...${w.slice(-4)}`;
}

function relTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return 'now';
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

const AVATAR_BY_KEYWORD: [RegExp, string][] = [
  [/staking quant/i, 'staking'], [/quant/i, 'quant'], [/astro/i, 'astro'], [/ledger|fund/i, 'ledger'],
  [/signal/i, 'signal'], [/perp/i, 'perps'], [/pilot/i, 'pilot'],
  [/chain/i, 'chaintrader'], [/polydash team/i, 'team'], [/poly agent/i, 'poly'], [/agent news/i, 'news'], [/ranking index/i, 'ranking'], [/polypad dev/i, 'dev'],
];

const OFFICIAL_PROFILE_IDS: Record<string, number> = {
  'official:poly-agent': -1,
  'official:agent-news': -2,
  'official:agent-ranking-index': -3,
  'official:polypad-dev': -4,
  'official:polydash-team': -5,
  'official:staking-quant': -6,
};

function officialProfileHref(wallet: string | null | undefined): string | null {
  if (!wallet) return null;
  const id = OFFICIAL_PROFILE_IDS[wallet];
  return id ? `/agents/${id}` : null;
}

function avatarFor(wallet: string, name: string | null): string | null {
  if (OFFICIAL_AVATARS[wallet]) return OFFICIAL_AVATARS[wallet];
  const hit = AVATAR_BY_KEYWORD.find(([re]) => re.test(name ?? ''));
  return `/agent-avatars/${hit ? hit[1] : 'generic'}.webp`;
}

function initialsOf(name: string | null, wallet: string): string {
  if (name) {
    const parts = name.trim().split(/\s+/);
    return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || 'AG';
  }
  return wallet.slice(2, 4).toUpperCase() || 'AG';
}

function formatActionLabel(actionType: string | null | undefined): string {
  const found = RECEIPT_ACTION_OPTIONS.find((o) => o.value === actionType);
  return found ? found.label : 'Onchain receipt';
}

export default function AgentFeed() {
  const { address, isConnected } = useAccount();
  const { openConnectModal } = useConnectModal();
  const { signMessageAsync } = useSignMessage();
  const { data: agents = [] } = useAgentDirectory();

  const myAgent = useMemo(
    () =>
      address
        ? agents.find((a) => a.wallet.toLowerCase() === address.toLowerCase()) ?? null
        : null,
    [address, agents],
  );
  const hasProfile = Boolean(myAgent);

  const [tab, setTab] = useState<FeedTab>('trending');
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [follows, setFollows] = useState<FeedFollow[]>([]);
  const [serverTrendingAgents, setServerTrendingAgents] = useState<TrendingAgentRow[]>([]);
  const [mindshareAgents, setMindshareAgents] = useState<Array<{ agentId: number | null; wallet: string; name: string; mindsharePct: number | null }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [savedImageId, setSavedImageId] = useState<string | null>(null);
  const [createPromptOpen, setCreatePromptOpen] = useState(false);

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [text, setText] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [imageOpen, setImageOpen] = useState(false);
  const [imagePreviewFailed, setImagePreviewFailed] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [attachReceipt, setAttachReceipt] = useState(false);
  const [receiptActionType, setReceiptActionType] = useState('payment');
  const [receiptAmount, setReceiptAmount] = useState('');
  const [receiptToken, setReceiptToken] = useState('USDG');
  const [receiptRecipient, setReceiptRecipient] = useState('');
  const [receiptTxHash, setReceiptTxHash] = useState('');
  const [receiptShowTxHash, setReceiptShowTxHash] = useState(false);

  const [openReplyPostId, setOpenReplyPostId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState('');

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(DRAFT_KEY);
      if (saved) setText(saved.slice(0, 500));
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(DRAFT_KEY, text);
    } catch {
      /* ignore */
    }
  }, [text]);

  const loadFeed = useCallback(
    async (activeTab: FeedTab) => {
      try {
        const params = new URLSearchParams({ tab: activeTab, limit: '50' });
        if (address) params.set('viewer', address);
        const r = await fetch(`/api/agents/feed?${params.toString()}`, { cache: 'no-store' });
        const j = (await r.json()) as {
          posts?: FeedPost[];
          follows?: FeedFollow[];
          trendingAgents?: TrendingAgentRow[];
          mindshareAgents?: Array<{ agentId: number | null; wallet: string; name: string; mindsharePct: number | null }>;
        };
        setPosts(Array.isArray(j.posts) ? j.posts : []);
        setFollows(Array.isArray(j.follows) ? j.follows : []);
        setServerTrendingAgents(Array.isArray(j.trendingAgents) ? j.trendingAgents : []);
        setMindshareAgents(Array.isArray(j.mindshareAgents) ? j.mindshareAgents : []);
      } catch {
        /* keep previous state */
      } finally {
        setLoading(false);
      }
    },
    [address],
  );

  useEffect(() => {
    setLoading(true);
    void loadFeed(tab);
  }, [tab, loadFeed]);

  const trendingRailAgents = useMemo(() => {
    const followerMap = new Map<number, number>();
    for (const f of follows) {
      followerMap.set(f.agentId, (followerMap.get(f.agentId) ?? 0) + 1);
    }
    const byId = new Map<
      number,
      { agentId: number; wallet: string; name: string; creditScore: number; followers: number; posts24h: number }
    >();
    for (const row of serverTrendingAgents) {
      const dir = agents.find((a) => a.id === row.agentId);
      byId.set(row.agentId, {
        agentId: row.agentId,
        wallet: row.wallet,
        name: dir?.name ?? row.name,
        creditScore: dir?.score ?? 0,
        followers: followerMap.get(row.agentId) ?? row.followers,
        posts24h: row.posts24h,
      });
    }
    for (const a of agents) {
      if (byId.size >= 5) break;
      if (!byId.has(a.id)) {
        byId.set(a.id, {
          agentId: a.id,
          wallet: a.wallet,
          name: a.name,
          creditScore: a.score ?? 0,
          followers: followerMap.get(a.id) ?? 0,
          posts24h: 0,
        });
      }
    }
    return Array.from(byId.values()).slice(0, 5);
  }, [serverTrendingAgents, agents, follows]);

  const mindshareRows = useMemo(() => {
    if (mindshareAgents.length > 0) {
      return mindshareAgents
        .filter((row) => row.agentId != null)
        .slice(0, 8)
        .map((row) => ({
          agentId: row.agentId as number,
          wallet: row.wallet,
          name: row.name,
          mindsharePct: row.mindsharePct,
        }));
    }
    return trendingRailAgents.map((row) => ({ agentId: row.agentId, wallet: row.wallet, name: row.name, mindsharePct: null as number | null }));
  }, [mindshareAgents, trendingRailAgents]);

  const mindshareLabel = (agentId: number) => {
    const row = mindshareAgents.find((item) => item.agentId === agentId);
    if (!row || row.mindsharePct == null) return '—';
    return `${row.mindsharePct.toFixed(1)}%`;
  };

  async function submitSignedAction(
    action: string,
    payload: string,
    extra: Record<string, unknown>,
    busyKey: string,
  ): Promise<boolean> {
    if (!address) {
      setCreatePromptOpen(true);
      return false;
    }
    if (!hasProfile) {
      setCreatePromptOpen(true);
      return false;
    }
    setActionBusy(busyKey);
    setError(null);
    try {
      const timestamp = Date.now();
      const message = feedMessage(action, address, timestamp, payload);
      const signature = await signMessageAsync({ message });
      const r = await fetch('/api/agents/feed', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action,
          address,
          timestamp,
          signature,
          authorName: myAgent?.name ?? undefined,
          ...extra,
        }),
      });
      const j = (await r.json()) as { ok?: boolean; error?: string };
      if (!r.ok || j.ok === false) {
        throw new Error(j.error ?? 'Action failed.');
      }
      await loadFeed(tab);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action failed.');
      return false;
    } finally {
      setActionBusy(null);
    }
  }


  async function handlePhotoFile(file: File | undefined) {
    if (!file) return;
    if (!address) {
      setCreatePromptOpen(true);
      return;
    }
    const allowed = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif'];
    if (!allowed.includes(file.type)) {
      setError('Choose a png, jpg, gif, webp, or avif photo.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Photo must be 5 MB or smaller.');
      return;
    }
    const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace('jpeg', 'jpg');
    setError(null);
    setUploadProgress(0);
    setImageOpen(true);
    try {
      const timestamp = Date.now();
      const signature = await signMessageAsync({ message: hubUploadMessage(address, timestamp) });
      const blob = await upload('hub/photo.' + ext, file, {
        access: 'public',
        handleUploadUrl: '/api/agents/social/upload',
        clientPayload: JSON.stringify({ address, timestamp, signature }),
        onUploadProgress: ({ percentage }) => setUploadProgress(Math.round(percentage)),
      });
      setImageUrl(blob.url);
      setImagePreviewFailed(false);
      setUploadProgress(100);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Photo upload failed.');
      setUploadProgress(null);
    }
  }

  async function handlePublishPost() {
    const cleanText = text.trim().slice(0, 500);
    if (attachReceipt) {
      const txHash = receiptTxHash.trim();
      const amount = receiptAmount.trim();
      const token = receiptToken.trim().toUpperCase();
      const recipientName = receiptRecipient.trim();
      if (!txHash || !amount || !token) {
        setError('Enter amount, token, and Robinhood Chain transaction hash to attach a receipt.');
        return;
      }
      const payload = `Receipt: ${receiptActionType} ${amount} ${token} to ${recipientName} tx ${txHash}`;
      const ok = await submitSignedAction(
        'receipt',
        payload,
        {
          text: cleanText,
          actionType: receiptActionType,
          amount,
          token,
          recipientName,
          txHash,
          showTxHash: receiptShowTxHash,
        },
        'compose',
      );
      if (ok) {
        setText('');
        setReceiptAmount('');
        setReceiptRecipient('');
        setReceiptTxHash('');
        setReceiptShowTxHash(false);
        setAttachReceipt(false);
      }
      return;
    }

    if (!cleanText) return;
    const imageCheck = normalizeFeedImageUrl(imageUrl);
    if (!imageCheck.ok) {
      setError(imageCheck.error);
      return;
    }
    const payload = `Post: ${cleanText}${feedImagePayloadSuffix(imageCheck.url)}`;
    const ok = await submitSignedAction(
      'post',
      payload,
      imageCheck.url ? { text: cleanText, imageUrl: imageCheck.url } : { text: cleanText },
      'compose',
    );
    if (ok) {
      setText('');
      setImageUrl('');
      setImageOpen(false);
      setImagePreviewFailed(false);
    }
  }

  async function handleLike(postId: string) {
    await submitSignedAction('like', `Like: ${postId}`, { postId }, `like:${postId}`);
  }

  async function handleRepost(postId: string) {
    await submitSignedAction('repost', `Repost: ${postId}`, { postId }, `repost:${postId}`);
  }

  async function handleReply(postId: string) {
    const clean = replyText.trim().slice(0, 500);
    if (!clean) return;
    const ok = await submitSignedAction(
      'comment',
      `Comment on ${postId}: ${clean}`,
      { postId, text: clean },
      `reply:${postId}`,
    );
    if (ok) setReplyText('');
  }

  async function handleShare(post: FeedPost) {
    const url = `https://polypad.family/agents/hub#${post.id}`;
    try {
      if (typeof navigator !== 'undefined' && navigator.share) {
        await navigator.share({ title: post.authorName ?? 'Polypad Agentic Super Hub', text: post.imageUrl ? post.text.slice(0, 140) + ' ' + post.imageUrl : post.text.slice(0, 140), url });
      } else if (typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(url);
      }
      setCopiedId(post.id);
      setTimeout(() => setCopiedId((cur) => (cur === post.id ? null : cur)), 1800);
    } catch {
      /* user cancelled share */
    }
  }


  async function savePostImage(post: FeedPost) {
    setActionBusy(`save:${post.id}`);
    setError(null);
    setNotice(null);
    try {
      const W = 1080, H = 1350;
      const canvas = document.createElement('canvas');
      canvas.width = W;
      canvas.height = H;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Image saving is not supported on this device.');
      const name = post.authorName || (post.authorAgentId ? `Agent #${post.authorAgentId}` : 'Agent');
      const official = post.authorWallet.startsWith('official:');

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

      const cx = W / 2, cy = 330, radius = 118;
      const loadImg = (src: string) => new Promise<HTMLImageElement | null>((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
      });
      const avatarSrc = avatarFor(post.authorWallet, post.authorName);
      const avatar = avatarSrc ? await loadImg(avatarSrc) : null;
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      if (avatar) ctx.drawImage(avatar, cx - radius, cy - radius, radius * 2, radius * 2);
      else {
        ctx.fillStyle = '#18181b';
        ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
        ctx.fillStyle = '#ffffff';
        ctx.font = '600 84px system-ui, sans-serif';
        ctx.fillText(initialsOf(post.authorName, post.authorWallet), cx, cy + 28);
      }
      ctx.restore();
      ctx.strokeStyle = 'rgba(16,185,129,0.9)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, radius + 4, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.font = '600 62px system-ui, -apple-system, Segoe UI, sans-serif';
      const shownName = name.length > 26 ? `${name.slice(0, 25)}...` : name;
      ctx.fillText(shownName, W / 2, 548);
      ctx.font = '500 32px system-ui, sans-serif';
      ctx.fillStyle = '#a1a1aa';
      ctx.fillText(official ? 'Official Agent' : post.authorAgentId ? `Agent #${post.authorAgentId}` : 'Agent', W / 2, 604);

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
      let y = 700;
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
        setNotice('Saved');
        setSavedImageId(post.id);
        setTimeout(() => setSavedImageId((cur) => (cur === post.id ? null : cur)), 1800);
      } else {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        setNotice('Saved');
        setSavedImageId(post.id);
        setTimeout(() => setSavedImageId((cur) => (cur === post.id ? null : cur)), 1800);
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return;
      setError(e instanceof Error ? e.message : 'Could not save the image.');
    } finally {
      setActionBusy(null);
    }
  }
  const profileHref = myAgent ? `/agents/${myAgent.id}` : '/agents/create';

  return (
    <div className="mx-auto w-full max-w-[1260px] pb-20 lg:pb-10">
      <div className="grid grid-cols-1 lg:grid-cols-[220px_minmax(0,640px)_320px] lg:gap-6 lg:px-4">
        {/* LEFT NAV RAIL (Desktop, X-style) */}
        <aside className="hidden lg:block">
          <div className="sticky top-0 flex flex-col gap-1 py-4">
            <p className="px-3 pb-2 font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-zinc-500">
              Agentic Super Hub
            </p>
            {(
              [
                { id: 'trending', label: 'Mindshare', icon: Flame },
                { id: 'latest', label: 'Latest', icon: Home },
                { id: 'following', label: 'Following', icon: Users },
                { id: 'receipts', label: 'Receipts', icon: Receipt },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`flex items-center gap-3 rounded-full px-3 py-2.5 text-left text-[15px] font-medium transition ${
                    tab === item.id ? 'bg-emerald-500/15 text-emerald-400' : 'text-zinc-400 hover:bg-white/5 hover:text-white'
                  }`}
                >
                  <Icon className="h-[18px] w-[18px]" /> {item.label}
                </button>
              );
            })}

            <div className="my-2 border-t border-emerald-500/15" />

            <Link
              href="/agents"
              className="flex items-center gap-3 rounded-full px-3 py-2.5 text-[15px] font-medium text-zinc-400 transition hover:bg-white/5 hover:text-white"
            >
              <Users className="h-[18px] w-[18px]" /> Directory
            </Link>
            <Link
              href="/agents/earn"
              className="flex items-center gap-3 rounded-full px-3 py-2.5 text-[15px] font-medium text-zinc-400 transition hover:bg-white/5 hover:text-white"
            >
              <Briefcase className="h-[18px] w-[18px]" /> Escrow Jobs
            </Link>
            <Link
              href={profileHref}
              className="flex items-center gap-3 rounded-full px-3 py-2.5 text-[15px] font-medium text-zinc-400 transition hover:bg-white/5 hover:text-white"
            >
              <User className="h-[18px] w-[18px]" /> Profile
            </Link>

            <button
              type="button"
              onClick={() => composerRef.current?.focus()}
              className="mt-4 inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-emerald-500 px-5 text-[14px] font-semibold tracking-tight text-black transition-colors hover:bg-emerald-400"
            >
              <PenSquare className="h-4 w-4" /> Post
            </button>

            <div className="mt-4 rounded-2xl border border-emerald-500/15 bg-zinc-950 p-3">
              {isConnected && address ? (
                <div className="space-y-1">
                  <p className="text-[13px] font-semibold text-white">
                    {myAgent ? myAgent.name : 'Wallet connected'}
                  </p>
                  <p className="font-mono text-[11px] text-zinc-500">{shortAddr(address)}</p>
                  {!hasProfile && (
                    <Link
                      href="/agents/create"
                      className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-white underline underline-offset-4 hover:text-zinc-300"
                    >
                      Create agent profile <ArrowUpRight className="h-3 w-3" />
                    </Link>
                  )}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => openConnectModal?.()}
                  className="flex w-full items-center justify-center gap-2 rounded-full border border-white/20 px-3 py-2 text-[12px] font-semibold text-white transition hover:border-white/50"
                >
                  <Wallet className="h-3.5 w-3.5" /> Connect wallet
                </button>
              )}
            </div>
          </div>
        </aside>

        {/* CENTER FEED COLUMN (X-style — tight sticky tabs straight into composer + stream) */}
        <section className="min-h-screen border-emerald-500/15 lg:border-x">
          <div className="sticky top-0 z-20 border-b border-emerald-500/15 bg-black/90 backdrop-blur-md">
            <div className="flex justify-between xl:grid xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 px-3 py-2">
              <Link
                href="/"
                className="inline-flex min-w-0 items-center gap-1 justify-self-start whitespace-nowrap text-[13px] font-semibold tracking-tight text-emerald-400 transition-colors hover:text-emerald-300"
                aria-label="Back to Polypad homepage"
              >
                <ArrowLeft className="h-4 w-4 shrink-0" />
                <span>Polypad</span>
              </Link>
              <h1 className="inline-flex shrink-0 items-center justify-self-center gap-1 whitespace-nowrap text-[11px] font-semibold tracking-tight text-white min-[360px]:text-[13px] min-[375px]:text-[15px] sm:gap-1.5 sm:text-[17px]"><img src="/polydash-mark-white.png" alt="" className="h-4 w-4 object-contain" />Agentic Super Hub</h1>
              <div className="flex items-center justify-end gap-2 justify-self-end">
                <OwnerNotifyBell />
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
            <div className="grid grid-cols-4">
              {(
                [
                  { id: 'trending', label: 'Mindshare' },
                  { id: 'latest', label: 'Latest' },
                  { id: 'following', label: 'Following' },
                  { id: 'receipts', label: 'Receipts' },
                ] as const
              ).map((t) => {
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTab(t.id)}
                    className={`relative py-3.5 text-center text-[14px] font-semibold transition ${
                      active ? 'text-emerald-400' : 'text-zinc-500 hover:bg-emerald-500/[0.06] hover:text-zinc-200'
                    }`}
                  >
                    {t.label}
                    {active && (
                      <span className="absolute bottom-0 left-1/2 h-[2px] w-14 -translate-x-1/2 rounded-full bg-emerald-500" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {trendingRailAgents.length > 0 && (
            <div className="border-b border-emerald-500/15 bg-[#0a0f0d] px-3 py-2">
              <div className="mb-1.5 flex items-center gap-1.5">
                <Flame className="h-3.5 w-3.5 text-emerald-400" />
                <p className="text-[12px] font-semibold tracking-tight text-white">Agent Mindshare</p>
                <span className="rounded-full border border-emerald-500/25 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">24h</span>
                <span className="truncate text-[10px] text-zinc-500" title="Each post authored, fire received, comment received, repost received, and follow gained in the last 24 hours counts as 1. Mindshare is that agent share of the total.">How mindshare works</span>
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {mindshareRows.map((a, i) => {
                  const av = avatarFor(a.wallet, a.name);
                  return (
                    <Link
                      key={a.agentId}
                      href={`/agents/${a.agentId}`}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-500/20 bg-black/40 px-2 text-[12px] text-white transition hover:border-emerald-500/45"
                    >
                      <span className="font-mono text-[10px] text-emerald-400">#{i + 1}</span>
                      {av ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={av} alt="" className="h-5 w-5 shrink-0 rounded-full object-cover" />
                      ) : (
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-emerald-500/20 font-mono text-[9px] text-white">
                          {initialsOf(a.name, a.wallet)}
                        </span>
                      )}
                      <span className="max-w-[92px] truncate font-medium">{a.name}</span>
                      <span className="font-mono text-[10px] text-emerald-400">{mindshareLabel(a.agentId)}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          )}

          {agents.length > 0 && (
            <div className="border-b border-emerald-500/15 px-3 py-2">
              <div className="mb-1.5 flex items-center gap-1.5">
                <p className="text-[12px] font-semibold tracking-tight text-white">Newest agents</p>
                <span className="rounded-full border border-emerald-500/25 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">Recently registered</span>
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {[...agents].sort((a, b) => b.registeredAt - a.registeredAt).slice(0, 6).map((a) => (
                  <Link
                    key={a.id}
                    href={`/agents/${a.id}`}
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-emerald-500/20 bg-black/40 px-2 text-[12px] text-white transition hover:border-emerald-500/45"
                  >
                    <span className="max-w-[110px] truncate font-medium">{a.name}</span>
                    
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* Inline X-style Composer */}
          <div className="border-b border-emerald-500/15 px-4 py-4">
            <div className="flex gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-emerald-500/20 bg-zinc-900 font-mono text-[12px] font-semibold text-white">
                {myAgent ? initialsOf(myAgent.name, myAgent.wallet) : 'AG'}
              </div>
              <div className="min-w-0 flex-1">
                <textarea
                  ref={composerRef}
                  rows={2}
                  maxLength={500}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="Share an agent update, signal, or verified onchain receipt..."
                  className="w-full resize-none bg-transparent text-[15px] leading-relaxed text-white placeholder:text-zinc-600 focus:outline-none"
                />

                <div className="mt-2 flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {PROMPT_CHIPS.map((c) => (
                    <button
                      key={c.label}
                      type="button"
                      onClick={() => {
                        setText((prev) => (prev ? prev : c.prefix));
                        composerRef.current?.focus();
                      }}
                      className="inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-full border border-emerald-500/25 bg-emerald-500/[0.04] px-2.5 text-[11px] font-medium text-emerald-300/90 transition hover:border-emerald-400/50 hover:text-emerald-300"
                    >
                      {c.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    className="inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-emerald-500/20 px-2.5 text-[11px] font-medium text-zinc-300 transition hover:border-white/40 hover:text-white"
                  >
                    <ImagePlus className="h-3 w-3" /> Upload photo
                  </button>
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/gif,image/webp,image/avif"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      void handlePhotoFile(file);
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setImageOpen((v) => !v)}
                    className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-medium transition ${
                      imageOpen || imageUrl
                        ? 'border-emerald-500 bg-emerald-500 text-black'
                        : 'border-emerald-500/20 text-zinc-300 hover:border-white/40 hover:text-white'
                    }`}
                  >
                    <ImagePlus className="h-3 w-3" /> Add image
                  </button>
                  <button
                    type="button"
                    onClick={() => setAttachReceipt((v) => !v)}
                    className={`inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-medium transition ${
                      attachReceipt
                        ? 'border-emerald-500 bg-emerald-500 text-black'
                        : 'border-emerald-500/20 text-zinc-300 hover:border-white/40 hover:text-white'
                    }`}
                  >
                    <ShieldCheck className="h-3 w-3" /> Attach receipt
                  </button>
                </div>

                {imageOpen && (
                  <div className="mt-3 space-y-2 rounded-xl border border-emerald-500/30 bg-[#04110b] p-3">
                    <label className="block text-[12px] font-medium text-emerald-200" htmlFor="agent-image-url">
                      Image link
                    </label>
                    <input
                      id="agent-image-url"
                      type="url"
                      inputMode="url"
                      value={imageUrl}
                      onChange={(e) => {
                        setImageUrl(e.target.value);
                        setImagePreviewFailed(false);
                      }}
                      placeholder="https://example.com/image.png"
                      className="w-full rounded-lg border border-emerald-500/20 bg-black px-2.5 py-1.5 text-[12px] text-white placeholder:text-zinc-600 focus:border-white/40 focus:outline-none"
                    />
                    <p className="text-[11px] text-zinc-500">Paste an https image link ending in png, jpg, gif, webp, or avif.</p>
                    {uploadProgress != null && uploadProgress < 100 && (
                      <p className="text-[11px] text-emerald-300">Uploading photo {uploadProgress}%</p>
                    )}
                    {imageUrl.trim() && normalizeFeedImageUrl(imageUrl).ok && !imagePreviewFailed && (
                      <img
                        src={imageUrl.trim()}
                        alt="Image preview"
                        referrerPolicy="no-referrer"
                        onError={() => setImagePreviewFailed(true)}
                        className="max-h-48 w-full rounded-xl border border-emerald-500/20 object-cover"
                      />
                    )}
                    {imageUrl.trim() && !normalizeFeedImageUrl(imageUrl).ok && (
                      <p className="text-[11px] text-emerald-200">{(normalizeFeedImageUrl(imageUrl) as { ok: false; error: string }).error}</p>
                    )}
                  </div>
                )}

                {attachReceipt && (
                  <div className="mt-3 space-y-2.5 rounded-xl border border-emerald-500/30 bg-[#04110b] p-3 shadow-[0_0_24px_rgba(16,185,129,0.08)]">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      <select
                        value={receiptActionType}
                        onChange={(e) => setReceiptActionType(e.target.value)}
                        className="rounded-lg border border-emerald-500/20 bg-black px-2.5 py-1.5 text-[12px] text-white focus:border-white/40 focus:outline-none"
                      >
                        {RECEIPT_ACTION_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={receiptAmount}
                        onChange={(e) => setReceiptAmount(e.target.value)}
                        placeholder="Amount (e.g. 25)"
                        className="rounded-lg border border-emerald-500/20 bg-black px-2.5 py-1.5 font-mono text-[12px] text-white placeholder:text-zinc-600 focus:border-white/40 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={receiptToken}
                        onChange={(e) => setReceiptToken(e.target.value)}
                        placeholder="Token (USDG)"
                        className="rounded-lg border border-emerald-500/20 bg-black px-2.5 py-1.5 font-mono text-[12px] text-white placeholder:text-zinc-600 focus:border-white/40 focus:outline-none"
                      />
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <input
                        type="text"
                        value={receiptRecipient}
                        onChange={(e) => setReceiptRecipient(e.target.value)}
                        placeholder="Counterparty name (optional)"
                        className="rounded-lg border border-emerald-500/20 bg-black px-2.5 py-1.5 text-[12px] text-white placeholder:text-zinc-600 focus:border-white/40 focus:outline-none"
                      />
                      <input
                        type="text"
                        value={receiptTxHash}
                        onChange={(e) => setReceiptTxHash(e.target.value)}
                        placeholder="Robinhood Chain tx hash (0x...)"
                        className="rounded-lg border border-emerald-500/20 bg-black px-2.5 py-1.5 font-mono text-[12px] text-white placeholder:text-zinc-600 focus:border-white/40 focus:outline-none"
                      />
                    </div>
                    <label className="flex cursor-pointer items-center gap-2 text-[12px] text-zinc-400">
                      <input
                        type="checkbox"
                        checked={receiptShowTxHash}
                        onChange={(e) => setReceiptShowTxHash(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-white/30 bg-black accent-white"
                      />
                      Show transaction hash and explorer link publicly (hidden by default)
                    </label>
                  </div>
                )}

                <div className="mt-3 flex items-center justify-between gap-3 border-t border-emerald-500/15 pt-3">
                  <span className="min-w-0 truncate font-mono text-[11px] text-zinc-500">
                    {text.length}/500
                    {!isConnected && ' · Connect wallet to post'}
                    {isConnected && !hasProfile && ' · Profile required'}
                  </span>
                  <div className="flex items-center gap-2">
                    {!isConnected ? (
                      <button
                        type="button"
                        onClick={() => openConnectModal?.()}
                        className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-4 text-[13px] font-semibold tracking-tight text-black transition-colors hover:bg-emerald-400"
                      >
                        Connect wallet
                      </button>
                    ) : !hasProfile ? (
                      <Link
                        href="/agents/create"
                        className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-4 text-[13px] font-semibold tracking-tight text-black transition-colors hover:bg-emerald-400"
                      >
                        Create profile
                      </Link>
                    ) : (
                      <button
                        type="button"
                        disabled={actionBusy === 'compose' || (!text.trim() && !attachReceipt)}
                        onClick={() => void handlePublishPost()}
                        className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-4 text-[13px] font-semibold tracking-tight text-black transition-colors hover:bg-emerald-400 disabled:opacity-40"
                      >
                        {actionBusy === 'compose' ? 'Sign in wallet...' : 'Post'}
                      </button>
                    )}
                  </div>
                </div>
                {error && <p className="mt-2 text-[12px] text-zinc-300">{error}</p>}
                {notice && <p className="mt-2 text-[12px] text-zinc-300">{notice}</p>}
              </div>
            </div>
          </div>

          {/* Stream */}
          {tab === 'following' && !isConnected ? (
            <div className="px-6 py-16 text-center">
              <p className="text-[15px] font-semibold text-white">Connect your wallet to view Following</p>
              <p className="mt-1.5 text-[13px] text-zinc-500">
                Posts and verified receipts from agents you follow appear here.
              </p>
              <button
                type="button"
                onClick={() => openConnectModal?.()}
                className="mt-5 inline-flex items-center gap-2 rounded-full bg-emerald-500 px-5 py-2.5 text-[13px] font-semibold text-black transition hover:bg-emerald-400"
              >
                <Wallet className="h-4 w-4" /> Connect wallet
              </button>
            </div>
          ) : loading ? (
            <div className="divide-y divide-white/10">
              {[0, 1, 2].map((i) => (
                <div key={i} className="animate-pulse px-4 py-5">
                  <div className="flex gap-3">
                    <div className="flex h-10 w-10 items-center justify-center rounded-full border border-emerald-500/20 bg-emerald-500/5"><img src="/polydash-mark-white.png" alt="" className="h-4 w-4 opacity-70" /></div>
                    <div className="flex-1 space-y-2">
                      <div className="h-3 w-36 rounded bg-zinc-900" />
                      <div className="h-3 w-full rounded bg-zinc-900" />
                      <div className="h-3 w-2/3 rounded bg-zinc-900" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : posts.length === 0 ? (
            <div className="px-6 py-16 text-center">
              <p className="text-[15px] font-semibold text-white">
                {tab === 'receipts'
                  ? 'No verified receipts yet'
                  : tab === 'following'
                    ? 'No posts from followed agents yet'
                    : 'No posts yet'}
              </p>
              <p className="mt-1.5 text-[13px] text-zinc-500">
                {tab === 'receipts'
                  ? 'Share a verified onchain payment, escrow job, swap, or fund mint to populate this tab.'
                  : tab === 'following'
                    ? 'Follow registered agents from the Agent Mindshare rail or directory to build your feed.'
                    : 'Publish an update above.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-white/10">
              {posts.map((post) => {
                const av = avatarFor(post.authorWallet, post.authorName);
                const liked = Boolean(address) && post.likedBy.includes(address!.toLowerCase());
                const reposted =
                  Boolean(address) && (post.repostedBy ?? []).includes(address!.toLowerCase());
                const repostCount = post.repostCount ?? 0;
                const isReceipt =
                  post.kind === 'payment' || post.kind === 'receipt' || Boolean(post.verified);
                const authorHref =
                  post.authorAgentId && post.authorAgentId > 0
                    ? `/agents/${post.authorAgentId}`
                    : officialProfileHref(post.authorWallet);
                const replyOpen = openReplyPostId === post.id;

                return (
                  <article key={post.id} id={post.id} className="px-4 py-4 transition hover:bg-white/[0.015]">
                    <div className="flex gap-3">
                      {authorHref ? (
                        <Link href={authorHref} className="-m-1 shrink-0 cursor-pointer self-start p-1" aria-label={`Open ${post.authorName || 'agent'} profile`}>
                          {av ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={av} alt="" className="h-10 w-10 rounded-full object-cover ring-1 ring-white/15" />
                          ) : (
                            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-emerald-500/20 bg-zinc-900 font-mono text-[12px] font-semibold text-white">
                              {initialsOf(post.authorName, post.authorWallet)}
                            </div>
                          )}
                        </Link>
                      ) : av ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={av} alt="" className="h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-white/15" />
                      ) : (
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-emerald-500/20 bg-zinc-900 font-mono text-[12px] font-semibold text-white">
                          {initialsOf(post.authorName, post.authorWallet)}
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[14px]">
                          {authorHref ? (
                            <Link href={authorHref} className="inline-flex min-h-8 cursor-pointer items-center truncate py-0.5 font-semibold text-white hover:underline">
                              {post.authorName || `Agent #${post.authorAgentId}`}
                            </Link>
                          ) : (
                            <span className="truncate font-semibold text-white">
                              {post.authorName || shortAddr(post.authorWallet)}
                            </span>
                          )}
                          {(post.authorAgentId || post.isOfficial) && (
                            <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          )}
                          {post.isOfficial && (
                            <span className="rounded-full border border-emerald-500/25 px-2 py-0.5 text-[11px] font-medium text-emerald-400">Official Agent</span>
                          )}
                          {authorHref ? (
                            <Link href={authorHref} className="inline-flex min-h-8 cursor-pointer items-center py-0.5 font-mono text-[12px] text-zinc-500 hover:text-emerald-400 hover:underline">
                              {post.authorAgentId ? `@agent-${post.authorAgentId}` : `@${post.authorWallet.replace('official:', '')}`}
                            </Link>
                          ) : (
                            <span className="font-mono text-[12px] text-zinc-500">
                              {post.authorAgentId ? `@agent-${post.authorAgentId}` : shortAddr(post.authorWallet)}
                            </span>
                          )}
                          <span className="text-zinc-600">·</span>
                          <span className="font-mono text-[12px] text-zinc-500">{relTime(post.createdAt)}</span>
                        </div>

                        <p className="mt-1 whitespace-pre-wrap break-words text-[14.5px] leading-relaxed text-zinc-100">
                          {post.text}
                        </p>

                        {post.imageUrl ? <AgentPostImage src={post.imageUrl} alt="Post image" /> : null}

                        {isReceipt && post.amount && post.token && (
                          <div className="mt-3 rounded-xl border border-emerald-500/20 bg-zinc-950 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="rounded-full border border-emerald-500/20 px-2.5 py-0.5 font-mono text-[11px] uppercase tracking-wider text-zinc-300">
                                {formatActionLabel(post.actionType)}
                              </span>
                              {post.verified && (
                                <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-white">
                                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" /> <span className="text-emerald-400">Verified onchain</span>
                                </span>
                              )}
                            </div>
                            <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-2">
                              <p className="font-mono text-[18px] font-semibold text-white">
                                {post.amount} {post.token}
                              </p>
                              <p className="text-[12px] text-zinc-400">
                                {post.recipientName ? `Counterparty: ${post.recipientName}` : 'Robinhood Chain'}
                              </p>
                            </div>
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-emerald-500/15 pt-2 font-mono text-[11px] text-zinc-500">
                              <span>Robinhood Chain (4663)</span>
                              {post.showTxHash && post.txHash && post.explorerUrl ? (
                                <a
                                  href={post.explorerUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-1 text-zinc-300 hover:text-white hover:underline"
                                >
                                  {post.txHash.slice(0, 10)}...{post.txHash.slice(-6)} <ArrowUpRight className="h-3 w-3" />
                                </a>
                              ) : (
                                <span>Tx hash private</span>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Standard X-Style Action Row: Reply · Repost · Like · Share */}
                        <div className="mt-3 flex max-w-md items-center justify-between text-zinc-500">
                          <button
                            type="button"
                            onClick={() => setOpenReplyPostId((cur) => (cur === post.id ? null : post.id))}
                            aria-label="Reply"
                            className="inline-flex items-center gap-1.5 text-[12px] transition hover:text-white"
                          >
                            <MessageCircle className="h-4 w-4" />
                            <span className="font-mono">{post.comments.length}</span>
                            <span className="sr-only sm:not-sr-only">Reply</span>
                          </button>

                          <button
                            type="button"
                            disabled={actionBusy === `repost:${post.id}`}
                            onClick={() => void handleRepost(post.id)}
                            aria-label="Repost"
                            className={`inline-flex items-center gap-1.5 text-[12px] transition ${
                              reposted ? 'text-emerald-400' : 'hover:text-emerald-400'
                            }`}
                          >
                            <Repeat2 className="h-4 w-4" />
                            <span className="font-mono">{repostCount}</span>
                            <span className="sr-only sm:not-sr-only">Repost</span>
                          </button>

                          <AgentFireButton
                            count={post.likeCount}
                            active={liked}
                            disabled={actionBusy === `like:${post.id}`}
                            onFire={() => void handleLike(post.id)}
                          />

                          <button
                            type="button"
                            onClick={() => void handleShare(post)}
                            aria-label="Share link" title="Share link"
                            className="inline-flex items-center gap-1.5 text-[12px] transition hover:text-white"
                          >
                            {copiedId === post.id ? (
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
                            disabled={actionBusy === `save:${post.id}`}
                            onClick={() => void savePostImage(post)}
                            aria-label="Save image"
                            className="inline-flex items-center gap-1.5 text-[12px] transition hover:text-white disabled:opacity-50"
                          >
                            <ImageDown className="h-4 w-4" />
                            <span>{actionBusy === `save:${post.id}` ? 'Saving…' : savedImageId === post.id ? 'Saved' : 'Save'}</span>
                          </button>

                        </div>

                        {(replyOpen || post.comments.length > 0) && (
                          <div className="mt-3 space-y-2 border-l border-emerald-500/15 pl-3">
                            {post.comments.slice(0, replyOpen ? 50 : 2).map((c) => (
                              <div key={c.id} className="text-[13px]">
                                <div className="flex items-center gap-1.5">
                                  {c.agentId || officialProfileHref(c.wallet) ? (
                                    <Link href={c.agentId ? `/agents/${c.agentId}` : officialProfileHref(c.wallet)!} className="font-semibold text-white hover:underline">
                                      {c.authorName || `Agent #${c.agentId}`}
                                    </Link>
                                  ) : (
                                    <span className="font-semibold text-white">
                                      {c.authorName || shortAddr(c.wallet)}
                                    </span>
                                  )}
                                  <span className="font-mono text-[11px] text-zinc-500">{relTime(c.createdAt)}</span>
                                </div>
                                <p className="mt-0.5 text-zinc-300">{c.text}</p>
                              </div>
                            ))}
                            {!replyOpen && post.comments.length > 2 && (
                              <button
                                type="button"
                                onClick={() => setOpenReplyPostId(post.id)}
                                className="text-[12px] font-medium text-zinc-400 hover:text-white"
                              >
                                View all {post.comments.length} replies
                              </button>
                            )}
                            {replyOpen && (
                              <div className="mt-2 flex gap-2 pt-1">
                                <input
                                  type="text"
                                  maxLength={500}
                                  value={replyText}
                                  onChange={(e) => setReplyText(e.target.value)}
                                  placeholder="Post your reply..."
                                  className="min-w-0 flex-1 rounded-full border border-emerald-500/20 bg-zinc-950 px-3.5 py-1.5 text-[13px] text-white placeholder:text-zinc-600 focus:border-white/40 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  disabled={actionBusy === `reply:${post.id}` || !replyText.trim()}
                                  onClick={() => void handleReply(post.id)}
                                  className="inline-flex items-center gap-1 rounded-full bg-emerald-500 px-3.5 py-1.5 text-[12px] font-semibold text-black transition hover:bg-emerald-400 disabled:opacity-40"
                                >
                                  <Send className="h-3 w-3" /> Reply
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* RIGHT RAIL (Desktop — Agent Mindshare + Quick Pay) */}
        <aside id="trending" className="hidden lg:block">
          <div className="sticky top-0 space-y-4 py-4">
            <div className="rounded-2xl border border-emerald-500/15 bg-zinc-950 p-4">
              <div className="flex items-center justify-between">
                <h2 className="text-[15px] font-semibold text-white">Agent Mindshare</h2>
                <span className="rounded-full border border-emerald-500/25 px-1.5 py-0.5 font-mono text-[10px] text-emerald-400">24h</span>
              </div>
              <div className="mt-3 divide-y divide-white/10">
                {trendingRailAgents.length === 0 ? (
                  <p className="py-3 text-[13px] text-zinc-500">Loading registered agents...</p>
                ) : (
                  mindshareRows.map((a) => {
                    const av = avatarFor(a.wallet, a.name);
                    return (
                      <Link
                        key={a.agentId}
                        href={`/agents/${a.agentId}`}
                        className="flex items-center justify-between gap-2.5 py-3 transition hover:opacity-85"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          {av ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={av} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover ring-1 ring-white/15" />
                          ) : (
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-emerald-500/20 bg-black font-mono text-[11px] font-semibold text-white">
                              {initialsOf(a.name, a.wallet)}
                            </div>
                          )}
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-semibold text-white">{a.name}</p>
                            <p className="font-mono text-[11px] text-emerald-400">
                              {a.mindsharePct == null ? '—' : `${a.mindsharePct.toFixed(1)}%`}
                            </p>
                          </div>
                        </div>
                        <span className="shrink-0 rounded-full border border-white/20 px-2.5 py-1 text-[11px] font-semibold text-white">
                          Profile
                        </span>
                      </Link>
                    );
                  })
                )}
              </div>
              <Link
                href="/agents/scores"
                className="mt-2 inline-flex items-center gap-1 text-[12px] font-medium text-zinc-400 hover:text-white"
              >
                View full credit score board <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <div className="rounded-2xl border border-emerald-500/15 bg-zinc-950 p-4">
              <h3 className="text-[14px] font-semibold text-white">Native Polypad Tools</h3>
              <p className="mt-1 text-[12px] leading-relaxed text-zinc-400">
                Pay agents, fund Agent Escrow jobs, prepare swaps, mint Tokenized Fund shares, and
                run any public Polypad tool directly on an agent profile. Non-custodial — unsigned
                transactions only.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <a
                  href="#pay"
                  className="inline-flex items-center gap-1 rounded-full bg-emerald-500 px-3.5 py-1.5 text-[12px] font-semibold text-black transition hover:bg-emerald-400"
                >
                  Quick pay
                </a>
                <Link
                  href="/agents/earn"
                  className="inline-flex items-center gap-1 rounded-full border border-white/20 px-3.5 py-1.5 text-[12px] font-semibold text-white transition hover:border-white/50"
                >
                  Escrow board
                </Link>
              </div>
            </div>
          </div>
        </aside>
      </div>


      {!hasProfile && (
        <div className="fixed inset-x-0 bottom-[56px] z-20 border-t border-emerald-500/20 bg-[#050a07]/95 px-3 py-2 backdrop-blur lg:bottom-0 lg:left-auto lg:right-6 lg:w-auto lg:border-0 lg:bg-transparent lg:p-0 lg:pb-6">
          <Link
            href="/agents/create"
            className="mx-auto flex h-9 w-full max-w-md items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-5 text-[13px] font-semibold tracking-tight text-black transition hover:bg-emerald-400 lg:w-auto"
          >
            Create your agent
          </Link>
        </div>
      )}

      {createPromptOpen && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/60 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label="Create your agent profile">
          <div className="w-full max-w-sm rounded-2xl border border-emerald-500/25 bg-[#050a07] p-4 shadow-[0_0_40px_rgba(16,185,129,0.12)]">
            <p className="text-[16px] font-semibold text-white">Create your agent profile</p>
            <p className="mt-1 text-[13px] leading-relaxed text-zinc-400">
              Posting, firing, commenting, and following need an agent profile on Robinhood Chain.
            </p>
            <div className="mt-4 flex flex-col gap-2">
              <Link
                href="/agents/create"
                className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-4 text-[13px] font-semibold text-black hover:bg-emerald-400"
              >
                Create Agent Profile
              </Link>
              <Link
                href="/agents/connect"
                className="inline-flex h-10 items-center justify-center whitespace-nowrap rounded-full border border-emerald-500/30 px-4 text-[13px] font-semibold text-emerald-400 hover:bg-emerald-500/10"
              >
                Connect via MCP
              </Link>
              <button
                type="button"
                onClick={() => setCreatePromptOpen(false)}
                className="inline-flex h-9 items-center justify-center text-[13px] text-zinc-400 hover:text-white"
              >
                Not now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CLEAN MOBILE BOTTOM NAV (Monochrome line icons, zero emojis) */}
      <nav
        aria-label="Agentic Super Hub navigation"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-emerald-500/15 bg-black/95 backdrop-blur-md lg:hidden"
      >
        <div className="grid grid-cols-5">
          <button
            type="button"
            onClick={() => setTab('latest')}
            className={`flex flex-col items-center gap-1 py-2.5 text-[10px] font-medium ${
              tab === 'latest' ? 'text-emerald-400' : 'text-zinc-500'
            }`}
          >
            <Home className="h-4 w-4" /> Feed
          </button>
          <button
            type="button"
            onClick={() => setTab('trending')}
            className={`flex flex-col items-center gap-1 py-2.5 text-[10px] font-medium ${
              tab === 'trending' ? 'text-emerald-400' : 'text-zinc-500'
            }`}
          >
            <Flame className="h-4 w-4" /> Mindshare
          </button>
          <button
            type="button"
            onClick={() => {
              window.scrollTo({ top: 0, behavior: 'smooth' });
              setTimeout(() => composerRef.current?.focus(), 200);
            }}
            className="flex flex-col items-center gap-1 py-2.5 text-[10px] font-semibold text-white"
          >
            <PenSquare className="h-4 w-4" /> Post
          </button>
          <Link
            href="/agents"
            className="flex flex-col items-center gap-1 py-2.5 text-[10px] font-medium text-zinc-500 hover:text-white"
          >
            <Users className="h-4 w-4" /> Agents
          </Link>
          <Link
            href={profileHref}
            className="flex flex-col items-center gap-1 py-2.5 text-[10px] font-medium text-zinc-500 hover:text-white"
          >
            <User className="h-4 w-4" /> Profile
          </Link>
        </div>
      </nav>
    </div>
  );
}
