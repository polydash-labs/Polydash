/**
 * MCP lockdown (Nov 30, 2026):
 *  - Slack, Notion, Stripe and Meta Ads are owner-only: refused for anonymous and
 *    Pro callers, hidden from their tools/list, and refused BEFORE the handler, so
 *    no upstream request is made even when the service key is configured.
 *  - polypad_model_ask needs a Pro key (or owner key), honours MODEL_ASK_DISABLED,
 *    and enforces per-key and global daily caps before any upstream LLM call.
 *  - polypad_meta_ads is annotated readOnlyHint: false (it can create drafts).
 *
 * Run: node --import tsx --test lib/agents-api/v2/lockdown.test.ts
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { makeCtx } from './core';
import { handleRpc, listTools } from './mcp';
import { TOOLS, publicTools, runTool, visibleTools, visibleToolCount } from './tools';
import { resetModelAskLocal, setModelAskCounter } from './model-ask-caps';

const OWNER_TOOLS = ['polypad_slack_search', 'polypad_notion_search', 'polypad_stripe_reads', 'polypad_meta_ads'];
const FIVE = [
  { name: 'polypad_slack_search', args: { q: 'test' } },
  { name: 'polypad_notion_search', args: { q: 'test' } },
  { name: 'polypad_stripe_reads', args: { what: 'balance' } },
  { name: 'polypad_meta_ads', args: { adAccountId: '123', action: 'insights' } },
  { name: 'polypad_model_ask', args: { prompt: 'Hello' } },
];
const OWNER_KEY = 'test-owner-key-0123456789abcdef0123456789abcdef';
const origEnv = { ...process.env };
const origFetch = globalThis.fetch;
let fetchCalls = 0;
const GEMINI_OK = { candidates: [{ content: { parts: [{ text: 'Stubbed answer.' }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } };

test.beforeEach(() => {
  fetchCalls = 0;
  (globalThis as Record<string, unknown>).fetch = async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(GEMINI_OK), json: async () => GEMINI_OK };
  };
  // Every upstream service "configured", so a missing gate WOULD reach the network.
  process.env.STRIPE_AGENT_KEY = 'rk_test_agent';
  process.env.META_ADS_SYSTEM_USER_TOKEN = 'meta-test';
  process.env.GEMINI_API_KEY = 'gemini-test-key';
  process.env.SLACK_API_KEY = 'xoxb-test';
  process.env.NOTION_API_KEY = 'secret_test';
  process.env.POLYPAD_OWNER_KEY_HASHES = createHash('sha256').update(OWNER_KEY).digest('hex');
  delete process.env.MODEL_ASK_DISABLED;
  delete process.env.MODEL_ASK_PER_KEY_DAILY;
  delete process.env.MODEL_ASK_GLOBAL_DAILY;
  resetModelAskLocal();
  setModelAskCounter(async () => 0);
});

test.afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = origFetch;
  for (const k of Object.keys(process.env)) if (!(k in origEnv)) delete process.env[k];
  for (const [k, v] of Object.entries(origEnv)) process.env[k] = v;
  setModelAskCounter(null);
});

const ctx = () => makeCtx({} as never);
const req = (headers: Record<string, string> = {}) => new Request('https://polypad.family/api/mcp', { method: 'POST', headers });
const ANON = { tier: 'free', degraded: false } as never;
const PRO = (keyId = 'k1') => ({ tier: 'pro', keyId, prefix: 'pp_live_test' }) as never;
const call = (name: string, args: unknown, headers: Record<string, string> = {}, key: never = ANON) =>
  handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } as never, req(headers), ctx(), key);
const list = async (headers: Record<string, string> = {}, key: never = ANON) =>
  ((await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' } as never, req(headers), ctx(), key)) as { result: { tools: { name: string; annotations: Record<string, unknown> }[] } }).result.tools;

// --- Anonymous tools/call: all five refused, zero upstream calls ---------------

for (const t of FIVE) {
  test(`anonymous tools/call ${t.name} is refused (401/403-style) with zero upstream calls`, async () => {
    const reply = await call(t.name, t.args) as { error?: { code: number } };
    assert.ok(reply && reply.error, 'expected a JSON-RPC error');
    assert.equal(reply.error.code, OWNER_TOOLS.includes(t.name) ? -32003 : -32001);
    assert.equal(fetchCalls, 0, 'no upstream request');
  });
  test(`anonymous runTool ${t.name} (REST / nested intent path) is refused with zero upstream calls`, async () => {
    const tool = TOOLS.find((x) => x.name === t.name)!;
    await assert.rejects(runTool(ctx(), tool, t.args as never, { ip: 'x', client: null, ref: 'grok', tier: 'free', keyId: null }), (e: unknown) => {
      const status = (e as { status: number }).status;
      assert.ok(status === 401 || status === 403, `status ${status}`);
      return true;
    });
    assert.equal(fetchCalls, 0);
  });
}

test('a Pro key (no owner key) is refused for the 4 owner tools, zero upstream calls', async () => {
  for (const name of OWNER_TOOLS) {
    const t = FIVE.find((x) => x.name === name)!;
    const reply = await call(name, t.args, {}, PRO()) as { error?: { code: number } };
    assert.equal(reply.error?.code, -32003, name);
  }
  assert.equal(fetchCalls, 0);
});

test('a wrong owner key is refused; owner keys fail closed when POLYPAD_OWNER_KEY_HASHES is unset', async () => {
  let reply = await call('polypad_slack_search', { q: 'x' }, { 'x-polypad-owner-key': 'wrong-owner-key-0123456789abcdef0123456789' }) as { error?: { code: number } };
  assert.equal(reply.error?.code, -32003);
  delete process.env.POLYPAD_OWNER_KEY_HASHES;
  reply = await call('polypad_slack_search', { q: 'x' }, { 'x-polypad-owner-key': OWNER_KEY }) as { error?: { code: number } };
  assert.equal(reply.error?.code, -32003);
  assert.equal((await list({ 'x-polypad-owner-key': OWNER_KEY })).some((t) => OWNER_TOOLS.includes(t.name)), false);
  assert.equal(fetchCalls, 0);
});

test('an owner key reaches an owner tool handler (auth runs before *_not_configured)', async () => {
  delete process.env.SLACK_API_KEY;
  const reply = await call('polypad_slack_search', { q: 'x' }, { 'x-polypad-owner-key': OWNER_KEY }) as { result: { isError: boolean; structuredContent: { error: { code: string } } } };
  assert.equal(reply.result.structuredContent.error.code, 'slack_not_configured');
  assert.equal(fetchCalls, 0);
});

// --- tools/list -----------------------------------------------------------------

test('anonymous tools/list omits the 4 owner tools; an owner key sees them', async () => {
  const anon = await list();
  assert.equal(anon.some((t) => OWNER_TOOLS.includes(t.name)), false);
  assert.ok(anon.some((t) => t.name === 'polypad_model_ask'), 'model_ask stays listed (it needs a Pro key)');
  const pro = await list({}, PRO());
  assert.equal(pro.some((t) => OWNER_TOOLS.includes(t.name)), false);
  const own = await list({ 'x-polypad-owner-key': OWNER_KEY });
  for (const n of OWNER_TOOLS) assert.ok(own.some((t) => t.name === n), n);
  assert.equal(own.length - anon.length, 4, 'only the 4 owner tools differ');
  assert.equal(anon.length, visibleTools().length - 4);
  assert.equal(visibleToolCount(), publicTools().length);
});

test('the anonymous count drops by exactly 4 with all flags on', async () => {
  process.env.LONGBOW_PREPARE_ENABLED = 'true';
  process.env.WORMHOLE_VERIFY_ENABLED = 'true';
  process.env.PAY_AGENT_ENABLED = 'true';
  process.env.MORPHO_PREPARE_ENABLED = 'true';
  process.env.STOCK_TOKENS_ENABLED = 'true';
  const all = visibleTools().length;
  assert.equal(all, TOOLS.length, 'all flags on: every registered tool is visible');
  assert.equal((await list()).length, all - 4);
  console.log(`# flags on: full list ${all}, anonymous list ${all - 4}`);
});

test('readOnlyHint follows the tool kind: reads true, prepares (including meta_ads) false', () => {
  // Live annotates readOnlyHint from the tool kind (Dec 4, 2026 fix), so every prepare is false.
  for (const t of listTools(true)) assert.equal(t.annotations.readOnlyHint, TOOLS.find((x) => x.name === t.name)!.kind === 'read', t.name);
});

// --- model_ask: Pro key passes, caps enforced before upstream ----------------------

test('Pro key model_ask passes and makes one upstream call', async () => {
  const reply = await call('polypad_model_ask', { prompt: 'Hello' }, {}, PRO()) as { result: { isError: boolean } };
  assert.equal(reply.result.isError, false);
  assert.equal(fetchCalls, 1);
});

test('per-key daily cap: the call after the cap is refused (429) before upstream', async () => {
  process.env.MODEL_ASK_PER_KEY_DAILY = '2';
  for (let i = 0; i < 2; i++) assert.equal(((await call('polypad_model_ask', { prompt: 'Hi' }, {}, PRO('kA'))) as { result: { isError: boolean } }).result.isError, false);
  const r = await call('polypad_model_ask', { prompt: 'Hi' }, {}, PRO('kA')) as { result: { isError: boolean; structuredContent: { error: { code: string } } } };
  assert.equal(r.result.structuredContent.error.code, 'model_ask_key_cap');
  assert.equal(fetchCalls, 2);
  // Another key still has headroom.
  assert.equal(((await call('polypad_model_ask', { prompt: 'Hi' }, {}, PRO('kB'))) as { result: { isError: boolean } }).result.isError, false);
});

test('per-key cap also counts calls recorded in the usage table (other instances)', async () => {
  process.env.MODEL_ASK_PER_KEY_DAILY = '5';
  setModelAskCounter(async ({ keyId }) => (keyId ? 5 : 5));
  const r = await call('polypad_model_ask', { prompt: 'Hi' }, {}, PRO('kC')) as { result: { structuredContent: { error: { code: string } } } };
  assert.equal(r.result.structuredContent.error.code, 'model_ask_key_cap');
  assert.equal(fetchCalls, 0);
});

test('global daily cap refuses every key once reached', async () => {
  process.env.MODEL_ASK_GLOBAL_DAILY = '3';
  setModelAskCounter(async ({ keyId }) => (keyId ? 0 : 3));
  const r = await call('polypad_model_ask', { prompt: 'Hi' }, {}, PRO('kD')) as { result: { structuredContent: { error: { code: string } } } };
  assert.equal(r.result.structuredContent.error.code, 'model_ask_global_cap');
  assert.equal(fetchCalls, 0);
});

test('MODEL_ASK_DISABLED kill switch refuses Pro callers before upstream', async () => {
  process.env.MODEL_ASK_DISABLED = 'true';
  const r = await call('polypad_model_ask', { prompt: 'Hi' }, {}, PRO()) as { result: { structuredContent: { error: { code: string } } } };
  assert.equal(r.result.structuredContent.error.code, 'model_ask_disabled');
  assert.equal(fetchCalls, 0);
});

test('usage counter failure fails closed (503) before upstream', async () => {
  setModelAskCounter(async () => { throw new Error('db down'); });
  const r = await call('polypad_model_ask', { prompt: 'Hi' }, {}, PRO()) as { result: { structuredContent: { error: { code: string } } } };
  assert.equal(r.result.structuredContent.error.code, 'model_ask_unavailable');
  assert.equal(fetchCalls, 0);
});

test('public tools are unchanged for anonymous callers', async () => {
  const r = await call('polypad_what_can_i_do', {}) as { result: { isError: boolean } };
  assert.equal(r.result.isError, false);
});
