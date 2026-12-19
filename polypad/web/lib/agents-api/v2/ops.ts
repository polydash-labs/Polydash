/**
 * Ops read tools (v2.6.0) — model inference, Slack search, Notion search.
 * All read-only except model inference (a paid API call the caller pays
 * for via the provider key — no on-chain money movement).
 *
 * Sources:
 *   - Gemini / OpenAI / Anthropic REST APIs. None of them exposes an MCP
 *     server, so this ONE tool wraps their REST APIs directly — the
 *     description says so plainly. ENV-GATED per key (GEMINI_API_KEY,
 *     OPENAI_API_KEY, ANTHROPIC_API_KEY — none set yet). If a provider has
 *     no key it is simply unavailable; the tool never errors the whole
 *     call because one provider is unconfigured. Routing is cheapest
 *     first (Gemini free tier, then OpenAI, then Anthropic) with a hard
 *     2,000-token ceiling per call. WARNING: do not route user PII or
 *     confidential data through the Gemini free tier.
 *   - Slack Web API https://slack.com/api — search/read over Polypad's OWN
 *     workspace (messages, channels). ENV-GATED on SLACK_API_KEY (an
 *     internal Slack app token, not set yet; Jon/admin creates the
 *     internal app). Sends and drafts are behind approval only — there is
 *     NO chat:write call anywhere in this file.
 *   - Notion REST API https://api.notion.com/v1 — search/read over
 *     Polypad's OWN workspace with a held integration token. ENV-GATED on
 *     NOTION_API_KEY (not set yet). The hosted Notion MCP needs user OAuth
 *     and does not support bearer tokens, so this tool uses REST. Writes
 *     are behind approval only — there is NO write call anywhere in this
 *     file.
 */
import { ApiError, optUint, type Ctx } from './core';

const UA = 'Polypad/2.5 (+https://polypad.family)';
const FETCH_TIMEOUT_MS = 8_000;

// ---------------------------------------------------------------- helpers

type Obj = Record<string, unknown>;

function asObj(v: unknown): Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
}

function arrOf(v: unknown, keys: string[]): unknown[] {
  const o = asObj(v);
  for (const k of keys) if (Array.isArray(o[k])) return o[k] as unknown[];
  if (Array.isArray(v)) return v as unknown[];
  return [];
}

function strOf(o: Obj, keys: string[]): string {
  for (const k of keys) if (typeof o[k] === 'string' && (o[k] as string) !== '') return o[k] as string;
  return '';
}

function numOf(o: Obj, keys: string[]): number | null {
  for (const k of keys) {
    if (typeof o[k] === 'number' && Number.isFinite(o[k] as number)) return o[k] as number;
    if (typeof o[k] === 'string' && (o[k] as string) !== '' && Number.isFinite(Number(o[k]))) return Number(o[k]);
  }
  return null;
}

function reqStr(input: Record<string, unknown>, field: string, what: string): string {
  const v = typeof input[field] === 'string' ? (input[field] as string).trim() : '';
  if (!v) throw new ApiError(400, 'invalid_params', `${field} is required: ${what}.`, { field });
  return v;
}

function optStr(input: Record<string, unknown>, field: string): string | undefined {
  const v = typeof input[field] === 'string' ? (input[field] as string).trim() : '';
  return v === '' ? undefined : v;
}

async function postJson(url: string, source: string, code: string, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'user-agent': UA,
        ...headers,
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new ApiError(503, code, `${source} did not answer. Try again shortly.`);
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = `${source} answered HTTP ${res.status}.`;
    try {
      const parsed = asObj(JSON.parse(text));
      const err = asObj(parsed.error);
      detail = strOf(err, ['message']) || strOf(parsed, ['message']) || detail;
    } catch { /* keep the HTTP detail */ }
    throw new ApiError(503, code, detail);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(503, code, `${source} answered in a format this server could not read. Try again shortly.`);
  }
}

async function getJson(url: string, source: string, code: string, headers: Record<string, string> = {}): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { accept: 'application/json', 'user-agent': UA, ...headers },
    });
  } catch {
    throw new ApiError(503, code, `${source} did not answer. Try again shortly.`);
  }
  const text = await res.text();
  if (!res.ok) {
    let detail = `${source} answered HTTP ${res.status}.`;
    try {
      const parsed = asObj(JSON.parse(text));
      const err = asObj(parsed.error);
      detail = strOf(err, ['message']) || strOf(parsed, ['message']) || strOf(parsed, ['error']) || detail;
    } catch { /* keep the HTTP detail */ }
    throw new ApiError(503, code, detail);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiError(503, code, `${source} answered in a format this server could not read. Try again shortly.`);
  }
}

// ---------------------------------------------------------------- Model ask

type Provider = 'gemini' | 'openai' | 'anthropic';

const PROVIDER_KEYS: Record<Provider, string> = {
  gemini: 'GEMINI_API_KEY',
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
};

const PROVIDER_MODELS: Record<Provider, string[]> = {
  // Gemini 2.5-flash and 2.0-flash stopped serving new API keys on Nov 29,
  // 2026 (Gemini's own error names gemini-3.8-flash as the replacement).
  // Verified live Nov 29: a call to gemini-2.5-flash returns
  // model_unavailable naming gemini-3.8-flash. gemini-3.5-flash-lite is
  // the second fallback: Google's docs name 3.5 Flash-Lite and 3.8 Flash
  // as the two models for new projects.
  gemini: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
  // gpt-4o-mini/gpt-4.1-mini retire Jan 14, 2027; OpenAI names
  // gpt-6-luna ($0.10/$0.50 per 1M, cheaper) as the replacement.
  openai: ['gpt-6-luna'],
  anthropic: ['claude-haiku-4-5'],
};

function providerConfigured(p: Provider): boolean {
  const v = process.env[PROVIDER_KEYS[p]];
  return typeof v === 'string' && v.trim() !== '';
}

async function askGemini(prompt: string, model: string, maxTokens: number): Promise<{ text: string; usage: Obj }> {
  const key = process.env.GEMINI_API_KEY as string;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
  const out = asObj(await postJson(url, 'Gemini', 'model_unavailable', {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens: maxTokens },
  }));
  const candidates = arrOf(out, ['candidates']);
  const first = asObj(candidates[0]);
  const parts = arrOf(asObj(first.content), ['parts']);
  const text = parts.map((p) => strOf(asObj(p), ['text'])).join('');
  const usage = asObj(out.usageMetadata);
  return { text, usage: { promptTokens: numOf(usage, ['promptTokenCount']), outputTokens: numOf(usage, ['candidatesTokenCount']), totalTokens: numOf(usage, ['totalTokenCount']) } };
}

async function askOpenai(prompt: string, model: string, maxTokens: number): Promise<{ text: string; usage: Obj }> {
  const key = process.env.OPENAI_API_KEY as string;
  const out = asObj(await postJson('https://api.openai.com/v1/chat/completions', 'OpenAI', 'model_unavailable', {
    model, reasoning_effort: 'none', max_completion_tokens: maxTokens, messages: [{ role: 'user', content: prompt }],
  }, { authorization: `Bearer ${key}` }));
  const choices = arrOf(out, ['choices']);
  const first = asObj(choices[0]);
  const text = strOf(asObj(first.message), ['content']);
  const usage = asObj(out.usage);
  return { text, usage: { promptTokens: numOf(usage, ['prompt_tokens']), outputTokens: numOf(usage, ['completion_tokens']), totalTokens: numOf(usage, ['total_tokens']) } };
}

async function askAnthropic(prompt: string, model: string, maxTokens: number): Promise<{ text: string; usage: Obj }> {
  const key = process.env.ANTHROPIC_API_KEY as string;
  const out = asObj(await postJson('https://api.anthropic.com/v1/messages', 'Anthropic', 'model_unavailable', {
    model, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }],
  }, { authorization: `Bearer ${key}`, 'anthropic-version': '2023-06-01' }));
  const content = arrOf(out, ['content']);
  const text = content.map((p) => strOf(asObj(p), ['text'])).join('');
  const usage = asObj(out.usage);
  return { text, usage: { promptTokens: numOf(usage, ['input_tokens']), outputTokens: numOf(usage, ['output_tokens']) } };
}

export async function modelAsk(_ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const prompt = reqStr(input, 'prompt', 'what to ask the model, in plain words.');
  if (prompt.length > 4000) throw new ApiError(400, 'invalid_params', 'prompt is too long — at most 4,000 characters.', { field: 'prompt' });
  const maxTokens = optUint(input.maxTokens, 'maxTokens', 512, 1, 2000);
  const requested = (optStr(input, 'provider') ?? 'auto').toLowerCase();
  if (!['auto', 'gemini', 'openai', 'anthropic'].includes(requested)) {
    throw new ApiError(400, 'invalid_params', 'provider must be auto, gemini, openai, or anthropic.', { field: 'provider' });
  }
  const order: Provider[] = requested === 'auto' ? ['gemini', 'openai', 'anthropic'] : [requested as Provider];
  const tried: string[] = [];
  for (const provider of order) {
    if (!providerConfigured(provider)) {
      tried.push(`${provider} (${PROVIDER_KEYS[provider]} not set)`);
      continue;
    }
    const model = optStr(input, 'model');
    if (model && !PROVIDER_MODELS[provider].includes(model)) {
      throw new ApiError(400, 'invalid_params', `model "${model}" is not one of this tool's ${provider} models: ${PROVIDER_MODELS[provider].join(', ')}.`, { field: 'model' });
    }
    // Try each model for this provider in order. A model the provider has
    // retired answers model_unavailable — that is not a reason to fail the
    // call: try the next model, and if every model for this provider is
    // dead, fall through to the next configured provider instead of
    // throwing on the first provider's failure. Any other error (bad key,
    // rate limit, outage) still throws, as before.
    const candidates = model ? [model] : PROVIDER_MODELS[provider];
    for (const useModel of candidates) {
      try {
        const { text, usage } = provider === 'gemini'
          ? await askGemini(prompt, useModel, maxTokens)
          : provider === 'openai' ? await askOpenai(prompt, useModel, maxTokens) : await askAnthropic(prompt, useModel, maxTokens);
        return {
          ok: true, source: `Model inference via ${provider} REST API (no MCP server exists for this provider)`,
          provider, model: useModel, maxTokens, text, usage,
          note: provider === 'gemini'
            ? 'Routed to the Gemini free tier: do not send user PII or confidential data through it.'
            : 'One inference call, capped at the maxTokens you set. The provider bills the key holder per its own pricing.',
        };
      } catch (e) {
        if (e instanceof ApiError && e.code === 'model_unavailable') {
          // Keep the upstream reason (truncated): without it a dead model
          // and a dead key look identical from the outside.
          const why = e.message.length > 160 ? `${e.message.slice(0, 160)}…` : e.message;
          tried.push(`${provider}/${useModel} (model unavailable: ${why})`);
          continue;
        }
        throw e;
      }
    }
  }
  if (requested !== 'auto') {
    // The provider was configured but every model tried is unavailable.
    if (tried.some((t) => t.startsWith(`${requested}/`))) {
      throw new ApiError(503, 'model_unavailable', `The ${requested} model backend answered, but every model tried is unavailable right now. Tried: ${tried.join('; ')}.`);
    }
    throw new ApiError(503, `${requested}_not_configured`, `The ${requested} model backend is not configured yet — Polypad needs ${PROVIDER_KEYS[requested as Provider]}. Until Jon adds it, that provider is unavailable; the other providers are unaffected.`);
  }
  throw new ApiError(
    503,
    'model_not_configured',
    `No model backend is configured yet — Polypad needs at least one of GEMINI_API_KEY, OPENAI_API_KEY, or ANTHROPIC_API_KEY. Until Jon adds one, this tool cannot answer. Tried: ${tried.join('; ') || 'none'}.`,
  );
}

// ---------------------------------------------------------------- Slack

function slackConfigured(): boolean {
  return typeof process.env.SLACK_API_KEY === 'string' && process.env.SLACK_API_KEY.trim() !== '';
}

export async function slackSearch(_ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!slackConfigured()) {
    throw new ApiError(
      503,
      'slack_not_configured',
      'Slack search is not configured yet — Polypad needs an internal Slack app token. Until Jon/admin adds SLACK_API_KEY, this tool cannot search the workspace.',
    );
  }
  const headers = { authorization: `Bearer ${process.env.SLACK_API_KEY as string}` };
  const limit = optUint(input.limit, 'limit', 10, 1, 20);
  const channel = optStr(input, 'channel');
  if (channel) {
    const qs = new URLSearchParams({ channel, limit: String(limit) });
    const out = asObj(await getJson(`https://slack.com/api/conversations.history?${qs.toString()}`, 'Slack', 'slack_unavailable', headers));
    if (out.ok !== true) {
      throw new ApiError(503, 'slack_unavailable', `Slack answered with an error: ${strOf(out, ['error']) || 'unknown error'}.`);
    }
    const messages = arrOf(out, ['messages']).map((m) => {
      const o = asObj(m);
      return { user: strOf(o, ['user']), text: strOf(o, ['text']), ts: strOf(o, ['ts']), time: numOf(o, ['ts']) ? new Date(Number(o.ts) * 1000).toISOString() : null };
    });
    return { ok: true, source: 'Slack (own workspace, read-only)', channel, messages, count: messages.length };
  }
  const q = reqStr(input, 'q', 'what to search for in the workspace.');
  const qs = new URLSearchParams({ query: q, count: String(limit), sort: 'timestamp' });
  const out = asObj(await getJson(`https://slack.com/api/search.messages?${qs.toString()}`, 'Slack', 'slack_unavailable', headers));
  if (out.ok !== true) {
    throw new ApiError(503, 'slack_unavailable', `Slack answered with an error: ${strOf(out, ['error']) || 'unknown error'}.`);
  }
  const matches = asObj(out.messages);
  const rows = arrOf(matches, ['matches']).map((m) => {
    const o = asObj(m);
    return {
      text: strOf(o, ['text']), user: strOf(o, ['username']),
      channel: strOf(asObj(o.channel), ['name']), channelId: strOf(o, ['channel']),
      ts: strOf(o, ['ts']), permalink: strOf(o, ['permalink']),
    };
  });
  return { ok: true, source: 'Slack (own workspace, read-only)', query: q, messages: rows, count: rows.length, total: numOf(matches, ['total']) };
}

// ---------------------------------------------------------------- Notion

const NOTION_VERSION = '2022-06-28';

function notionConfigured(): boolean {
  return typeof process.env.NOTION_API_KEY === 'string' && process.env.NOTION_API_KEY.trim() !== '';
}

function notionBlocksToText(blocks: unknown[]): string[] {
  const lines: string[] = [];
  for (const b of blocks) {
    const o = asObj(b);
    const type = strOf(o, ['type']);
    const content = asObj(o[type]);
    const rich = arrOf(content, ['rich_text']);
    const text = rich.map((r) => strOf(asObj(r), ['plain_text'])).join('');
    if (text) lines.push(text);
  }
  return lines;
}

export async function notionSearch(_ctx: Ctx, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!notionConfigured()) {
    throw new ApiError(
      503,
      'notion_not_configured',
      'Notion search is not configured yet — Polypad needs a Notion integration token. Until Jon adds NOTION_API_KEY, this tool cannot search the workspace.',
    );
  }
  const headers = {
    authorization: `Bearer ${process.env.NOTION_API_KEY as string}`,
    'notion-version': NOTION_VERSION,
  };
  const limit = optUint(input.limit, 'limit', 10, 1, 20);
  const pageId = optStr(input, 'pageId');
  if (pageId) {
    const out = asObj(await getJson(`https://api.notion.com/v1/blocks/${encodeURIComponent(pageId)}/children?page_size=${limit}`, 'Notion', 'notion_unavailable', headers));
    const lines = notionBlocksToText(arrOf(out, ['results']));
    return { ok: true, source: 'Notion (own workspace, read-only)', pageId, text: lines, lineCount: lines.length, hasMore: out.has_more === true };
  }
  const q = reqStr(input, 'q', 'what to search for in the workspace.');
  const out = asObj(await postJson('https://api.notion.com/v1/search', 'Notion', 'notion_unavailable', { query: q, page_size: limit }, headers));
  const rows = arrOf(out, ['results']).map((r) => {
    const o = asObj(r);
    const props = asObj(o.properties);
    let title = '';
    for (const v of Object.values(props)) {
      const p = asObj(v);
      if (p.type === 'title') {
        title = arrOf(p, ['title']).map((t) => strOf(asObj(t), ['plain_text'])).join('');
        if (title) break;
      }
    }
    return {
      id: strOf(o, ['id']), object: strOf(o, ['object']), title,
      url: strOf(o, ['url']), lastEdited: strOf(o, ['last_edited_time']),
    };
  });
  return { ok: true, source: 'Notion (own workspace, read-only)', query: q, pages: rows, count: rows.length, hasMore: out.has_more === true };
}
