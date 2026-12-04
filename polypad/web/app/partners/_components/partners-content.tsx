'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { TERMS_VERSION } from '@/lib/agents-api/terms';
import {
  DIRECTORY_SEED,
  isValidPartnerCode,
  suggestPartnerCode,
  type DirectoryListing,
} from '@/lib/partners';
import {
  CTA_OUTLINE,
  CTA_PRIMARY,
  DARK_CARD,
  EMERALD_CARD,
  EMERALD_CARD_STRONG,
  H2,
  HERO_GLOW,
  KICKER,
  PLAIN_CARD,
  SECTION,
  SUB,
  SectionHead,
  StatTiles,
} from '@/lib/ui/template';

type Stack = 'mcp' | 'rest' | 'sdk';

const KEY_PLACEHOLDER = 'pp_live_…';
const STRATEGIC_URL = 'https://dasheco.xyz/partnerships';

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          /* clipboard unavailable — user can select manually */
        }
      }}
      className="shrink-0 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-[12px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
    >
      {copied ? 'Copied' : label}
    </button>
  );
}

function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <div className="relative rounded-xl border border-white/10 bg-black/70">
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-white/40">{label ?? 'Copy + paste'}</span>
        <CopyButton text={code} />
      </div>
      <pre className="overflow-x-auto p-3 text-[12.5px] leading-relaxed text-emerald-100/90">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="text-[13px] font-semibold text-white">{label}</span>
      {hint ? <span className="mt-0.5 block text-[12px] text-white/50">{hint}</span> : null}
      <span className="mt-1.5 block">{children}</span>
    </label>
  );
}

const INPUT =
  'w-full rounded-xl border border-white/15 bg-black/60 px-3.5 py-2.5 text-[14px] text-white placeholder:text-white/30 outline-none focus:border-emerald-500/60';

function DirectoryCard({
  name,
  tag,
  description,
  logoSrc,
  initials,
}: {
  name: string;
  tag: string;
  description: string;
  logoSrc?: string | null;
  initials: string;
}) {
  return (
    <div className={PLAIN_CARD}>
      <div className="flex items-center gap-3">
        {logoSrc ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logoSrc} alt={`${name} logo`} className="h-10 w-10 rounded-xl border border-white/10 bg-white object-contain p-1" />
        ) : (
          <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-[15px] font-bold text-emerald-300">
            {initials}
          </span>
        )}
        <div className="min-w-0">
          <p className="truncate text-[15px] font-semibold text-white">{name}</p>
          <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-400">{tag}</p>
        </div>
      </div>
      <p className="mt-3 text-[13px] leading-relaxed text-white/60">{description}</p>
    </div>
  );
}

function initialsOf(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('');
}

export function PartnersContent({
  mcpToolCount,
  approvedPartners,
}: {
  mcpToolCount: number;
  approvedPartners: DirectoryListing[];
}) {
  // --- stack picker (shared by §4.3 and step 3) ---
  const [stack, setStack] = useState<Stack>('mcp');
  // --- stepper state ---
  const [step, setStep] = useState(1);
  const [projectName, setProjectName] = useState('');
  const [projectUrl, setProjectUrl] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [step1Error, setStep1Error] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [keyId, setKeyId] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyError, setKeyError] = useState('');
  const [keyCopied, setKeyCopied] = useState(false);
  const [code, setCode] = useState('');
  const [codeState, setCodeState] = useState<'idle' | 'checking' | 'available' | 'taken' | 'claimed' | 'error'>('idle');
  const [codeMsg, setCodeMsg] = useState('');
  const [creditsGranted, setCreditsGranted] = useState<number | null>(null);
  const [testBusy, setTestBusy] = useState(false);
  const [testOut, setTestOut] = useState('');
  // --- directory submission form ---
  const [dirName, setDirName] = useState('');
  const [dirUrl, setDirUrl] = useState('');
  const [dirDesc, setDirDesc] = useState('');
  const [dirCode, setDirCode] = useState('');
  const [dirEmail, setDirEmail] = useState('');
  const [dirLogoUrl, setDirLogoUrl] = useState('');
  const [dirUploading, setDirUploading] = useState(false);
  const [dirBusy, setDirBusy] = useState(false);
  const [dirMsg, setDirMsg] = useState('');
  const logoInputRef = useRef<HTMLInputElement>(null);

  const keyForSnippets = apiKey || KEY_PLACEHOLDER;

  const snippets: Record<Stack, { title: string; code: string }> = {
    mcp: {
      title: 'MCP — one config block',
      code: `{\n  "mcpServers": {\n    "polypad": {\n      "url": "https://polypad.family/api/mcp",\n      "headers": { "x-api-key": "${keyForSnippets}" }\n    }\n  }\n}`,
    },
    rest: {
      title: 'REST — curl',
      code: `curl "https://polypad.family/api/agents/v2/funds?limit=3" \\\n  -H "x-api-key: ${keyForSnippets}"`,
    },
    sdk: {
      title: 'SDK — one-command connect',
      code: `npm install polypad-agent\nnpx -y polypad-agent connect claude --key ${keyForSnippets}`,
    },
  };

  function startStep2() {
    if (projectName.trim().length < 2 || projectName.trim().length > 48) {
      setStep1Error('Give your project a name, 2 to 48 characters.');
      return;
    }
    if (!/^https?:\/\//i.test(projectUrl.trim())) {
      setStep1Error('Add an http(s) address for your project — your site or profile.');
      return;
    }
    setStep1Error('');
    setCode((c) => c || suggestPartnerCode(projectName.trim()));
    setStep(2);
  }

  async function createKey() {
    if (!acceptedTerms) {
      setKeyError('Accept the operator terms first.');
      return;
    }
    setKeyBusy(true);
    setKeyError('');
    try {
      const r = await fetch('/api/agents/v1/keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          agentName: projectName.trim(),
          operatorUrl: projectUrl.trim(),
          acceptTerms: true,
          termsVersion: TERMS_VERSION,
        }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) {
        setKeyError(String(j?.message ?? 'Could not create the key.') + (Array.isArray(j?.details) ? ` ${j.details.join(' ')}` : ''));
        return;
      }
      setApiKey(String(j.apiKey));
      setKeyId(String(j.keyId));
    } catch {
      setKeyError('The server did not answer. Try again in a moment.');
    } finally {
      setKeyBusy(false);
    }
  }

  async function checkCode() {
    const c = code.trim().toLowerCase();
    if (!isValidPartnerCode(c)) {
      setCodeState('error');
      setCodeMsg('Codes are 1–24 lowercase letters, numbers, - or _.');
      return;
    }
    setCodeState('checking');
    setCodeMsg('');
    try {
      const r = await fetch(`/api/partners/code?code=${encodeURIComponent(c)}`);
      const j = await r.json().catch(() => null);
      if (!r.ok) {
        setCodeState('error');
        setCodeMsg(String(j?.message ?? 'Could not check the code.'));
        return;
      }
      if (j.available) {
        setCodeState('available');
        setCodeMsg('Available — claim it below.');
      } else {
        setCodeState('taken');
        setCodeMsg('Already claimed. Try another.');
      }
    } catch {
      setCodeState('error');
      setCodeMsg('The server did not answer. Try again in a moment.');
    }
  }

  async function claimCode() {
    const c = code.trim().toLowerCase();
    if (!apiKey || !keyId) {
      setCodeMsg('Create your key first — the code is claimed with the key it belongs to.');
      setCodeState('error');
      return;
    }
    if (!isValidPartnerCode(c)) {
      setCodeState('error');
      setCodeMsg('Codes are 1–24 lowercase letters, numbers, - or _.');
      return;
    }
    setCodeState('checking');
    setCodeMsg('');
    try {
      const r = await fetch('/api/partners/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          code: c,
          keyId,
          agentName: projectName.trim(),
          operatorUrl: projectUrl.trim(),
          contactEmail: contactEmail.trim() || undefined,
        }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) {
        setCodeState(j?.error === 'code_taken' ? 'taken' : 'error');
        setCodeMsg(String(j?.message ?? 'Could not claim the code.'));
        return;
      }
      setCodeState('claimed');
      setCreditsGranted(typeof j?.creditsGrantedCents === 'number' ? j.creditsGrantedCents : null);
      setCodeMsg(`Claimed — stamped as ${String(j.ref)} on transactions your integration prepares.`);
    } catch {
      setCodeState('error');
      setCodeMsg('The server did not answer. Try again in a moment.');
    }
  }

  async function testCall() {
    if (!apiKey) return;
    setTestBusy(true);
    setTestOut('');
    try {
      const r = await fetch('/api/agents/v2/funds?limit=3', { headers: { 'x-api-key': apiKey } });
      const j = await r.json().catch(() => null);
      const shown = JSON.stringify(j, null, 2) ?? String(r.status);
      setTestOut(`HTTP ${r.status}\n${shown.slice(0, 900)}${shown.length > 900 ? '\n…' : ''}`);
    } catch {
      setTestOut('The request did not complete. Check your connection and try again.');
    } finally {
      setTestBusy(false);
    }
  }

  async function uploadLogoFile(file: File) {
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
      setDirMsg('Logo must be a PNG, JPG, WEBP or GIF image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setDirMsg('Logo must be 5 MB or smaller.');
      return;
    }
    setDirUploading(true);
    setDirMsg('');
    try {
      const res = await fetch('/api/upload/logo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contentType: file.type }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(String(data?.error ?? 'Upload failed'));
      const formData = new FormData();
      const fields = data?.fields;
      if (!data?.uploadUrl || !fields || typeof fields !== 'object') throw new Error('Upload failed');
      for (const [k, v] of Object.entries(fields)) formData.append(k, String(v));
      formData.append('file', file);
      const upload = await fetch(data.uploadUrl, { method: 'POST', body: formData });
      if (!upload.ok) throw new Error(`Upload failed (${upload.status})`);
      setDirLogoUrl(String(data.publicUrl));
      setDirMsg('Logo uploaded.');
    } catch (e) {
      setDirMsg(e instanceof Error ? e.message : 'Logo upload failed — paste a logo URL instead.');
    } finally {
      setDirUploading(false);
      if (logoInputRef.current) logoInputRef.current.value = '';
    }
  }

  async function submitDirectory() {
    if (dirName.trim().length < 2 || dirName.trim().length > 48) {
      setDirMsg('Give the listing a name, 2 to 48 characters.');
      return;
    }
    if (!/^https?:\/\//i.test(dirUrl.trim())) {
      setDirMsg('Add an http(s) address for your project.');
      return;
    }
    if (dirDesc.trim().length < 10 || dirDesc.trim().length > 280) {
      setDirMsg('Describe your project in 10–280 characters.');
      return;
    }
    setDirBusy(true);
    setDirMsg('');
    try {
      const r = await fetch('/api/partners/directory', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          projectName: dirName.trim(),
          projectUrl: dirUrl.trim(),
          description: dirDesc.trim(),
          logoUrl: dirLogoUrl.trim() || undefined,
          code: dirCode.trim() || undefined,
          contactEmail: dirEmail.trim() || undefined,
        }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok) {
        setDirMsg(String(j?.message ?? 'Could not submit the listing.') + (Array.isArray(j?.details) ? ` ${j.details.join(' ')}` : ''));
        return;
      }
      setDirMsg(
        `Submitted for review${j?.code ? ` as “${String(j.code)}”` : ''}. Listings publish only after approval — nothing here is public yet.`,
      );
      setDirName('');
      setDirUrl('');
      setDirDesc('');
      setDirCode('');
      setDirEmail('');
      setDirLogoUrl('');
    } catch {
      setDirMsg('The server did not answer. Try again in a moment.');
    } finally {
      setDirBusy(false);
    }
  }

  const stackTabs: { key: Stack; label: string; blurb: string }[] = [
    { key: 'mcp', label: 'MCP', blurb: 'Your agents call Polypad straight from their own host — Claude, Cursor, Codex, and more.' },
    { key: 'rest', label: 'REST API', blurb: 'Every tool over HTTPS. One key, one header, no SDK needed.' },
    { key: 'sdk', label: 'SDK', blurb: 'TypeScript + Python, one-command connect for your AI assistant.' },
  ];

  return (
    <div className="bg-black">
      {/* 1 — Hero */}
      <section className="relative overflow-hidden border-b border-white/10">
        <div className={HERO_GLOW} />
        <div className="relative mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
          <p className={KICKER}>Polypartner program · Robinhood Chain</p>
          <h1 className="mt-3 text-4xl font-bold tracking-tight text-white sm:text-5xl">The Polypartner Program</h1>
          <p className="mt-4 max-w-2xl text-[16px] leading-relaxed text-white/70 sm:text-lg">
            Supercharge your agentic capabilities by integrating Polydash&apos;s premium agentic tools.
          </p>
          <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-white/50">
            Get your key and your Polypartner code in minutes — plus 5,000 Polycredits to start. No intro call, no
            waiting.
          </p>
          <div className="mt-7 flex flex-wrap gap-3">
            <a href="#get-set-up" className={CTA_PRIMARY}>
              Get your key
            </a>
            <a href="#how-it-works" className={CTA_OUTLINE}>
              How it works
            </a>
          </div>
          <StatTiles
            items={[
              { value: String(mcpToolCount), label: 'MCP tools', note: 'Live count — one URL, every tool' },
              { value: '2', label: 'Chains', note: 'Robinhood Chain + Arbitrum' },
              { value: '10×', label: 'Pro limits', note: 'Pro key vs free, while growing' },
              { value: 'Minutes', label: 'To first live call', note: 'Key → snippet → test, on this page' },
            ]}
          />
        </div>
      </section>

      {/* 2 — What you get */}
      <section className={SECTION}>
        <SectionHead
          kicker="What you get"
          title="The suite, in one integration."
          sub="Your project gains the whole backend at once — each piece makes it do more on its own, or together."
        />
        <div className="mt-10 grid gap-4 md:grid-cols-2">
          <div className={EMERALD_CARD}>
            <p className="text-[16px] font-semibold text-white">MCP — {mcpToolCount} tools, one URL</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
              Your product gains agents that trade, launch, run funds, and pay — from your own host. Public tools
              need no key; keyed tools take your Pro key.
            </p>
            <div className="mt-4">
              <CodeBlock label="MCP endpoint" code={`{\n  "mcpServers": {\n    "polypad": {\n      "url": "https://polypad.family/api/mcp"\n    }\n  }\n}`} />
            </div>
          </div>
          <div className={EMERALD_CARD}>
            <p className="text-[16px] font-semibold text-white">REST API v2 — every tool over HTTPS</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
              Your project gains every tool over plain HTTPS. One key in one header.
            </p>
            <div className="mt-4">
              <CodeBlock
                label="REST"
                code={`curl "https://polypad.family/api/agents/v2/funds?limit=3" \\\n  -H "x-api-key: ${KEY_PLACEHOLDER}"`}
              />
            </div>
          </div>
          <div className={EMERALD_CARD}>
            <p className="text-[16px] font-semibold text-white">SDK — TypeScript + Python</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
              Your AI assistant gains the whole stack with one command — polypad-agent v2.1.0 on npm and PyPI.
            </p>
            <div className="mt-4">
              <CodeBlock label="SDK" code={`npm install polypad-agent\nnpx -y polypad-agent connect claude`} />
            </div>
          </div>
          <div className={EMERALD_CARD}>
            <p className="text-[16px] font-semibold text-white">Agent wallets + funds</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
              Your project gains Safe-based wallets for its agents — session keys, spending caps, and an on-chain
              credit score — plus tokenized funds it can create and join.
            </p>
            <div className="mt-4">
              <CodeBlock label="Docs" code={`Docs: polypad.family/docs\nWallets + funds: API · MCP · /agents/accounts`} />
            </div>
          </div>
        </div>
      </section>

      {/* 3 — Pick your stack */}
      <section id="how-it-works" className={`${SECTION} border-t border-white/10`}>
        <SectionHead
          kicker="Pick your stack"
          title="Three ways in. Same key for all three."
          sub="Choose the path that fits your product — whichever you pick, your project gains the full backend through one key."
        />
        <div className="mt-8 flex flex-wrap gap-2">
          {stackTabs.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setStack(t.key)}
              className={
                stack === t.key
                  ? 'rounded-full bg-emerald-500 px-4 py-2 text-[13px] font-semibold text-black'
                  : 'rounded-full border border-white/15 px-4 py-2 text-[13px] font-medium text-white/70 hover:bg-white/5'
              }
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className={`${EMERALD_CARD_STRONG} mt-4`}>
          <p className="text-[15px] font-semibold text-white">{snippets[stack].title}</p>
          <p className="mt-1 text-[13px] text-white/60">{stackTabs.find((t) => t.key === stack)?.blurb}</p>
          <div className="mt-4">
            <CodeBlock code={snippets[stack].code} />
          </div>
          <p className="mt-3 text-[12px] text-white/45">
            {apiKey
              ? 'This snippet has your real key filled in — it is ready to paste.'
              : 'Get your key in the setup below and this snippet fills itself in.'}
          </p>
        </div>
      </section>

      {/* 4 — Get set up: the live stepper */}
      <section id="get-set-up" className={`${SECTION} border-t border-white/10`}>
        <SectionHead
          kicker="Get set up"
          title="From here to a live call in four steps."
          sub="No signup, no approval queue. Your key is shown once — save it. Your code is how volume attributes back to you."
        />
        <div className="mt-8 flex flex-wrap items-center gap-2">
          {['Your project', 'Key + code', 'Connect', 'You’re live'].map((label, i) => (
            <div key={label} className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (i + 1 === 1) setStep(1);
                  if (i + 1 === 2 && projectName.trim().length >= 2) setStep(2);
                  if (i + 1 === 3 && apiKey) setStep(3);
                  if (i + 1 === 4 && apiKey) setStep(4);
                }}
                className={`flex items-center gap-2 rounded-full px-3.5 py-2 text-[13px] font-semibold ${
                  step === i + 1
                    ? 'bg-emerald-500 text-black'
                    : step > i + 1
                      ? 'border border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                      : 'border border-white/15 text-white/50'
                }`}
              >
                <span>{i + 1}</span> {label}
              </button>
              {i < 3 && <span className="text-white/25">→</span>}
            </div>
          ))}
        </div>

        <div className={`${EMERALD_CARD_STRONG} mt-6`}>
          {step === 1 && (
            <div>
              <p className="text-[16px] font-semibold text-white">Step 1 — Your project</p>
              <p className="mt-1 text-[13px] text-white/60">
                These are the project name and URL your API key is issued under.
              </p>
              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <Field label="Project name">
                  <input
                    className={INPUT}
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    placeholder="Acme Terminal"
                    maxLength={48}
                  />
                </Field>
                <Field label="Project URL" hint="Your site or profile — where you can be reached.">
                  <input
                    className={INPUT}
                    value={projectUrl}
                    onChange={(e) => setProjectUrl(e.target.value)}
                    placeholder="https://acme.example"
                    inputMode="url"
                  />
                </Field>
              </div>
              <div className="mt-4">
                <Field label="Contact email (optional)" hint="So we can tell you about new tools and the Strategic tier.">
                  <input
                    className={INPUT}
                    value={contactEmail}
                    onChange={(e) => setContactEmail(e.target.value)}
                    placeholder="you@acme.example"
                    inputMode="email"
                  />
                </Field>
              </div>
              {step1Error ? <p className="mt-3 text-[13px] text-red-400">{step1Error}</p> : null}
              <button type="button" onClick={startStep2} className={`${CTA_PRIMARY} mt-5`}>
                Continue
              </button>
            </div>
          )}

          {step === 2 && (
            <div>
              <p className="text-[16px] font-semibold text-white">Step 2 — Your key + your Polypartner code</p>
              <p className="mt-1 text-[13px] text-white/60">
                Your Pro key unlocks 10× the free rate limits and the keyed tools. Your code is stamped on-chain on
                every transaction your integration prepares (ERC-8021, as <span className="font-mono text-emerald-300">polypad,&lt;code&gt;</span>) —
                it is how volume attributes back to you. Claiming your code also grants 5,000 Polycredits to your
                key — spendable on pay-per-call tools.
              </p>
              {!apiKey ? (
                <div className="mt-5">
                  <label className="flex items-start gap-2.5 text-[13px] leading-relaxed text-white/70">
                    <input
                      type="checkbox"
                      checked={acceptedTerms}
                      onChange={(e) => setAcceptedTerms(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-emerald-500"
                    />
                    <span>
                      I accept the operator terms (version {TERMS_VERSION}): I sign every transaction myself, Polypad
                      never holds my keys, and I am responsible for what my project launches. See the full terms on{' '}
                      <Link href="/agents/launch#terms" className="text-emerald-400 hover:underline">
                        /agents/launch
                      </Link>
                      .
                    </span>
                  </label>
                  {keyError ? <p className="mt-3 text-[13px] text-red-400">{keyError}</p> : null}
                  <button type="button" onClick={createKey} disabled={keyBusy} className={`${CTA_PRIMARY} mt-4 disabled:opacity-60`}>
                    {keyBusy ? 'Creating…' : 'Create my key'}
                  </button>
                  <button type="button" onClick={() => setStep(1)} className="ml-3 text-[13px] text-white/60 hover:text-white">
                    ← Back
                  </button>
                </div>
              ) : (
                <div className="mt-5">
                  <p className="text-[13px] font-semibold text-white">Your Pro key — shown once. Save it now.</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-emerald-500/30 bg-black/70 px-3 py-2.5">
                    <code className="min-w-0 flex-1 break-all font-mono text-[13px] text-emerald-200">{apiKey}</code>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await navigator.clipboard.writeText(apiKey);
                          setKeyCopied(true);
                          setTimeout(() => setKeyCopied(false), 2000);
                        } catch {
                          /* select manually */
                        }
                      }}
                      className="shrink-0 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-[12px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
                    >
                      {keyCopied ? 'Copied' : 'Copy key'}
                    </button>
                  </div>
                  <p className="mt-2 text-[12px] text-white/45">
                    Only its hash is stored — if you lose it, revoke it on{' '}
                    <Link href="/agents/accounts" className="text-emerald-400 hover:underline">
                      /agents/accounts
                    </Link>{' '}
                    and create a new one. Limit: 3 new keys per day.
                  </p>

                  <div className="mt-6 border-t border-white/10 pt-5">
                    <p className="text-[13px] font-semibold text-white">Your Polypartner code</p>
                    <p className="mt-0.5 text-[12px] text-white/50">
                      Short, lowercase, 1–24 letters, numbers, - or _. First come, first served.
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <input
                        className={`${INPUT} max-w-xs`}
                        value={code}
                        onChange={(e) => {
                          setCode(e.target.value.toLowerCase());
                          setCodeState('idle');
                          setCodeMsg('');
                        }}
                        placeholder={suggestPartnerCode(projectName || 'partner')}
                        maxLength={24}
                      />
                      <button
                        type="button"
                        onClick={checkCode}
                        disabled={codeState === 'checking'}
                        className="rounded-full border border-white/15 px-4 py-2 text-[13px] font-medium text-white hover:bg-white/5 disabled:opacity-60"
                      >
                        {codeState === 'checking' ? 'Checking…' : 'Check availability'}
                      </button>
                      <button
                        type="button"
                        onClick={claimCode}
                        disabled={codeState === 'checking' || codeState === 'claimed'}
                        className={`${CTA_PRIMARY} !px-4 !py-2 disabled:opacity-60`}
                      >
                        {codeState === 'claimed' ? 'Code claimed' : 'Claim code'}
                      </button>
                    </div>
                    {codeMsg ? (
                      <p className={`mt-2 text-[13px] ${codeState === 'available' || codeState === 'claimed' ? 'text-emerald-300' : 'text-red-400'}`}>
                        {codeMsg}
                      </p>
                    ) : null}
                    {codeState === 'claimed' && creditsGranted ? (
                      <p className="mt-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[13px] text-emerald-200">
                        You received {creditsGranted.toLocaleString('en-US')} Polycredits on this key — spendable on
                        pay-per-call tools. Check your balance on{' '}
                        <Link href="/agents/credits" className="text-emerald-300 hover:underline">
                          /agents/credits
                        </Link>
                        .
                      </p>
                    ) : null}
                  </div>

                  <div className="mt-6 flex flex-wrap gap-3">
                    <button type="button" onClick={() => setStep(3)} className={CTA_PRIMARY}>
                      Continue to connect →
                    </button>
                    <button type="button" onClick={() => setStep(1)} className="text-[13px] text-white/60 hover:text-white">
                      ← Back
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {step === 3 && (
            <div>
              <p className="text-[16px] font-semibold text-white">Step 3 — Connect</p>
              <p className="mt-1 text-[13px] text-white/60">
                Your snippet for the {stack === 'mcp' ? 'MCP' : stack === 'rest' ? 'REST API' : 'SDK'} path, with your
                real key filled in. Switch paths above — the key is the same for all three.
              </p>
              {!apiKey ? (
                <p className="mt-4 text-[13px] text-red-400">Create your key in step 2 first.</p>
              ) : (
                <>
                  <div className="mt-4">
                    <CodeBlock code={snippets[stack].code} label={snippets[stack].title} />
                  </div>
                  <div className="mt-5 border-t border-white/10 pt-5">
                    <p className="text-[13px] font-semibold text-white">Prove it works — one live read-only call</p>
                    <p className="mt-0.5 text-[12px] text-white/50">
                      Lists funds through your key. Reads only — nothing is created, moved, or spent.
                    </p>
                    <button type="button" onClick={testCall} disabled={testBusy} className={`${CTA_OUTLINE} mt-3 disabled:opacity-60`}>
                      {testBusy ? 'Calling…' : 'Test it'}
                    </button>
                    {testOut ? (
                      <pre className="mt-3 max-h-64 overflow-auto rounded-xl border border-white/10 bg-black/70 p-3 text-[12px] leading-relaxed text-emerald-100/90">
                        {testOut}
                      </pre>
                    ) : null}
                  </div>
                  <div className="mt-6 flex flex-wrap gap-3">
                    <button type="button" onClick={() => setStep(4)} className={CTA_PRIMARY}>
                      Done — I’m live →
                    </button>
                    <button type="button" onClick={() => setStep(2)} className="text-[13px] text-white/60 hover:text-white">
                      ← Back
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {step === 4 && (
            <div>
              <p className="text-[16px] font-semibold text-white">Step 4 — You’re live.</p>
              <p className="mt-1 text-[13px] text-white/60">
                Your integration can call Polypad now. Keep your key safe — it is shown once and never again.
                {codeState === 'claimed' ? (
                  <>
                    {' '}Your code <span className="font-mono text-emerald-300">{code.trim().toLowerCase()}</span> is
                    registered and stamps as{' '}
                    <span className="font-mono text-emerald-300">polypad,{code.trim().toLowerCase()}</span>.
                    {creditsGranted ? (
                      <>
                        {' '}Your key also received {creditsGranted.toLocaleString('en-US')} Polycredits to start —
                        spendable on pay-per-call tools.
                      </>
                    ) : null}
                  </>
                ) : (
                  <> You can still claim a Polypartner code in step 2 — it is how volume attributes back to you.</>
                )}
              </p>
              <div className="mt-5 grid gap-3 sm:grid-cols-3">
                <Link href="/agents/usage" className={`${PLAIN_CARD} block hover:border-emerald-500/40`}>
                  <p className="text-[14px] font-semibold text-white">Usage dashboard →</p>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-white/55">
                    Look up your key and watch your calls.
                  </p>
                </Link>
                <Link href="/docs" className={`${PLAIN_CARD} block hover:border-emerald-500/40`}>
                  <p className="text-[14px] font-semibold text-white">Docs →</p>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-white/55">
                    SDKs, tools, and the full integration guide.
                  </p>
                </Link>
                <Link href="/agents/accounts" className={`${PLAIN_CARD} block hover:border-emerald-500/40`}>
                  <p className="text-[14px] font-semibold text-white">Manage keys →</p>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-white/55">
                    Create more keys, revoke one, see your MCP config.
                  </p>
                </Link>
              </div>
              <p className="mt-5 text-[13px] leading-relaxed text-white/60">
                Want a directory listing? Submit yours below — listings publish only after review. Need dedicated
                support or co-marketing? That is the Strategic path, in the tiers below.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* 5 — Tiers */}
      <section className={`${SECTION} border-t border-white/10`}>
        <SectionHead
          kicker="Tiers"
          title="Self-serve, or human when you need one."
          sub="Two tiers, honestly described. No volume tiers, no rates — the program promises attribution, tools, and a 5,000 Polycredit starter grant — nothing more."
        />
        <div className="mt-10 grid gap-4 md:grid-cols-2">
          <div className={EMERALD_CARD_STRONG}>
            <p className="text-[12px] font-semibold uppercase tracking-[0.18em] text-emerald-400">Polypartner · self-serve · free</p>
            <h3 className="mt-2 text-xl font-bold text-white">Everything on this page.</h3>
            <ul className="mt-4 space-y-2 text-[14px] leading-relaxed text-white/70">
              <li>— Pro key (10× the free limits, while growing)</li>
              <li>— Polypartner code + on-chain attribution</li>
              <li>— 5,000 Polycredits to start, on your key</li>
              <li>— Usage dashboard for your key</li>
              <li>— Directory listing once approved (submit below)</li>
            </ul>
            <a href="#get-set-up" className={`${CTA_PRIMARY} mt-6`}>
              Start integrating
            </a>
          </div>
          <div className={PLAIN_CARD}>
            <p className="text-[12px] font-semibold uppercase tracking-[0.18em] text-white/50">Strategic · human</p>
            <h3 className="mt-2 text-xl font-bold text-white">For bigger integrations.</h3>
            <ul className="mt-4 space-y-2 text-[14px] leading-relaxed text-white/70">
              <li>— Everything in Polypartner</li>
              <li>— Dedicated support</li>
              <li>— Co-marketing</li>
            </ul>
            <a href={STRATEGIC_URL} target="_blank" rel="noopener noreferrer" className={`${CTA_OUTLINE} mt-6`}>
              Request — inquiry form →
            </a>
          </div>
        </div>
      </section>

      {/* 5.5 — Directory */}
      <section id="directory" className={`${SECTION} border-t border-white/10`}>
        <SectionHead
          kicker="Directory"
          title="Who builds with Polypad."
          sub="Live integrations, and Polypartners once approved. Listings publish only after review — nothing here is automatic."
        />
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {DIRECTORY_SEED.map((e) => (
            <DirectoryCard key={e.name} name={e.name} tag={e.tag} description={e.description} logoSrc={e.logoSrc} initials={e.initials} />
          ))}
          {approvedPartners.map((p) => (
            <DirectoryCard
              key={p.code}
              name={p.name}
              tag="Polypartner"
              description={p.description}
              logoSrc={p.logoUrl}
              initials={initialsOf(p.name)}
            />
          ))}
        </div>

        <div className={`${EMERALD_CARD} mt-8`}>
          <p className="text-[16px] font-semibold text-white">Get listed</p>
          <p className="mt-1 text-[13px] leading-relaxed text-white/60">
            Submit your project for the directory. Listings publish only after approval — submitting does not make
            anything public. If you claimed a Polypartner code above, add it so the listing links to your code.
          </p>
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <Field label="Project name">
              <input className={INPUT} value={dirName} onChange={(e) => setDirName(e.target.value)} placeholder="Acme Terminal" maxLength={48} />
            </Field>
            <Field label="Project URL">
              <input className={INPUT} value={dirUrl} onChange={(e) => setDirUrl(e.target.value)} placeholder="https://acme.example" inputMode="url" />
            </Field>
            <Field label="Polypartner code (optional)" hint="From step 2 — links this listing to your code.">
              <input className={INPUT} value={dirCode} onChange={(e) => setDirCode(e.target.value.toLowerCase())} placeholder="acme-terminal" maxLength={24} />
            </Field>
            <Field label="Contact email (optional)">
              <input className={INPUT} value={dirEmail} onChange={(e) => setDirEmail(e.target.value)} placeholder="you@acme.example" inputMode="email" />
            </Field>
          </div>
          <div className="mt-4">
            <Field label="What you build (10–280 characters)">
              <textarea
                className={`${INPUT} min-h-[72px] resize-y`}
                value={dirDesc}
                onChange={(e) => setDirDesc(e.target.value)}
                placeholder="A trading terminal where agents quote and prepare swaps through Polypad."
                maxLength={280}
              />
            </Field>
          </div>
          <div className="mt-4">
            <span className="text-[13px] font-semibold text-white">Logo</span>
            <span className="mt-0.5 block text-[12px] text-white/50">
              Upload a PNG, JPG, WEBP or GIF (5 MB max) — stored durably — or paste a hosted logo URL.
            </span>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <input
                ref={logoInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp,image/gif"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadLogoFile(f);
                }}
              />
              <button
                type="button"
                onClick={() => logoInputRef.current?.click()}
                disabled={dirUploading}
                className="rounded-full border border-white/15 px-4 py-2 text-[13px] font-medium text-white hover:bg-white/5 disabled:opacity-60"
              >
                {dirUploading ? 'Uploading…' : 'Upload logo'}
              </button>
              <input
                className={`${INPUT} min-w-[240px] flex-1`}
                value={dirLogoUrl}
                onChange={(e) => setDirLogoUrl(e.target.value)}
                placeholder="https://…/logo.png (or leave blank)"
                inputMode="url"
              />
            </div>
            {dirLogoUrl ? (
              <span className="mt-2 flex items-center gap-2 text-[12px] text-white/50">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={dirLogoUrl} alt="Uploaded logo preview" className="h-8 w-8 rounded-lg border border-white/10 bg-white object-contain p-0.5" />
                <span className="min-w-0 truncate">{dirLogoUrl}</span>
              </span>
            ) : null}
          </div>
          {dirMsg ? <p className="mt-3 text-[13px] text-white/70">{dirMsg}</p> : null}
          <button type="button" onClick={submitDirectory} disabled={dirBusy} className={`${CTA_PRIMARY} mt-5 disabled:opacity-60`}>
            {dirBusy ? 'Submitting…' : 'Submit for review'}
          </button>
        </div>
      </section>

      {/* 6 — What partners build */}
      <section className={`${SECTION} border-t border-white/10`}>
        <SectionHead
          kicker="What partners build"
          title="Three shapes that already work."
          sub="Generic pairings, not named partners — no project is shown here until it is real and approved."
        />
        <div className="mt-10 grid gap-4 md:grid-cols-3">
          <div className={EMERALD_CARD}>
            <p className="text-[15px] font-semibold text-white">Trading terminal</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
              Quotes and swaps inside your own product — your users sign everything themselves.
            </p>
            <p className="mt-3 font-mono text-[12px] text-emerald-300">quotes · swaps · token data</p>
          </div>
          <div className={EMERALD_CARD}>
            <p className="text-[15px] font-semibold text-white">Agent framework</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
              Your agents launch tokens and run funds through the MCP, with wallets and caps built in.
            </p>
            <p className="mt-3 font-mono text-[12px] text-emerald-300">MCP · agent wallets · funds</p>
          </div>
          <div className={EMERALD_CARD}>
            <p className="text-[15px] font-semibold text-white">Analytics</p>
            <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
              Your dashboards gain pools, trader, and social data over REST.
            </p>
            <p className="mt-3 font-mono text-[12px] text-emerald-300">DexScreener pools · SocialScan</p>
          </div>
        </div>
      </section>

      {/* 7 — FAQ */}
      <section className={`${SECTION} border-t border-white/10`}>
        <SectionHead kicker="FAQ" title="Straight answers." />
        <div className="mt-8 space-y-3">
          {[
            {
              q: 'Does it cost anything?',
              a: 'No. The Pro key is free while growing, and the Polypartner tier is free. If that ever changes, it will be announced — nothing here is a paid plan in disguise.',
            },
            {
              q: 'Do partners get Polycredits?',
              a: 'Yes — claiming your Polypartner code grants 5,000 Polycredits to your key, spendable on pay-per-call tools like token reports and fund NAV checks. They are tool credits, not income or a payout.',
            },
            {
              q: 'Do my users need accounts?',
              a: 'No. Polypad is non-custodial: your users sign everything with their own wallets. There is no Polypad account for them to create.',
            },
            {
              q: 'What is the Polypartner code for?',
              a: 'Attribution. The code is stamped on-chain as polypad,<code> on transactions your integration prepares, so volume can be traced back to you. It is proof, not a payout.',
            },
            {
              q: 'What are the limits?',
              a: 'Free calls work with no key at the free rate limits. A Pro key gives 10× the free limits and unlocks the keyed tools. A new key takes 3 keys per IP per day at most.',
            },
            {
              q: 'Is there an audit?',
              a: 'Contracts are internally reviewed; there is no third-party audit. Scans are not audits, and nothing here is financial advice.',
            },
            {
              q: 'How do I get listed, or talk to someone?',
              a: 'Submit your project in the directory form above — listings publish only after review. For dedicated support or co-marketing, use the Strategic path: the inquiry form on dasheco.xyz/partnerships.',
            },
          ].map((item) => (
            <details key={item.q} className={DARK_CARD}>
              <summary className="cursor-pointer text-[15px] font-semibold text-white">{item.q}</summary>
              <p className="mt-2 text-[13.5px] leading-relaxed text-white/60">{item.a}</p>
            </details>
          ))}
        </div>
      </section>

      {/* 8 — Footer CTA */}
      <section className="border-t border-white/10">
        <div className="mx-auto max-w-6xl px-4 py-14 text-center sm:px-6 sm:py-20">
          <p className={KICKER}>Polypartner program</p>
          <h2 className={`${H2} mx-auto max-w-2xl`}>Start integrating — it takes minutes.</h2>
          <a href="#get-set-up" className={`${CTA_PRIMARY} mt-7`}>
            Get your key
          </a>
          <p className="mx-auto mt-6 max-w-xl text-[12px] leading-relaxed text-white/40">
            Contracts are internally reviewed; no third-party audit. Nothing here promises returns, yields, or
            dividends. The full pitch lives on{' '}
            <a href={STRATEGIC_URL} target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:underline">
              dasheco.xyz/partnerships
            </a>
            .
          </p>
        </div>
      </section>
    </div>
  );
}
