// Ops read tools (v2.6.0) — unit tests.
// Run from the repo root:  npx tsx lib/agents-api/v2/ops.test.ts
// No network, no DB: global fetch is stubbed in every test. The live
// vectors are in scripts/plus10-dry-run.ts (real data, $0).

import { setModelAskCounter } from './model-ask-caps';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError, makeCtx } from './core';
import { TOOLS, runTool, visibleTools, visibleToolCount } from './tools';
import { modelAsk, notionSearch, slackSearch } from './ops';

// --- fetch stub -------------------------------------------------------------

type FetchCall = { url: string; init: Record<string, unknown> };
let fetchCalls: FetchCall[] = [];
let fetchImpl: (call: FetchCall) => Promise<{ status: number; text: string }>;

function stubFetch() {
  fetchCalls = [];
  (globalThis as Record<string, unknown>).fetch = async (url: string, init: Record<string, unknown>) => {
    const call = { url, init };
    fetchCalls.push(call);
    const r = await fetchImpl(call);
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: { get: () => null },
      text: async () => r.text,
      json: async () => JSON.parse(r.text) as unknown,
    };
  };
}

const origFetch = globalThis.fetch;
const origEnv = { ...process.env };

function json(status: number, body: unknown) {
  return { status, text: JSON.stringify(body) };
}

test.beforeEach(() => {
  stubFetch();
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.SLACK_API_KEY;
  delete process.env.NOTION_API_KEY;
});

test.afterEach(() => {
  (globalThis as Record<string, unknown>).fetch = origFetch;
  for (const k of Object.keys(process.env)) {
    if (!(k in origEnv)) delete process.env[k];
  }
  for (const [k, v] of Object.entries(origEnv)) process.env[k] = v;
});

function ctx() {
  return makeCtx({} as never);
}

function meta(tier: 'free' | 'pro' = 'free') {
  return { client: 'test', tier, keyId: tier === 'pro' ? 'test-key' : null, ref: 'test' } as never;
}

// --- Model ask --------------------------------------------------------------

test('modelAsk env-gates with model_not_configured when no provider key is set', async () => {
  await assert.rejects(modelAsk(ctx(), { prompt: 'Hello' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'model_not_configured' && e.status === 503);
    return true;
  });
  assert.equal(fetchCalls.length, 0, 'no upstream call before any key exists');
});

test('modelAsk routes auto to Gemini first and reports usage', async () => {
  process.env.GEMINI_API_KEY = 'gemini-test-key';
  process.env.OPENAI_API_KEY = 'openai-test-key';
  fetchImpl = async (call) => {
    assert.match(call.url, /generativelanguage\.googleapis\.com/);
    assert.match(call.url, /gemini-3\.8-flash/);
    return json(200, {
      candidates: [{ content: { parts: [{ text: 'The Polyfund is a tokenized fund.' }] } }],
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 9, totalTokenCount: 21 },
    });
  };
  const out = await modelAsk(ctx(), { prompt: 'What is the Polyfund?' });
  assert.equal(out.ok, true);
  assert.equal(out.provider, 'gemini');
  assert.equal(out.model, 'gemini-3.8-flash');
  assert.equal(out.text, 'The Polyfund is a tokenized fund.');
  assert.equal(((out.usage as Record<string, unknown>) ?? {}).totalTokens, 21);
  assert.match(String(out.note), /free tier/);
});

test('modelAsk tries the next Gemini model when the first is unavailable', async () => {
  process.env.GEMINI_API_KEY = 'gemini-test-key';
  fetchImpl = async (call) => {
    if (call.url.includes('gemini-3.8-flash')) {
      return { status: 404, text: JSON.stringify({ error: { message: 'This model models/gemini-3.8-flash is not found for API version v1beta.' } }) };
    }
    assert.match(call.url, /gemini-3\.5-flash-lite/);
    return json(200, {
      candidates: [{ content: { parts: [{ text: 'Lite answer.' }] } }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 },
    });
  };
  const out = await modelAsk(ctx(), { prompt: 'Hello' });
  assert.equal(out.provider, 'gemini');
  assert.equal(out.model, 'gemini-3.5-flash-lite');
  assert.equal(out.text, 'Lite answer.');
});

test('modelAsk falls through to OpenAI when every Gemini model is unavailable', async () => {
  process.env.GEMINI_API_KEY = 'gemini-test-key';
  process.env.OPENAI_API_KEY = 'openai-test-key';
  fetchImpl = async (call) => {
    if (call.url.includes('generativelanguage.googleapis.com')) {
      return { status: 404, text: JSON.stringify({ error: { message: 'This model models/gemini-3.8-flash is no longer available.' } }) };
    }
    assert.match(call.url, /api\.openai\.com\/v1\/chat\/completions/);
    return json(200, {
      choices: [{ message: { role: 'assistant', content: 'OpenAI fallback answer.' } }],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    });
  };
  const out = await modelAsk(ctx(), { prompt: 'Hello' });
  assert.equal(out.provider, 'openai');
  assert.equal(out.text, 'OpenAI fallback answer.');
});

test('modelAsk skips an unconfigured provider and uses the next one', async () => {
  process.env.OPENAI_API_KEY = 'openai-test-key';
  fetchImpl = async (call) => {
    assert.match(call.url, /api\.openai\.com\/v1\/chat\/completions/);
    assert.equal((call.init.headers as Record<string, string>).authorization, 'Bearer openai-test-key');
    return json(200, {
      choices: [{ message: { role: 'assistant', content: 'OpenAI says hello.' } }],
      usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
    });
  };
  const out = await modelAsk(ctx(), { prompt: 'Hello' });
  assert.equal(out.provider, 'openai');
  assert.equal(out.text, 'OpenAI says hello.');
});

test('modelAsk names the missing provider when one is requested explicitly', async () => {
  await assert.rejects(modelAsk(ctx(), { prompt: 'Hello', provider: 'anthropic' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'anthropic_not_configured');
    return true;
  });
  process.env.ANTHROPIC_API_KEY = 'anthropic-test-key';
  fetchImpl = async (call) => {
    assert.match(call.url, /api\.anthropic\.com\/v1\/messages/);
    return json(200, {
      content: [{ type: 'text', text: 'Claude says hello.' }],
      usage: { input_tokens: 8, output_tokens: 4 },
    });
  };
  const out = await modelAsk(ctx(), { prompt: 'Hello', provider: 'anthropic', model: 'claude-haiku-4-5' });
  assert.equal(out.provider, 'anthropic');
  assert.equal(out.text, 'Claude says hello.');
});

test('modelAsk rejects an unknown model and an over-long prompt', async () => {
  process.env.OPENAI_API_KEY = 'openai-test-key';
  fetchImpl = async () => json(200, { choices: [] });
  await assert.rejects(modelAsk(ctx(), { prompt: 'Hi', provider: 'openai', model: 'gpt-5' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
  await assert.rejects(modelAsk(ctx(), { prompt: 'x'.repeat(4001) }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'invalid_params');
    return true;
  });
});

// --- Slack ------------------------------------------------------------------

test('slackSearch env-gates with slack_not_configured', async () => {
  await assert.rejects(slackSearch(ctx(), { q: 'launch' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'slack_not_configured' && e.status === 503);
    return true;
  });
  assert.equal(fetchCalls.length, 0);
});

test('slackSearch returns matching messages with channel and permalink', async () => {
  process.env.SLACK_API_KEY = 'xoxb-test';
  fetchImpl = async (call) => {
    assert.match(call.url, /slack\.com\/api\/search\.messages/);
    assert.match(call.url, /query=launch/);
    return json(200, {
      ok: true,
      messages: {
        total: 1,
        matches: [{ text: 'Launch is live', username: 'atlas', channel: { name: 'general' }, ts: '1795977000.000000', permalink: 'https://example.slack.com/archives/C1/p1' }],
      },
    });
  };
  const out = await slackSearch(ctx(), { q: 'launch', limit: 5 });
  assert.equal(out.ok, true);
  assert.equal(out.total, 1);
  assert.equal(((out.messages as Record<string, unknown>[])[0] as Record<string, unknown>).channel, 'general');
});

test('slackSearch reads a channel history when a channel is given', async () => {
  process.env.SLACK_API_KEY = 'xoxb-test';
  fetchImpl = async (call) => {
    assert.match(call.url, /slack\.com\/api\/conversations\.history/);
    return json(200, { ok: true, messages: [{ user: 'U1', text: 'Hello', ts: '1795977000.000000' }] });
  };
  const out = await slackSearch(ctx(), { channel: 'C0123456789' });
  assert.equal(out.channel, 'C0123456789');
  assert.equal((out.messages as unknown[]).length, 1);
});

// --- Notion -----------------------------------------------------------------

test('notionSearch env-gates with notion_not_configured', async () => {
  await assert.rejects(notionSearch(ctx(), { q: 'roadmap' }), (e: unknown) => {
    assert.ok(e instanceof ApiError && e.code === 'notion_not_configured' && e.status === 503);
    return true;
  });
  assert.equal(fetchCalls.length, 0);
});

test('notionSearch returns pages with titles from the search endpoint', async () => {
  process.env.NOTION_API_KEY = 'secret_test';
  fetchImpl = async (call) => {
    assert.match(call.url, /api\.notion\.com\/v1\/search/);
    assert.equal((call.init.headers as Record<string, string>)['notion-version'], '2022-06-28');
    return json(200, {
      results: [{
        id: 'page-1', object: 'page', url: 'https://notion.so/page-1', last_edited_time: '2026-11-29T00:00:00.000Z',
        properties: { title: { type: 'title', title: [{ plain_text: 'Roadmap' }] } },
      }],
      has_more: false,
    });
  };
  const out = await notionSearch(ctx(), { q: 'roadmap' });
  assert.equal(out.ok, true);
  assert.equal(((out.pages as Record<string, unknown>[])[0] as Record<string, unknown>).title, 'Roadmap');
});

test('notionSearch reads a page blocks as plain text lines', async () => {
  process.env.NOTION_API_KEY = 'secret_test';
  fetchImpl = async (call) => {
    assert.match(call.url, /api\.notion\.com\/v1\/blocks\/page-1\/children/);
    return json(200, {
      results: [
        { type: 'heading_1', heading_1: { rich_text: [{ plain_text: 'Roadmap' }] } },
        { type: 'paragraph', paragraph: { rich_text: [{ plain_text: 'Ship the +10 batch.' }] } },
      ],
      has_more: false,
    });
  };
  const out = await notionSearch(ctx(), { pageId: 'page-1' });
  assert.equal(out.lineCount, 2);
  assert.equal(((out.text as string[]) ?? [])[1], 'Ship the +10 batch.');
});

// --- registry ---------------------------------------------------------------

test('registry: all three ops tools exist, are visible reads with GET paths', () => {
  process.env.WORMHOLE_VERIFY_ENABLED = 'true';
  process.env.PAY_AGENT_ENABLED = 'true';
  const names = ['polypad_model_ask', 'polypad_slack_search', 'polypad_notion_search'];
  for (const name of names) {
    const t = TOOLS.find((x) => x.name === name);
    assert.ok(t, `${name} must exist in TOOLS`);
    assert.equal(t?.kind, 'read');
    assert.equal(t?.method, 'GET');
    assert.match(t?.path ?? '', /^ops\//);
    assert.equal(visibleTools().some((x) => x.name === name), true, `${name} must be visible`);
  }
  // Lockdown: the public count is the visible registry minus the 4 owner-only tools (Slack, Notion, Stripe, Meta Ads).
  assert.equal(visibleToolCount(), visibleTools().length - 4);
});

test('runTool: polypad_model_ask answers through the registry with a stubbed upstream', async () => {
  process.env.GEMINI_API_KEY = 'gemini-test-key';
  fetchImpl = async () => json(200, {
    candidates: [{ content: { parts: [{ text: 'Stubbed answer.' }] } }],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 },
  });
  const tool = TOOLS.find((t) => t.name === 'polypad_model_ask') as never;
  // Keyed tool (Nov 30, 2026): the registry path needs a Pro caller.
  // Lockdown (Nov 30, 2026): model_ask checks its daily caps first; stub the usage counter (no database in tests).
  setModelAskCounter(async () => 0);
  const out = await runTool(ctx(), tool, { prompt: 'Hello' }, meta('pro')) as Record<string, unknown>;
  assert.equal(out.ok, true);
  assert.equal(out.text, 'Stubbed answer.');
});
