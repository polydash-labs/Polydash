// Discovery documents (/.well-known/mcp.json, /openapi.json, /llms.txt) and the four new routes — unit tests.
// Run:  npx tsx --test lib/agents-api/v2/discovery.test.ts
// No network, no DB: the launch-terms routes get a mock chain client through the shared default ctx.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PublicClient } from 'viem';
import { defaultCtx } from './core';
import { BANNED_WORDS, buildLlmsTxt, buildMcpCard, buildOpenApi, MCP_ENDPOINT, neutralWording } from './discovery';
import { SERVER_INFO } from './mcp';
import { TOOLS, visibleToolCount, publicTools } from './tools';
import { isOwnerOnlyTool } from './owner-key';
import type { LaunchTerms } from './launch-terms';
import { GET as launchTermsGET } from '../../../app/launch-terms.json/route';
import { GET as llmsGET } from '../../../app/llms.txt/route';
import { GET as openapiGET } from '../../../app/openapi.json/route';
import { GET as mcpCardGET } from '../../../app/.well-known/mcp.json/route';

const APP = join(dirname(fileURLToPath(import.meta.url)), '../../../app');
const BANNED = ['first', 'best', 'top', 'leading', 'premier', 'safe', 'guaranteed', 'audited'];
const hasBanned = (s: string) => BANNED.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(s));

const FAKE_TERMS = {
  schema: 'polypad.launch-terms/1', chainId: 4663, chain: 'Robinhood Chain', blockNumber: '129957276', generatedAt: '2026-12-04T16:30:00.000Z', partial: false,
  fields: {
    creationFee: { value: '0', unit: 'wei', display: '0 ETH', source: { type: 'not-on-chain', reason: 'x', codePath: 'src/PolydashFactory.sol createLaunch()' } },
    platformFeeBps: { value: 20, unit: 'bps', display: '0.2%', source: { type: 'onchain' } },
    maxCreatorFeeBps: { value: 500, unit: 'bps', display: '5%', source: { type: 'onchain' } },
    defaultCreatorFeeBps: { value: 100, unit: 'bps', display: '1%', source: { type: 'onchain' } },
    graduationThresholdDefaultLaunch: { value: '15000000000000000000', unit: 'wei', display: '15 ETH', source: { type: 'onchain' } },
    antiSniperFeeBps: { value: 1000, unit: 'bps', display: '10%', source: { type: 'onchain' } },
    antiSniperFeeDuration: { value: 300, unit: 'seconds', display: '5 minutes', source: { type: 'onchain' } },
    antiSniperCapBps: { value: 100, unit: 'bps', display: '1%', source: { type: 'onchain' } },
    antiSniperCapBlocks: { value: 5, unit: 'blocks', source: { type: 'onchain' } },
  },
} as unknown as LaunchTerms;

test('mcp.json: name, live server version, endpoint, transport, auth notes, and tool count from the registry', () => {
  const c = buildMcpCard() as Record<string, any>;
  assert.equal(c.name, 'family.polypad/polypad');
  assert.equal(c.version, SERVER_INFO.version);
  assert.ok(c.description.length <= 100);
  assert.equal(c.remotes[0].type, 'streamable-http');
  assert.equal(c.remotes[0].url, 'https://polypad.family/api/mcp');
  assert.equal(c.remotes[0].headers.find((h: any) => h.name === 'x-api-key').isRequired, false);
  const meta = c._meta['io.modelcontextprotocol.registry/publisher-provided'];
  assert.equal(meta.tools.count, visibleToolCount());
  assert.equal(meta.transport.endpoint, MCP_ENDPOINT);
  assert.equal(meta.authentication.required, false);
  assert.deepEqual(meta.authentication.apiKey.requiredFor, publicTools().filter((t) => t.requiresApiKey || t.requiresAllowlistedKey).map((t) => t.name));
  assert.equal(meta.serverInfo.version, SERVER_INFO.version);
});

test('openapi.json: 3.1, one operation per visible tool, nothing for hidden tools', () => {
  const o = buildOpenApi() as Record<string, any>;
  assert.equal(o.openapi, '3.1.0');
  const ops = new Set<string>();
  for (const [p, item] of Object.entries(o.paths as Record<string, Record<string, any>>)) {
    for (const [m, op] of Object.entries(item)) ops.add(`${m.toUpperCase()} ${p} ${op.operationId}`);
  }
  for (const t of publicTools()) {
    assert.ok(o.paths[`/api/agents/v2/${t.path}`]?.[t.method.toLowerCase()], `missing ${t.method} ${t.path}`);
  }
  const hidden = TOOLS.filter((t) => !publicTools().includes(t));
  for (const t of hidden) {
    const item = o.paths[`/api/agents/v2/${t.path}`];
    assert.ok(!item || !item[t.method.toLowerCase()] || item[t.method.toLowerCase()].operationId !== t.name, `hidden tool documented: ${t.name}`);
  }
  assert.ok(o.paths['/api/agents/v2/launch-terms'].get);
  assert.equal(o.paths['/api/agents/v2/launch-terms'].get.operationId, 'polypad_get_launch_terms');
  // Keyed tools declare the apiKey security requirement.
  for (const t of publicTools().filter((x) => x.requiresApiKey)) {
    assert.deepEqual(o.paths[`/api/agents/v2/${t.path}`][t.method.toLowerCase()].security, [{ apiKey: [] }]);
  }
  // operationIds are unique.
  const ids = [...ops].map((s) => s.split(' ')[2]);
  assert.equal(new Set(ids).size, ids.length);
});

test('openapi.json documents only routes that exist in the app', () => {
  const o = buildOpenApi() as Record<string, any>;
  for (const p of Object.keys(o.paths)) {
    if (p.startsWith('/api/agents/v2')) {
      assert.ok(existsSync(join(APP, 'api/agents/v2/[[...slug]]/route.ts')));
      continue;
    }
    const dir = p.replace(/\{id\}/, '[id]');
    assert.ok(existsSync(join(APP, dir, 'route.ts')), `no route file for ${p}`);
  }
  for (const p of ['/api/pulse', '/api/mcp', '/.well-known/x402', '/api/x402/catalog', '/api/x402/products/{id}', '/api/x402/verify', '/api/x402/settle', '/launch-terms.json']) {
    assert.ok(o.paths[p], `expected ${p}`);
  }
});

test('llms.txt: links, live numbers only when the chain read succeeded, copy rules', () => {
  const withTerms = buildLlmsTxt(FAKE_TERMS);
  assert.match(withTerms, /^# Polypad\n/);
  for (const l of ['https://polypad.family/api/mcp', 'https://polypad.family/launch-terms.json', 'https://polypad.family/.well-known/mcp.json', 'https://polypad.family/openapi.json', 'https://www.npmjs.com/package/polypad-agent', 'https://pypi.org/project/polypad-agent/', 'https://polypad.family/api/pulse', 'https://polypad.family/docs']) {
    assert.ok(withTerms.includes(l), `missing ${l}`);
  }
  assert.ok(withTerms.includes('Platform fee per trade: 0.2%'));
  assert.ok(withTerms.includes('block 129957276'));
  assert.ok(withTerms.includes(`${visibleToolCount()} tools`));
  const without = buildLlmsTxt(null);
  assert.equal(without.includes('0.2%'), false);
  assert.equal(without.includes('15 ETH'), false);
  for (const s of [withTerms, without]) {
    assert.deepEqual(hasBanned(s), []);
    assert.equal(/Robinhood(?! Chain)/.test(s), false);
  }
});

test('mcp.json and llms.txt copy rules', () => {
  assert.deepEqual(hasBanned(JSON.stringify(buildMcpCard())), []);
});

// --- routes -------------------------------------------------------------------------------------

function primeDefaultCtx(client: unknown) {
  const ctx = defaultCtx();
  ctx.cache.clear();
  (ctx as { client: unknown }).client = client;
}

const LIVE_CLIENT = {
  getBlockNumber: async () => 129957276n,
  multicall: async ({ contracts }: { contracts: { functionName: string }[] }) =>
    contracts.map((c) => ({ status: 'success', result: c.functionName === 'graduationMode' ? 0 : ['hook', 'launchImplementation', 'owner', 'poolManager', 'factory', 'platformFeeWallet', 'buybackContract'].includes(c.functionName) ? '0x2e0026da8f2E151f63A4313aCD1a579172D9D2Ad' : c.functionName === 'buybackEnabled' ? true : 20n })),
} as unknown as PublicClient;
const DOWN_CLIENT = {
  getBlockNumber: async () => { throw new Error('rpc down'); },
  multicall: async () => { throw new Error('rpc down'); },
} as unknown as PublicClient;

test('route /launch-terms.json: 200 JSON with CORS and cache headers', async () => {
  primeDefaultCtx(LIVE_CLIENT);
  const r = await launchTermsGET();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /application\/json/);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.match(r.headers.get('cache-control') ?? '', /s-maxage=300/);
  const body = await r.json();
  assert.equal(body.chainId, 4663);
  assert.equal(body.blockNumber, '129957276');
  assert.equal(body.mcp.launchSupport, true);
});

test('route /launch-terms.json: 503 and no numbers when the chain is unreachable', async () => {
  primeDefaultCtx(DOWN_CLIENT);
  const r = await launchTermsGET();
  assert.equal(r.status, 503);
  const body = await r.json();
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'chain_unavailable');
  assert.equal(r.headers.get('cache-control'), 'no-store');
});

test('route /llms.txt: text/plain, still served (without numbers) when the chain is unreachable', async () => {
  primeDefaultCtx(DOWN_CLIENT);
  const r = await llmsGET();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') ?? '', /text\/plain/);
  const text = await r.text();
  assert.ok(text.startsWith('# Polypad'));
  assert.equal(text.includes('Platform fee per trade'), false);
  primeDefaultCtx(LIVE_CLIENT);
  const r2 = await llmsGET();
  assert.ok((await r2.text()).includes('Platform fee per trade: 0.2%'));
});

test('route /openapi.json and /.well-known/mcp.json: 200 JSON, no chain reads', async () => {
  primeDefaultCtx(DOWN_CLIENT);
  const o = await openapiGET();
  assert.equal(o.status, 200);
  assert.equal((await o.json()).openapi, '3.1.0');
  const c = await mcpCardGET();
  assert.equal(c.status, 200);
  assert.equal(c.headers.get('access-control-allow-origin'), '*');
  assert.equal((await c.json()).version, SERVER_INFO.version);
});

test('openapi.json wording: no banned word in any description, summary, or title', async () => {
  const doc = buildOpenApi();
  const prose: string[] = [];
  const idents: string[] = [];
  const walk = (n: unknown, key: string | null, parentKey: string | null) => {
    if (Array.isArray(n)) { n.forEach((x) => walk(x, null, key)); return; }
    if (n && typeof n === 'object') {
      for (const [k, v] of Object.entries(n as Record<string, unknown>)) {
        if (hasBanned(k).length) idents.push(`key:${k}`);
        walk(v, k, key);
      }
      return;
    }
    if (typeof n !== 'string') return;
    if (key && ['description', 'summary', 'title'].includes(key)) prose.push(n);
    else if (hasBanned(n).length) idents.push(`${parentKey ?? key}:${n}`);
  };
  walk(doc, null, null);
  const hits = prose.filter((p) => hasBanned(p).length);
  assert.deepEqual(hits, [], `banned wording in prose: ${hits.slice(0, 3).join(' | ')}`);
  // The only remaining occurrences are API identifiers (the "top" model tier and its query/property names),
  // which cannot be renamed in the docs without misdescribing the API.
  for (const i of idents) assert.match(i, /^(key:top|enum:top|name:top)$/, `unexpected identifier hit ${i}`);
  // The served route returns the same sanitized text.
  const r = await openapiGET();
  const served = await r.json();
  assert.deepEqual(served, JSON.parse(JSON.stringify(doc)));
});

test('neutralWording rewrites known phrases and keeps a leading capital', () => {
  assert.equal(neutralWording('Swap through the best route.'), 'Swap through the highest-output quoted route.');
  assert.equal(neutralWording('Top DEX pools for a token'), 'Largest DEX pools for a token');
  assert.equal(neutralWording('Resolves against the top 200 by market cap.'), 'Resolves against the 200 largest by market cap.');
  assert.equal(neutralWording('not promised and not guaranteed.'), 'not promised.');
  for (const w of BANNED_WORDS) assert.deepEqual(hasBanned(neutralWording(`a ${w} b`)), [], w);
});

test('discovery never advertises the 4 owner-only internal tools', () => {
  const owner = TOOLS.filter((t) => isOwnerOnlyTool(t.name)).map((t) => t.name);
  assert.equal(owner.length, 4);
  const card = JSON.stringify(buildMcpCard());
  const spec = JSON.stringify(buildOpenApi());
  for (const n of owner) {
    assert.equal(card.includes(n), false, `mcp.json lists ${n}`);
    assert.equal(spec.includes(n), false, `openapi.json lists ${n}`);
  }
});
