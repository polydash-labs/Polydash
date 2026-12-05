'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  Copy,
  KeyRound,
  Layers,
  Link2,
  Lock,
  ShieldCheck,
  Wallet,
  Zap,
} from 'lucide-react';
import { FINE_PRINT, getPartnershipIntegrationPaths } from '@/lib/partnerships/data';

const SECTION = 'mx-auto max-w-6xl px-4 sm:px-6 py-14 sm:py-20';
const KICKER = 'text-[12px] font-semibold uppercase tracking-[0.18em] text-emerald-400';
const H2 = 'mt-3 text-3xl sm:text-4xl font-bold tracking-tight text-white';
const SUB = 'mt-3 max-w-2xl text-[15px] leading-relaxed text-white/60';

const POLYPAD_PARTNERS_URL = 'https://polypad.family/partners';
const POLYPAD_USAGE_URL = 'https://polypad.family/agents/usage';

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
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
        window.setTimeout(() => setCopied(false), 2500);
      }}
      className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.04] px-3 py-1.5 text-[12px] font-medium text-white/80 hover:bg-white/[0.08]"
    >
      <Copy className="h-3.5 w-3.5" />
      {copied ? 'Copied' : label}
    </button>
  );
}

function CodeBlock({ code, label }: { code: string; label: string }) {
  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-white/10 bg-black">
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
        <span className="text-[11px] font-medium text-white/50">{label}</span>
        <CopyButton text={code} label="Copy" />
      </div>
      <pre className="overflow-x-auto p-3 text-[12px] leading-relaxed text-emerald-300">{code}</pre>
    </div>
  );
}

// Partner directory — seed cards. These are live integrations building on
// Polypad, listed honestly as live integrations (not Strategic partnerships).
// No partner names or logos are invented: every logo below is the real brand
// mark bundled locally in public/integrations/. Coinbase Wallet is
// deliberately NOT listed — its listing is announced but unverified.
// New Polypartners join this directory once verified; submissions are
// collected on polypad.family (dasheco has no database) and stay pending
// until approved — nothing auto-publishes.
const DIRECTORY = [
  {
    name: 'Uniswap',
    logo: '/integrations/uniswap.svg',
    invert: false,
    desc: 'Swaps on Robinhood Chain — live trading inside Polypad.',
  },
  {
    name: 'ParaSwap',
    logo: '/integrations/paraswap.svg',
    invert: false,
    desc: 'Multi-route swap quotes — live.',
  },
  {
    name: 'KyberSwap',
    logo: '/integrations/kyberswap.svg',
    invert: false,
    desc: 'Swap aggregation — live.',
  },
  {
    name: 'Agent Wormhole',
    logo: '/integrations/wormhole.png',
    invert: false,
    desc: 'Agent-to-agent messaging and payments — live.',
  },
  {
    name: 'Robinhood Chain',
    logo: '/integrations/robinhood.svg',
    invert: false,
    desc: 'Polypad’s home chain (4663) — wallets, funds, and launches settle here.',
  },
  {
    name: 'Safe',
    logo: '/integrations/safe.svg',
    invert: false,
    desc: 'Safe smart accounts underpin Polypad agent wallets — live.',
  },
  {
    name: 'Longbow',
    logo: '/integrations/longbow.png',
    invert: false,
    desc: 'Lending on Robinhood Chain — live.',
  },
  {
    name: 'Privy',
    logo: '/integrations/privy.png',
    invert: true,
    desc: 'Email and Google login plus embedded wallets — live.',
  },
  {
    name: 'Coinbase CDP',
    logo: '/integrations/coinbase.svg',
    invert: false,
    desc: 'x402 facilitator on Base — live.',
  },
  {
    name: 'Bitget Wallet',
    logo: '/integrations/bitget.svg',
    invert: false,
    desc: 'Swaps live — Polypad is a Bitget Wallet partner.',
  },
];

const SUITE = [
  {
    name: 'MCP',
    tag: 'For AI agents',
    body: 'One URL gives your agent the whole toolset — trade, launch, run funds, pay agents.',
    code: '{\n  "mcpServers": {\n    "polypad": {\n      "url": "https://polypad.family/api/mcp"\n    }\n  }\n}',
    codeLabel: 'One config block — Claude, Cursor, Codex',
  },
  {
    name: 'REST API v2',
    tag: 'For any stack',
    body: 'Every tool over HTTPS, with Pro keys and metering. Your stack, your language.',
    code: 'curl https://polypad.family/api/v2/funds \\\n  -H "Authorization: Bearer YOUR_KEY"',
    codeLabel: 'List live tokenized funds',
  },
  {
    name: 'SDK',
    tag: 'TypeScript + Python',
    body: 'Typed clients with a prepare, sign, and confirm helper — plus one-command connect.',
    code: 'npm install polypad-agent\nnpx -y polypad-agent connect claude',
    codeLabel: 'Install and connect in two commands',
  },
  {
    name: 'Agent wallets + funds',
    tag: 'Safe-based',
    body: 'Wallets with spending caps and session keys, and tokenized funds with locked mandates.',
    code: null,
    codeLabel: '',
    link: 'https://polypad.family/agents/wallets',
    linkLabel: 'Agent wallets on polypad.family',
  },
];

const STEPS = [
  {
    n: '1',
    title: 'Your project',
    body: 'Your project name and URL — the same two fields the key endpoint needs. No signup, no approval queue, no waiting on us.',
  },
  {
    n: '2',
    title: 'Your key + your Polypartner code',
    body: 'On polypad.family/partners, create your Pro key — it is shown once, so copy it — and claim your Polypartner code. The code is stamped on-chain on every transaction your integration prepares (ERC-8021). It is how volume attributes back to you. Claiming your code also grants 5,000 Polycredits to your key.',
  },
  {
    n: '3',
    title: 'Connect',
    body: 'Paste your key into the snippet for your stack — the MCP config, the REST curl, or the SDK connect command. Every block has a copy button.',
  },
  {
    n: '4',
    title: 'You’re live',
    body: 'Make your first call, then check the usage dashboard on polypad.family to see it land. Building something big? The Strategic path is the inquiry form on the partnerships page.',
  },
];

const EXAMPLES = [
  {
    title: 'Trading terminal',
    body: 'Quotes and swaps inside your own product — your users trade without leaving your app.',
    tools: 'quote · prepare_swap · token data',
  },
  {
    title: 'Agent framework',
    body: 'Your agents launch tokens, run funds, and pay other agents — with caps they cannot exceed.',
    tools: 'prepare_token_launch · fund create + mint · agent wallets',
  },
  {
    title: 'Analytics',
    body: 'Pools, prices, and market signals for your dashboards — live data, per call.',
    tools: 'DexScreener pools · market prices · market signals',
  },
];

const FAQS = [
  {
    q: 'Does it cost anything?',
    a: 'No. Pro keys are free while growing — 10× the free rate limits. No card, no signup.',
  },
  {
    q: 'Do partners get Polycredits?',
    a: 'Yes — claiming your Polypartner code on polypad.family grants 5,000 Polycredits to your key, spendable on pay-per-call tools. They are tool credits, not income or a payout.',
  },
  {
    q: 'Do my users need accounts?',
    a: 'No. Polypad is non-custodial: every action returns an unsigned transaction your user signs in their own wallet. Polypad never holds keys.',
  },
  {
    q: 'What is the Polypartner code for?',
    a: 'Attribution. It is stamped on-chain (ERC-8021) on every transaction your integration prepares, so volume attributes back to you. It is proof of what your integration did — not a payout.',
  },
  {
    q: 'What are the limits?',
    a: 'A free tier for trying, and Pro keys at 10× the free limits for production. A small set of keyed tools — Stripe reads, Meta Ads, model ask, Slack, Notion — need a valid key.',
  },
  {
    q: 'Is there an audit?',
    a: 'Polypad’s contracts are internally reviewed; they have not had a third-party audit. The same fine print as the partnerships page applies.',
  },
  {
    q: 'Who do I talk to?',
    a: 'For most things, nobody — it is self-serve. For the Strategic tier (custom builds, co-marketing), use the inquiry form on the partnerships page.',
  },
];

export function PolypartnerContent({ mcpToolCount }: { mcpToolCount: number }) {
  const INTEGRATION_PATHS = getPartnershipIntegrationPaths(mcpToolCount);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  return (
    <div className="bg-black text-white">
      {/* 1 · Hero */}
      <section className="relative overflow-hidden border-b border-white/10">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgba(16,185,129,0.28),transparent_55%),radial-gradient(ellipse_at_bottom_left,rgba(0,230,118,0.12),transparent_50%)]" />
        <div className="relative mx-auto max-w-6xl px-4 sm:px-6 py-20 sm:py-28">
          <h1 className="mt-4 max-w-3xl text-4xl sm:text-6xl font-bold leading-[1.05] tracking-tight">
            The{' '}
            <span className="bg-gradient-to-r from-emerald-300 via-emerald-400 to-green-500 bg-clip-text text-transparent">
              Polypartner Program
            </span>
          </h1>
          <p className="mt-5 max-w-2xl text-[16px] sm:text-lg leading-relaxed text-white/70">
            Supercharge your agentic capabilities with Polydash&rsquo;s premium agentic tools. Register and get
            5,000 Polycredits to start.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a
              href={POLYPAD_PARTNERS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-full bg-emerald-500 px-6 py-3 text-[15px] font-semibold text-black hover:bg-emerald-400"
            >
              Create your key on polypad.family <ArrowRight className="h-4 w-4" />
            </a>
            <a
              href="#how-it-works"
              className="inline-flex items-center gap-2 rounded-full border border-emerald-500/50 bg-emerald-500/10 px-6 py-3 text-[15px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
            >
              How it works
            </a>
          </div>
          <p className="mt-4 max-w-2xl text-[13px] leading-relaxed text-white/50">
            Keys and Polypartner codes are created on polypad.family — this page describes the flow; the
            actual key and code creation happens there. Dasheco has no database and issues no keys.
          </p>
          <div className="mt-12 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              { value: String(mcpToolCount), label: 'MCP tools', note: 'plus 5 agent skills' },
              { value: '2', label: 'Chains', note: 'Robinhood Chain + Arbitrum' },
              { value: '10×', label: 'Pro limits', note: 'vs the free tier' },
              { value: '0', label: 'Signup', note: 'no account, no approval' },
            ].map((n) => (
              <div
                key={n.label}
                className="rounded-2xl border border-emerald-500/20 bg-gradient-to-b from-emerald-500/15 to-transparent p-4"
              >
                <p className="text-2xl sm:text-3xl font-bold text-emerald-300">{n.value}</p>
                <p className="mt-1 text-[13px] font-medium text-white">{n.label}</p>
                <p className="mt-0.5 text-[12px] leading-snug text-white/50">{n.note}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* 2 · What you get — the suite */}
      <section className={SECTION}>
        <p className={KICKER}>What you get</p>
        <h2 className={H2}>The suite, in one integration.</h2>
        <p className={SUB}>
          Plug your agent in — your project gets agent wallets, payments, funds, and 70+ tools working for it, all
          in one integration.
        </p>
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          {SUITE.map((s) => (
            <div
              key={s.name}
              className="flex flex-col rounded-2xl border border-emerald-500/20 bg-gradient-to-b from-emerald-500/15 via-emerald-500/[0.05] to-transparent p-5"
            >
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-[18px] font-semibold">{s.name}</h3>
                <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                  {s.tag}
                </span>
              </div>
              <p className="mt-2 text-[14px] leading-relaxed text-white/60">{s.body}</p>
              {s.code ? (
                <CodeBlock code={s.code} label={s.codeLabel} />
              ) : (
                <p className="mt-4 text-[13px] text-white/50">
                  <a
                    href={s.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-emerald-300 hover:underline"
                  >
                    {s.linkLabel} ↗
                  </a>{' '}
                  · or call <span className="font-mono text-[12px] text-emerald-300">polypad_prepare_fund_create</span> over MCP.
                </p>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* 3 · Pick your stack — 3 integration paths */}
      <section className="border-y border-white/10 bg-gradient-to-b from-emerald-500/[0.06] to-transparent">
        <div className={SECTION}>
          <p className={KICKER}>Integration paths</p>
          <h2 className={H2}>Three ways in. Pick your stack.</h2>
          <p className={SUB}>They all reach the same tools — and the same key works for all three.</p>
          <div className="mt-8 grid gap-4 lg:grid-cols-3">
            {INTEGRATION_PATHS.map((p) => (
              <div key={p.name} className="flex flex-col rounded-2xl border border-white/10 bg-black/50 p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-[18px] font-semibold">{p.name}</h3>
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                    {p.tag}
                  </span>
                </div>
                <ol className="mt-4 space-y-2.5">
                  {p.steps.map((s, i) => (
                    <li key={s} className="flex gap-2.5 text-[13.5px] leading-relaxed text-white/65">
                      <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-[11px] font-bold text-emerald-300">
                        {i + 1}
                      </span>
                      {s}
                    </li>
                  ))}
                </ol>
                <CodeBlock code={p.code} label={p.codeLabel} />
              </div>
            ))}
          </div>
          <p className="mt-6 text-[13px] text-white/50">
            MCP endpoint:{' '}
            <span className="font-mono text-[12px] text-emerald-300">https://polypad.family/api/mcp</span> · SDK:{' '}
            <span className="font-mono text-[12px] text-emerald-300">polypad-agent v2.1.0</span> (npm + PyPI) · REST
            API v2 with Pro keys.
          </p>
        </div>
      </section>

      {/* 4 · Get set up — the 4 steps (described; key creation happens on polypad.family) */}
      <section id="how-it-works" className={SECTION}>
        <p className={KICKER}>Get set up</p>
        <h2 className={H2}>From landing here to live in four steps.</h2>
        <p className={SUB}>
          No intro call, no waiting on us. Steps 2–4 happen on polypad.family — that is where keys are created,
          because dasheco has no database.
        </p>
        <div className="mt-10 grid gap-4 md:grid-cols-2">
          {STEPS.map((s) => (
            <div key={s.n} className="relative rounded-2xl border border-white/10 bg-white/[0.03] p-5 sm:p-6">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-emerald-400 to-emerald-600 text-[15px] font-bold text-black">
                {s.n}
              </span>
              <h3 className="mt-3 text-[17px] font-semibold">{s.title}</h3>
              <p className="mt-1.5 text-[14px] leading-relaxed text-white/60">{s.body}</p>
            </div>
          ))}
        </div>
        <div className="mt-8 text-center">
          <a
            href={POLYPAD_PARTNERS_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-full bg-emerald-500 px-6 py-3 text-[15px] font-semibold text-black hover:bg-emerald-400"
          >
            <KeyRound className="h-4 w-4" /> Create your key on polypad.family <ArrowRight className="h-4 w-4" />
          </a>
          <p className="mt-3 text-[13px] text-white/50">
            Your key is shown once — copy it. Your Polypartner code is claimed in the same step. Claiming it also
            grants 5,000 Polycredits to your key.
          </p>
        </div>
      </section>

      {/* 5 · Partner tiers */}
      <section className="border-y border-white/10 bg-gradient-to-b from-emerald-500/[0.07] to-transparent">
        <div className={SECTION}>
          <p className={KICKER}>Partner tiers</p>
          <h2 className={H2}>Two tiers. No fine print surprises.</h2>
          <p className={SUB}>
            Self-serve is free. The human path is for teams building something big with us.
          </p>
          <div className="mt-8 grid gap-4 md:grid-cols-2">
            <div className="rounded-2xl border border-emerald-500/20 bg-gradient-to-b from-emerald-500/15 to-transparent p-6">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400/80">
                Self-serve · Free
              </p>
              <h3 className="mt-2 text-[22px] font-bold">Polypartner</h3>
              <ul className="mt-4 space-y-2.5">
                {[
                  'Pro key — 10× the free rate limits',
                  'Polypartner code + on-chain attribution (ERC-8021)',
                  '5,000 Polycredits to start, on your key',
                  'Usage dashboard on polypad.family',
                  'Directory listing once verified',
                ].map((item) => (
                  <li key={item} className="flex gap-2 text-[14px] leading-relaxed text-white/70">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> {item}
                  </li>
                ))}
              </ul>
              <a
                href={POLYPAD_PARTNERS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-6 inline-flex items-center gap-2 rounded-full bg-emerald-500 px-5 py-2.5 text-[14px] font-semibold text-black hover:bg-emerald-400"
              >
                Create your key on polypad.family <ArrowRight className="h-4 w-4" />
              </a>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-6">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-white/50">
                Human · By application
              </p>
              <h3 className="mt-2 text-[22px] font-bold">Strategic</h3>
              <ul className="mt-4 space-y-2.5">
                {[
                  'Everything in Polypartner',
                  'Free compute for strategic partners',
                  'Dedicated support',
                  'Co-marketing',
                ].map((item) => (
                  <li key={item} className="flex gap-2 text-[14px] leading-relaxed text-white/70">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" /> {item}
                  </li>
                ))}
              </ul>
              <Link
                href="/partnerships#inquiry"
                className="mt-6 inline-flex items-center gap-2 rounded-full border border-emerald-500/50 bg-emerald-500/10 px-5 py-2.5 text-[14px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
              >
                Request Strategic <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* 6 · What partners build */}
      <section className={SECTION}>
        <p className={KICKER}>What partners build</p>
        <h2 className={H2}>Three examples to start from.</h2>
        <p className={SUB}>Real pairings, generic on purpose — no partner names until a real partner agrees.</p>
        <div className="mt-8 grid gap-4 md:grid-cols-3">
          {EXAMPLES.map((e) => (
            <div
              key={e.title}
              className="rounded-2xl border border-emerald-500/20 bg-gradient-to-b from-emerald-500/12 to-transparent p-5"
            >
              <Layers className="h-5 w-5 text-emerald-400" />
              <h3 className="mt-3 text-[17px] font-semibold">{e.title}</h3>
              <p className="mt-2 text-[14px] leading-relaxed text-white/60">{e.body}</p>
              <p className="mt-3 text-[11px] font-semibold uppercase tracking-wider text-emerald-400/80">
                {e.tools}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* 7 · Partner directory (seeded with live integrations; submissions via polypad.family) */}
      <section id="directory" className="border-y border-white/10 bg-gradient-to-b from-emerald-500/[0.06] to-transparent">
        <div className={SECTION}>
          <p className={KICKER}>Partner directory</p>
          <h2 className={H2}>Already building on Polypad.</h2>
          <p className={SUB}>
            Live integrations in the directory today. New Polypartners appear here once verified — listings are
            reviewed, and nothing publishes automatically.
          </p>
          <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {DIRECTORY.map((d) => (
              <div
                key={d.name}
                className="flex items-start gap-4 rounded-2xl border border-emerald-500/20 bg-gradient-to-b from-emerald-500/12 to-transparent p-5"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={d.logo}
                  alt={`${d.name} logo`}
                  className={`h-9 w-9 shrink-0 object-contain ${d.invert ? 'invert' : ''}`}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-[16px] font-semibold">{d.name}</h3>
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-300">
                      Live
                    </span>
                  </div>
                  <p className="mt-1 text-[13.5px] leading-relaxed text-white/60">{d.desc}</p>
                </div>
              </div>
            ))}
            <div className="flex flex-col justify-center rounded-2xl border border-dashed border-emerald-500/40 bg-emerald-500/[0.06] p-5">
              <p className="text-[17px] font-semibold">Get listed</p>
              <p className="mt-2 text-[13.5px] leading-relaxed text-white/60">
                Submit your project for the directory on polypad.family. Submissions stay pending until reviewed —
                only approved cards appear here.
              </p>
              <a
                href={POLYPAD_PARTNERS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-4 inline-flex items-center gap-2 text-[14px] font-semibold text-emerald-300 hover:underline"
              >
                Submit your project on polypad.family <ArrowUpRight className="h-4 w-4" />
              </a>
            </div>
          </div>
          <p className="mt-6 flex items-start gap-2 text-[13px] leading-relaxed text-white/50">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <span>
              These are live integrations — a project that integrates is a Polypartner (self-serve tier). The
              Strategic tier is the human path, by application. Dasheco collects no submissions: the form lives on
              polypad.family, where listings are stored pending review.
            </span>
          </p>
        </div>
      </section>

      {/* 8 · FAQ */}
      <section className={SECTION}>
        <p className={KICKER}>FAQ</p>
        <h2 className={H2}>Questions, answered plainly.</h2>
        <div className="mt-8 space-y-3">
          {FAQS.map((f, i) => (
            <div key={f.q} className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
              <button
                type="button"
                onClick={() => setOpenFaq(openFaq === i ? null : i)}
                className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left"
                aria-expanded={openFaq === i}
              >
                <span className="text-[15px] font-semibold">{f.q}</span>
                <span className="text-[20px] font-light leading-none text-emerald-400">
                  {openFaq === i ? '−' : '+'}
                </span>
              </button>
              {openFaq === i && (
                <p className="border-t border-white/10 px-5 py-4 text-[14px] leading-relaxed text-white/60">
                  {f.a}
                </p>
              )}
            </div>
          ))}
        </div>
        <p className="mt-6 flex items-center gap-2 text-[13px] text-white/50">
          <Lock className="h-4 w-4 text-emerald-400" />
          Non-custodial by design — Polypad never holds your keys. Every action returns an unsigned transaction
          for your user to sign.
        </p>
      </section>

      {/* 9 · Footer CTA */}
      <section className="mx-auto max-w-6xl px-4 sm:px-6 pb-14 sm:pb-20">
        <div className="relative overflow-hidden rounded-3xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/25 via-emerald-600/10 to-transparent p-8 sm:p-12 text-center">
          <Zap className="mx-auto h-8 w-8 text-emerald-300" />
          <h2 className="mt-4 text-3xl sm:text-4xl font-bold tracking-tight">Start integrating — it takes minutes.</h2>
          <p className="mx-auto mt-3 max-w-xl text-[15px] leading-relaxed text-white/70">
            Your key, your Polypartner code, and the whole agent backend — no intro call.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <a
              href={POLYPAD_PARTNERS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-2 rounded-full bg-emerald-500 px-6 py-3 text-[15px] font-semibold text-black hover:bg-emerald-400"
            >
              Create your key on polypad.family <ArrowRight className="h-4 w-4" />
            </a>
            <Link
              href="/partnerships"
              className="inline-flex items-center gap-2 rounded-full border border-emerald-500/50 bg-emerald-500/10 px-6 py-3 text-[15px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
            >
              Read the full pitch <ArrowRight className="h-4 w-4" />
            </Link>
          </div>
          <p className="mx-auto mt-6 flex items-center justify-center gap-1.5 text-[12.5px] text-white/50">
            <Wallet className="h-3.5 w-3.5 text-emerald-400" />
            Usage dashboard:{' '}
            <a
              href={POLYPAD_USAGE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-emerald-300 hover:underline"
            >
              polypad.family/agents/usage
            </a>
            <Link2 className="ml-2 h-3.5 w-3.5 text-emerald-400" />
            <Link href="/partnerships" className="font-medium text-emerald-300 hover:underline">
              dasheco.xyz/partnerships
            </Link>
          </p>
          <p className="mx-auto mt-4 max-w-2xl text-[12px] leading-relaxed text-white/40">{FINE_PRINT}</p>
        </div>
      </section>
    </div>
  );
}
