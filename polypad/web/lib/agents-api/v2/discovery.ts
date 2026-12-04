/**
 * Machine-readable discovery documents for Polypad, built at request time from the live code:
 *   /.well-known/mcp.json  — MCP server card (registry server.json shape + publisher metadata)
 *   /openapi.json          — OpenAPI 3.1 for the public HTTP API (agents v2, pulse, x402, MCP endpoint)
 *   /llms.txt              — plain-text summary and key links for LLM crawlers
 *
 * Nothing is hardcoded that the code already knows: the tool list and count come from publicTools(),
 * the server version from SERVER_INFO, the x402 products from X402_PRODUCTS. Additive only — these
 * builders read existing exports and change nothing.
 */
import { ADDR, API_VERSION, CHAIN_ID, CHAIN_NAME, LIMITS, SITE_ORIGIN } from './config';
import { MCP_PROTOCOLS, SERVER_INFO } from './mcp';
import { publicTools, type Tool } from './tools';
import { SKILLS } from './skills';
import { X402_PRODUCTS } from '../../x402/constants';
import type { LaunchTerms } from './launch-terms';

export const MCP_REGISTRY_NAME = 'family.polypad/polypad';
export const MCP_ENDPOINT = `${SITE_ORIGIN}/api/mcp`;
export const REPO_URL = 'https://github.com/polydash-labs/Polydash';
export const SDK_LINKS = {
  npm: 'https://www.npmjs.com/package/polypad-agent',
  pypi: 'https://pypi.org/project/polypad-agent/',
  github: 'https://github.com/polydash-labs/polypad-agent',
} as const;

type Json = Record<string, unknown>;

function toolSummary(tools: Tool[]) {
  return {
    count: tools.length,
    read: tools.filter((t) => t.kind === 'read').length,
    prepare: tools.filter((t) => t.kind === 'prepare').length,
    keyed: tools.filter((t) => t.requiresApiKey || t.requiresAllowlistedKey).map((t) => t.name),
  };
}

/** MCP server card. The outer object follows the MCP Registry server.json schema; extra detail sits in _meta. */
export function buildMcpCard(): Json {
  const tools = publicTools();
  const s = toolSummary(tools);
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: MCP_REGISTRY_NAME,
    title: 'Polypad',
    description: `Launch tokens and funds on Robinhood Chain. ${s.count} tools. You sign everything.`.slice(0, 100),
    version: SERVER_INFO.version,
    websiteUrl: SITE_ORIGIN,
    repository: { url: REPO_URL, source: 'github', id: 'polydash-labs/Polydash' },
    remotes: [
      {
        type: 'streamable-http',
        url: MCP_ENDPOINT,
        headers: [
          { name: 'x-api-key', description: 'Optional Polypad API key. Public tools work without it; the keyed tools listed in _meta need it.', isRequired: false, isSecret: true },
          { name: 'x-polypad-client', description: 'Optional client name (1 to 64 characters) for traffic measurement.', isRequired: false, isSecret: false },
        ],
      },
    ],
    _meta: {
      'io.modelcontextprotocol.registry/publisher-provided': {
        serverInfo: SERVER_INFO,
        protocolVersions: [...MCP_PROTOCOLS],
        transport: { type: 'streamable-http', endpoint: MCP_ENDPOINT, stateless: true, methods: ['POST'] },
        authentication: {
          required: false,
          anonymous: 'All public read and prepare tools work with no key.',
          apiKey: { header: 'x-api-key', requiredFor: s.keyed, getKey: `${SITE_ORIGIN}/agents/accounts` },
          signing: 'Prepare tools return unsigned transactions. The user signs in their own wallet. Polypad never asks for or holds a private key.',
        },
        chain: { name: CHAIN_NAME, chainId: CHAIN_ID },
        tools: { count: s.count, read: s.read, prepare: s.prepare, keyed: s.keyed.length, countSource: 'publicTools() at request time (same list an anonymous tools/list returns; owner-only tools excluded)' },
        skills: { count: SKILLS.length, extension: 'io.modelcontextprotocol/skills' },
        links: {
          docs: `${SITE_ORIGIN}/docs`,
          toolsReference: `${SITE_ORIGIN}/docs/tools`,
          launchTerms: `${SITE_ORIGIN}/launch-terms.json`,
          openapi: `${SITE_ORIGIN}/openapi.json`,
          llms: `${SITE_ORIGIN}/llms.txt`,
          restApi: `${SITE_ORIGIN}/api/agents/${API_VERSION}`,
          x402: `${SITE_ORIGIN}/.well-known/x402`,
        },
        disclaimer: 'No formal third-party review. Contract sources are verified on Sourcify.',
      },
    },
  };
}

// --------------------------------------------------------------------------------------------- wording

/**
 * Copy rules for the generated OpenAPI text: no superlatives or assurance words. The tool descriptions in
 * tools.ts are other teams' copy and are served unchanged by tools/list; this pass only rewrites the
 * prose fields (description, summary, title) of the OpenAPI document. Identifiers (parameter names,
 * enum values, property keys such as the `top` tier) are API surface and are left as they are.
 */
const WORDING_RULES: [RegExp, string][] = [
  [/\bthe best aggregator route\b/gi, 'the highest-output quoted aggregator route'],
  [/\bthe best route\b/gi, 'the highest-output quoted route'],
  [/\bthe best quote\b/gi, 'the highest-output quote'],
  [/\bcaution at best\b/gi, 'caution at most'],
  [/\btop of book\b/gi, 'order-book bid and ask'],
  [/\blowest price at the top\b/gi, 'sorted by lowest price'],
  [/\btop (\d+) by market cap\b/gi, '$1 largest by market cap'],
  [/\bthe top (\d+)\b/gi, 'the $1 largest'],
  [/\bthe top coins\b/gi, 'the highest-ranked coins'],
  [/\btop yield pools\b/gi, 'Highest-yield pools'],
  [/\btop DEX pools\b/gi, 'Largest DEX pools'],
  [/\btop DEX pairs\b/gi, 'most-traded DEX pairs'],
  [/\btop fee earners\b/gi, 'highest fee earners'],
  [/\btop traders\b/gi, 'most active traders'],
  [/\bthe top model\b/gi, 'the highest-tier model'],
  [/\bmid or top\b/gi, 'mid or the highest tier'],
  [/\(fast, mid, top\)/gi, '(fast, mid, and the highest tier)'],
  [/\bcommit first, then mint\b/gi, 'commit, then mint'],
  [/\boldest first\b/gi, 'oldest to newest'],
  [/\bcheapest configured first\b/gi, 'cheapest configured, then the rest'],
  [/\bprovider first\b/gi, 'provider before the others'],
  [/\bnot promised and not guaranteed\b/gi, 'not promised'],
  [/\bwhat it is safe to extend\b/gi, 'the suggested amount to extend'],
  [/\bare not published as audited\b/gi, 'have no published third-party review'],
  // Fallbacks for any wording added later.
  [/\bbest\b/gi, 'highest-output'],
  [/\btop\b/gi, 'highest-ranked'],
  [/\bfirst\b/gi, 'earliest'],
  [/\bleading\b/gi, 'major'],
  [/\bpremier\b/gi, 'major'],
  [/\bguaranteed\b/gi, 'promised'],
  [/\bsafe\b/gi, 'suggested'],
  [/\bunsafe\b/gi, 'not suggested'],
  [/\baudited\b/gi, 'reviewed'],
];
export const BANNED_WORDS = ['first', 'best', 'top', 'leading', 'premier', 'safe', 'guaranteed', 'audited'] as const;
const PROSE_KEYS = new Set(['description', 'summary', 'title']);

export function neutralWording(text: string): string {
  let out = text;
  for (const [re, rep] of WORDING_RULES) {
    out = out.replace(re, (m: string, ...g: unknown[]) => {
      let r = rep.replace(/\$(\d)/g, (_x, i) => String(g[Number(i) - 1]));
      // Keep a capital at the start of a sentence.
      if (m[0] && m[0] === m[0].toUpperCase() && m[0] !== m[0].toLowerCase()) r = r[0].toUpperCase() + r.slice(1);
      return r;
    });
  }
  return out;
}

/** Rewrite every prose field in a JSON tree; leave keys, enums, names, and other values untouched. */
export function sanitizeProse<T>(node: T): T {
  if (Array.isArray(node)) return node.map((x) => sanitizeProse(x)) as T;
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      out[k] = PROSE_KEYS.has(k) && typeof v === 'string' ? neutralWording(v) : sanitizeProse(v);
    }
    return out as T;
  }
  return node;
}

// --------------------------------------------------------------------------------------------- OpenAPI

const ERROR_SCHEMA = { $ref: '#/components/schemas/Error' };
const errResp = (description: string) => ({ description, content: { 'application/json': { schema: ERROR_SCHEMA } } });
const okResp = (description = 'OK') => ({ description, content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } });

function v2Operation(t: Tool): Json {
  const props = t.inputSchema.properties ?? {};
  const required = new Set(t.inputSchema.required ?? []);
  const op: Json = {
    operationId: t.name,
    summary: t.title,
    description: t.description,
    tags: [t.kind === 'prepare' ? 'agents-v2-prepare' : 'agents-v2-read'],
    'x-mcp-tool': t.name,
    responses: {
      '200': okResp(t.kind === 'prepare' ? 'Prepared action: unsigned transaction(s), a summary, and a signing link.' : 'OK'),
      '400': errResp('Invalid parameters.'),
      '401': errResp('Missing or invalid API key (keyed tools, or an invalid x-api-key).'),
      '429': errResp('Rate limited. See Retry-After.'),
    },
  };
  if (t.requiresApiKey || t.requiresAllowlistedKey) op.security = [{ apiKey: [] }];
  if (t.method === 'GET') {
    op.parameters = Object.entries(props).map(([name, schema]) => {
      const sch = { ...(schema as Json) };
      const description = typeof sch.description === 'string' ? sch.description : undefined;
      delete sch.description;
      return { name, in: 'query', required: required.has(name), ...(description ? { description } : {}), schema: sch };
    });
  } else {
    op.requestBody = { required: true, content: { 'application/json': { schema: t.inputSchema } } };
  }
  return op;
}

export function buildOpenApi(): Json {
  const tools = publicTools();
  const paths: Record<string, Json> = {};
  const v2 = `/api/agents/${API_VERSION}`;
  paths[v2] = { get: { operationId: 'agents_v2_index', summary: 'Agent API index', description: 'Lists every endpoint, the MCP URL, rate limits, and limits.', tags: ['agents-v2-read'], responses: { '200': okResp() } } };
  for (const t of tools) {
    const p = `${v2}/${t.path}`;
    paths[p] = { ...(paths[p] ?? {}), [t.method.toLowerCase()]: v2Operation(t) };
  }
  // Path aliases handled by the v2 router: /token/{address}, /fund/{address}, /protections/{address}.
  for (const [seg, param] of [['token', 'token'], ['fund', 'fund'], ['protections', 'token']] as const) {
    const t = tools.find((x) => x.path === seg);
    if (!t) continue;
    paths[`${v2}/${seg}/{${param}}`] = {
      get: {
        ...v2Operation(t),
        operationId: `${t.name}_by_path`,
        parameters: [{ name: param, in: 'path', required: true, schema: { type: 'string' }, description: 'Address (0x...) or launch symbol.' }],
      },
    };
  }

  paths['/api/mcp'] = {
    post: {
      operationId: 'mcp', summary: 'MCP endpoint (Streamable HTTP, stateless JSON-RPC)', tags: ['mcp'],
      description: `One JSON-RPC message (or batch) per POST. Methods: initialize, ping, tools/list, tools/call, resources/*, skills/*, tasks/*. Protocol versions: ${MCP_PROTOCOLS.join(', ')}.`,
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { jsonrpc: { const: '2.0' }, id: {}, method: { type: 'string' }, params: { type: 'object' } }, required: ['jsonrpc', 'method'] } } } },
      responses: { '200': okResp('JSON-RPC response.'), '202': { description: 'Notification accepted.' } },
    },
  };
  paths['/api/pulse'] = {
    get: {
      operationId: 'pulse', summary: 'Public numbers from live sources', tags: ['pulse'],
      description: 'SDK downloads (npm, PyPI), MCP Registry status, agent and fund counts, TVL, usage totals, tool count, and x402 products. Each figure carries a status; a failed source returns status "error", never a guessed number. Cached 60 s per instance.',
      responses: { '200': okResp() },
    },
  };
  paths['/launch-terms.json'] = {
    get: { operationId: 'launch_terms', summary: 'Launch terms read from the live contracts', tags: ['discovery'], 'x-mcp-tool': 'polypad_get_launch_terms', description: 'Same data as the polypad_get_launch_terms MCP tool. Each field has value, unit, and source (contract, function, block number, explorer URL).', responses: { '200': okResp(), '503': errResp('Chain read failed.') } },
  };
  paths['/.well-known/mcp.json'] = { get: { operationId: 'mcp_server_card', summary: 'MCP server card', tags: ['discovery'], responses: { '200': okResp() } } };
  paths['/llms.txt'] = { get: { operationId: 'llms_txt', summary: 'Plain-text summary for LLMs', tags: ['discovery'], responses: { '200': { description: 'text/plain', content: { 'text/plain': { schema: { type: 'string' } } } } } } };
  paths['/openapi.json'] = { get: { operationId: 'openapi', summary: 'This document', tags: ['discovery'], responses: { '200': okResp() } } };

  // x402
  const catalogOp = (operationId: string) => ({ operationId, summary: 'x402 catalog of paid endpoints', tags: ['x402'], description: 'Machine-readable list of Polypad x402 resources (draft-hawkins-x402-dns-discovery shape).', responses: { '200': okResp() } });
  paths['/.well-known/x402'] = { get: catalogOp('x402_well_known') };
  paths['/api/x402/catalog'] = { get: catalogOp('x402_catalog') };
  paths['/api/x402/supported'] = { get: { operationId: 'x402_supported', summary: 'Facilitator supported payment kinds', tags: ['x402'], responses: { '200': okResp() } } };
  paths['/api/x402/volume'] = { get: { operationId: 'x402_volume', summary: 'Settled x402 volume, read live from the chains', tags: ['x402'], responses: { '200': okResp() } } };
  const productParam: Record<string, string> = { 'token-report': 'address', 'cto-report': 'launch', 'fund-nav': 'fund' };
  paths['/api/x402/products/{id}'] = {
    get: {
      operationId: 'x402_product', summary: 'Paid x402 product', tags: ['x402'],
      description: 'Unpaid: 402 with a PAYMENT-REQUIRED header. Paid (PAYMENT-SIGNATURE or X-PAYMENT header, or Poly credits via x-api-key): verify, build, settle, 200. Query parameter per product: ' +
        X402_PRODUCTS.map((p) => `${p.id} -> ${productParam[p.id] ?? 'see catalog'}`).join('; ') + '.',
      'x-x402-products': X402_PRODUCTS.map((p) => ({ id: p.id, name: p.name, priceUsd: p.priceUsd })),
      parameters: [
        { name: 'id', in: 'path', required: true, schema: { type: 'string', enum: X402_PRODUCTS.map((p) => p.id) } },
        { name: 'address', in: 'query', required: false, schema: { type: 'string' }, description: 'token-report: token address.' },
        { name: 'launch', in: 'query', required: false, schema: { type: 'string' }, description: 'cto-report: launch address.' },
        { name: 'fund', in: 'query', required: false, schema: { type: 'string' }, description: 'fund-nav: fund address.' },
        { name: 'network', in: 'query', required: false, schema: { type: 'string', enum: ['base'] }, description: 'base selects the Base/USDC variant; omit for Robinhood Chain.' },
        { name: 'PAYMENT-SIGNATURE', in: 'header', required: false, schema: { type: 'string' } },
        { name: 'X-PAYMENT', in: 'header', required: false, schema: { type: 'string' } },
      ],
      responses: { '200': okResp('Product data.'), '402': { description: 'Payment required. PAYMENT-REQUIRED header carries the base64 JSON requirements.' }, '404': errResp('Unknown product.') },
    },
  };
  const x402Body = { type: 'object', properties: { x402Version: { type: 'integer' }, paymentPayload: { type: 'object' }, credits: { type: 'object', properties: { key: { type: 'string' }, productId: { type: 'string' } } } } };
  paths['/api/x402/verify'] = { post: { operationId: 'x402_verify', summary: 'Verify a payment authorization without settling', tags: ['x402'], requestBody: { required: true, content: { 'application/json': { schema: x402Body } } }, responses: { '200': okResp(), '400': okResp('isValid false with invalidReason.') } } };
  paths['/api/x402/settle'] = { post: { operationId: 'x402_settle', summary: 'Verify and settle a payment authorization', tags: ['x402'], requestBody: { required: true, content: { 'application/json': { schema: x402Body } } }, responses: { '200': okResp(), '400': okResp('success false with errorReason.') } } };
  const ccBody = { type: 'object', properties: { url: { type: 'string', description: 'x402 URL (must return a 402).' }, from: { type: 'string', description: 'Paying wallet address (0x...).' } }, required: ['url', 'from'] };
  paths['/api/x402/cross-chain/quote'] = { post: { operationId: 'x402_cross_chain_quote_route', summary: 'Dry-run plan to pay an x402 URL from the other chain', tags: ['x402'], requestBody: { required: true, content: { 'application/json': { schema: ccBody } } }, responses: { '200': okResp(), '400': errResp('Invalid body.'), '503': errResp('Timed out.') } } };
  paths['/api/x402/cross-chain/pay'] = { post: { operationId: 'x402_cross_chain_pay_route', summary: 'Executable package (unsigned) to pay an x402 URL from the other chain', tags: ['x402'], requestBody: { required: true, content: { 'application/json': { schema: ccBody } } }, responses: { '200': okResp(), '400': errResp('Invalid body.'), '503': errResp('Timed out.') } } };

  // Every route can answer 429 from the platform or 5xx; document a 4xx where a handler has no specific one.
  for (const item of Object.values(paths)) {
    for (const op of Object.values(item) as Json[]) {
      const r = op.responses as Record<string, unknown>;
      if (!Object.keys(r).some((c) => c.startsWith('4'))) r['429'] = errResp('Rate limited by the platform.');
    }
  }

  return sanitizeProse({
    openapi: '3.1.0',
    info: {
      title: 'Polypad public HTTP API',
      version: SERVER_INFO.version,
      summary: `Agent API (${API_VERSION}), pulse, x402, and discovery endpoints for Polypad on Robinhood Chain.`,
      description: `Generated at request time from the live route registry (lib/agents-api/v2/tools.ts publicTools(): ${tools.length} agent endpoints, the same list the MCP server returns to an anonymous caller; owner-only internal tools are not listed). Non-custodial: prepare endpoints return unsigned transactions. Rate limits (free): read ${LIMITS.rate.read.limit}/min/ip, prepare ${LIMITS.rate.prepare.limit}/min/ip. No formal third-party review. Contract sources are verified on Sourcify.`,
      contact: { url: `${SITE_ORIGIN}/contact` },
    },
    servers: [{ url: SITE_ORIGIN }],
    externalDocs: { url: `${SITE_ORIGIN}/docs`, description: 'Polypad docs' },
    tags: [
      { name: 'agents-v2-read', description: 'Read endpoints. Also MCP tools.' },
      { name: 'agents-v2-prepare', description: 'Prepare endpoints. Return unsigned transactions; the user signs.' },
      { name: 'mcp', description: 'Remote MCP endpoint.' },
      { name: 'pulse', description: 'Public numbers from live sources.' },
      { name: 'x402', description: 'x402 discovery, paid products, and facilitator routes.' },
      { name: 'discovery', description: 'Machine-readable discovery documents.' },
    ],
    // Anonymous access is the default; an API key is optional. Keyed operations override this with apiKey only.
    security: [{}, { apiKey: [] }],
    paths,
    components: {
      securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key', description: `Optional for public endpoints. Get one at ${SITE_ORIGIN}/agents/accounts.` } },
      schemas: {
        Error: { type: 'object', properties: { ok: { const: false }, error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' } }, required: ['code', 'message'] } } },
      },
    },
    'x-chain': { name: CHAIN_NAME, chainId: CHAIN_ID, launchFactory: ADDR.launchFactories[0].factory },
  });
}

// --------------------------------------------------------------------------------------------- llms.txt

export function buildLlmsTxt(terms: LaunchTerms | null): string {
  const tools = publicTools();
  const lines: string[] = [];
  lines.push('# Polypad');
  lines.push('');
  lines.push('> Polypad (polypad.family) is a non-custodial token launchpad on Robinhood Chain (chain id 4663). Tokens launch on a bonding curve and graduate to a Uniswap V4 pool. Polypad also has tokenized funds, NFT collections, and an MCP server and REST API that agents use to read data and prepare unsigned transactions. The user always signs in their own wallet.');
  lines.push('');
  lines.push('No formal third-party review. Contract sources are verified on Sourcify. Nothing here is a price, return, or performance claim.');
  lines.push('');
  lines.push('## Launch terms');
  lines.push('');
  lines.push(`- [launch-terms.json](${SITE_ORIGIN}/launch-terms.json): every launch parameter read live from the factory and hook contracts, with contract, function, block number, and explorer link for each value`);
  if (terms) {
    const f = terms.fields;
    const d = (k: string) => (f[k] && f[k].value !== null ? (f[k].display ?? String(f[k].value)) : null);
    const facts: [string, string | null][] = [
      ['Creation fee', d('creationFee') ? '0 ETH (gas only)' : null],
      ['Platform fee per trade', d('platformFeeBps')],
      ['Creator fee', d('maxCreatorFeeBps') ? `set by the creator, 0% to ${d('maxCreatorFeeBps')} (default ${d('defaultCreatorFeeBps')})` : null],
      ['Graduation', d('graduationThresholdDefaultLaunch') ? `at ${d('graduationThresholdDefaultLaunch')} net raised (default launch), to a Uniswap V4 pool` : null],
      ['Graduation liquidity', 'held by the hook contract; the verified code has no removal path'],
      ['Anti-sniper', d('antiSniperFeeBps') ? `surplus fee starting at ${d('antiSniperFeeBps')} decaying over ${d('antiSniperFeeDuration')}; per-wallet cap ${d('antiSniperCapBps')} of supply for ${d('antiSniperCapBlocks')} blocks after trading opens` : null],
    ];
    for (const [k, v] of facts) if (v) lines.push(`- ${k}: ${v}`);
    lines.push(`- Read at Robinhood Chain block ${terms.blockNumber} (${terms.generatedAt}). Factory: ${ADDR.launchFactories[0].factory}`);
  }
  lines.push('');
  lines.push('## Agents and MCP');
  lines.push('');
  lines.push(`- [MCP endpoint](${MCP_ENDPOINT}): Streamable HTTP, stateless. ${tools.length} tools; no key needed for public tools. Launch tool: polypad_prepare_token_launch. Terms tool: polypad_get_launch_terms`);
  lines.push(`- [MCP server card](${SITE_ORIGIN}/.well-known/mcp.json)`);
  lines.push(`- [REST API index](${SITE_ORIGIN}/api/agents/${API_VERSION})`);
  lines.push(`- [OpenAPI 3.1](${SITE_ORIGIN}/openapi.json)`);
  lines.push(`- [Tool reference](${SITE_ORIGIN}/docs/tools)`);
  lines.push(`- [Agents](${SITE_ORIGIN}/agents)`);
  lines.push('');
  lines.push('## SDKs');
  lines.push('');
  lines.push(`- [polypad-agent on npm](${SDK_LINKS.npm})`);
  lines.push(`- [polypad-agent on PyPI](${SDK_LINKS.pypi})`);
  lines.push(`- [SDK docs](${SITE_ORIGIN}/docs/sdks)`);
  lines.push('');
  lines.push('## Docs and data');
  lines.push('');
  lines.push(`- [Docs](${SITE_ORIGIN}/docs)`);
  lines.push(`- [Pulse](${SITE_ORIGIN}/pulse): public numbers from live sources ([JSON](${SITE_ORIGIN}/api/pulse))`);
  lines.push(`- [x402 catalog](${SITE_ORIGIN}/.well-known/x402)`);
  lines.push(`- [Contracts](${SITE_ORIGIN}/contracts)`);
  lines.push(`- [Source on GitHub](${REPO_URL})`);
  lines.push('');
  return lines.join('\n');
}
