'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  KEEPER_ADDRESS,
  evaluateBlock,
  evaluateCatalog,
  evaluateHealth,
  evaluateKeeperBalance,
  evaluateModels,
  evaluateToolsList,
  type ProbeResult,
} from '@/lib/status/probes';

type CheckState = 'checking' | 'ok' | 'slow' | 'unknown' | 'down';

type Check = {
  id: string;
  name: string;
  what: string;
  state: CheckState;
  detail: string;
};

const POLYAGENT_MODELS_URL = 'https://polyagent.cloud/api/credits/models';
const RPC_URL = 'https://rpc.mainnet.chain.robinhood.com';
const TIMEOUT_MS = 8000;

const INITIAL: Check[] = [
  { id: 'site', name: 'Polypad website', what: 'This site’s health endpoint answers.', state: 'checking', detail: '' },
  { id: 'mcp', name: 'Agent API (MCP)', what: 'The MCP endpoint lists its public tools.', state: 'checking', detail: '' },
  { id: 'x402', name: 'Pay-per-call reports (x402)', what: 'The paid-report catalog answers.', state: 'checking', detail: '' },
  { id: 'polyagent', name: 'Polyagent', what: 'Polyagent lists the chat models it can run.', state: 'checking', detail: '' },
  { id: 'rpc', name: 'Robinhood Chain', what: 'The chain answers for the latest block number.', state: 'checking', detail: '' },
  { id: 'keeper', name: 'Automation keeper', what: 'The wallet that pays gas for price-feed updates and automated fund buys still has gas.', state: 'checking', detail: '' },
];

function Dot({ state }: { state: CheckState }) {
  const color =
    state === 'ok' ? 'bg-[#00E676]' : state === 'slow' || state === 'unknown' ? 'bg-amber-400' : state === 'down' ? 'bg-red-500' : 'bg-white/40 animate-pulse';
  return <span className={`inline-block h-2.5 w-2.5 rounded-full ${color}`} aria-hidden="true" />;
}

function stateLabel(state: CheckState): string {
  switch (state) {
    case 'checking': return 'Checking…';
    case 'ok': return 'Up';
    case 'slow': return 'Up, but degraded';
    case 'unknown': return 'Could not check';
    case 'down': return 'Down';
  }
}

async function probe(
  url: string,
  init: RequestInit,
  evaluate: (json: unknown, ms: number) => ProbeResult,
  failDetail: string,
): Promise<ProbeResult> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const start = performance.now();
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const ms = Math.round(performance.now() - start);
    const json = await res.json().catch(() => null);
    if (!res.ok && json === null) return { state: 'down', detail: `HTTP ${res.status} — no usable reply.` };
    return evaluate(json, ms);
  } catch {
    return { state: 'down', detail: failDetail };
  } finally {
    clearTimeout(timer);
  }
}

const jsonPost = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export function StatusContent() {
  const [checks, setChecks] = useState<Check[]>(INITIAL);
  const [lastChecked, setLastChecked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const runId = useRef(0);

  const runChecks = useCallback(async () => {
    const id = ++runId.current;
    setBusy(true);
    setChecks(INITIAL.map((c) => ({ ...c })));

    const setCheck = (checkId: string, result: ProbeResult) => {
      if (runId.current !== id) return;
      setChecks((prev) => prev.map((c) => (c.id === checkId ? { ...c, state: result.state, detail: result.detail } : c)));
    };

    const noAnswer = 'No answer within 8 seconds. The service may be down, or your connection is.';
    await Promise.all([
      probe('/api/health', { method: 'GET' }, evaluateHealth, noAnswer).then((r) => setCheck('site', r)),
      probe('/api/mcp', jsonPost({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }), evaluateToolsList, noAnswer).then((r) => setCheck('mcp', r)),
      probe('/api/x402/catalog', { method: 'GET' }, evaluateCatalog, noAnswer).then((r) => setCheck('x402', r)),
      probe(POLYAGENT_MODELS_URL, { method: 'GET' }, evaluateModels, noAnswer).then((r) => setCheck('polyagent', r)),
      probe(RPC_URL, jsonPost({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }), evaluateBlock,
        'This check runs in your browser and the chain RPC did not answer it — it may block browser requests. It does not mean the chain is down; check the explorer if you need certainty.')
        .then((r) => setCheck('rpc', r.state === 'down' && r.detail.startsWith('This check') ? { ...r, state: 'unknown' } : r)),
      probe(RPC_URL, jsonPost({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [KEEPER_ADDRESS, 'latest'] }),
        (json) => evaluateKeeperBalance(json),
        'Could not read the keeper wallet balance from your browser.')
        .then((r) => setCheck('keeper', r.state === 'down' && r.detail.startsWith('Could not') ? { ...r, state: 'unknown' } : r)),
    ]);

    if (runId.current === id) {
      setLastChecked(new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' }));
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    runChecks();
  }, [runChecks]);

  const anyDown = checks.some((c) => c.state === 'down');
  const anySlow = checks.some((c) => c.state === 'slow' || c.state === 'unknown');
  const anyChecking = checks.some((c) => c.state === 'checking');
  const overall = anyDown ? 'Something is down' : anyChecking ? 'Checking…' : anySlow ? 'Up, with a caveat' : 'All systems normal';

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <Dot state={anyDown ? 'down' : anySlow ? 'slow' : anyChecking ? 'checking' : 'ok'} />
        <p className="text-[15px] font-medium text-white">{overall}</p>
        <Button variant="outline" size="sm" onClick={runChecks} disabled={busy}>
          {busy ? 'Checking…' : 'Check again'}
        </Button>
      </div>
      {lastChecked && <p className="mt-2 text-[13px] text-white/50">Last checked {lastChecked} · these checks run live in your browser against the public endpoints. Nothing here is cached or pre-filled green.</p>}

      <div className="mt-6 space-y-4">
        {checks.map((c) => (
          <div key={c.id} className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 sm:p-5">
            <div className="flex items-center gap-2">
              <Dot state={c.state} />
              <p className="text-[14px] font-medium text-white">{c.name}</p>
              <span className="text-[13px] text-white/50">— {stateLabel(c.state)}</span>
            </div>
            <p className="mt-1 text-[13px] leading-relaxed text-white/60">{c.what}</p>
            {c.detail && <p className="mt-1 text-[13px] leading-relaxed text-white/70">{c.detail}</p>}
          </div>
        ))}
      </div>

      <p className="mt-6 text-[13px] leading-relaxed text-white/50">
        Best effort — no SLA yet. These are live checks, not a promise: uptime is measured from the day this page
        went live, and no availability guarantee is offered until there are 30 days of data behind it. If something
        is down, the fastest place to say so is the <a href="/security" className="text-[#00E676] hover:underline">security page</a> contact.
        Contracts are unaudited.
      </p>
    </div>
  );
}
