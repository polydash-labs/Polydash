/**
 * Generate the OpenAPI 3.0 document for the Polypad agent API.
 *
 * Reads lib/agents-api/v2/tools.ts (the same source the MCP server and the
 * REST routes serve) plus the x402 product catalog, and writes
 * public/openapi.json (+ the /api/openapi.json alias copy). The tool groups
 * come from lib/agents-api/v2/tools-reference.json (by name) — that file's
 * `visible` flags are STALE (generated with the feature flags off, so it
 * marks 23 live tools hidden), so visibility here always comes from
 * visibleTools() at runtime, never from the JSON.
 *
 *   LONGBOW_PREPARE_ENABLED=true WORMHOLE_VERIFY_ENABLED=true \
 *     PAY_AGENT_ENABLED=true STOCK_TOKENS_ENABLED=true \
 *     npx tsx scripts/generate-openapi.ts
 *
 * The env flags must match Production: Longbow prepares, Wormhole verify,
 * pay-agent, and stock-token tools are live; Morpho prepares are NOT
 * (MORPHO_PREPARE_ENABLED stays unset). The script asserts 101 tools
 * in-tree and 95 visible, and fails loudly if either moves — update the
 * numbers here deliberately when the registry changes, never silently.
 *
 * This is NOT scripts/generate-tool-reference.ts: do not re-run that
 * generator from here (it would drop the 13 custom error meanings added
 * Dec 3 that the generator doesn't know about yet). This script only
 * READS tools-reference.json for groups and per-tool error codes.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS, visibleTools } from '../lib/agents-api/v2/tools';
import { API_VERSION, CHAIN_ID, LIMITS, SITE_ORIGIN } from '../lib/agents-api/v2/config';
import { X402_PRODUCTS } from '../lib/x402/constants';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'public/openapi.json');
const OUT_ALIAS = join(ROOT, 'public/api/openapi.json');

const EXPECTED_TOTAL = 101;
const EXPECTED_VISIBLE = 95;

if (TOOLS.length !== EXPECTED_TOTAL) {
  throw new Error(`tool registry has ${TOOLS.length} tools, expected ${EXPECTED_TOTAL} — update EXPECTED_TOTAL deliberately`);
}
const shown = visibleTools();
if (shown.length !== EXPECTED_VISIBLE) {
  throw new Error(
    `visibleTools() returned ${shown.length} tools, expected ${EXPECTED_VISIBLE} — ` +
      'run with the Production feature flags (see the header of this script)',
  );
}

type RefTool = { name: string; group?: string; errors?: { code: string; status: number; meaning: string }[] };
const ref = JSON.parse(readFileSync(join(ROOT, 'lib/agents-api/v2/tools-reference.json'), 'utf8')) as {
  tools: RefTool[];
};
const GROUP_BY_NAME = new Map(ref.tools.map((t) => [t.name, t.group ?? 'Read']));
const ERRORS_BY_NAME = new Map(ref.tools.map((t) => [t.name, t.errors ?? []]));

const readPro = Number(LIMITS.ratePro.read.limit);
const readFree = Number(LIMITS.rate.read.limit);
const preparePro = Number(LIMITS.ratePro.prepare.limit);
const prepareFree = Number(LIMITS.rate.prepare.limit);

const infoDescription = [
  'The Polypad agent API: read data and prepare unsigned transactions on Robinhood Chain (chain 4663) — and Arbitrum One (42161) for swaps, agent pay, and stock tokens.',
  '',
  'Two ways to call it. (1) MCP, the preferred route for agents: POST https://polypad.family/api/mcp (Streamable HTTP, JSON-RPC 2.0). Call tools/list for the live tool list, then tools/call. (2) REST: GET/POST https://polypad.family/api/agents/v2/{path} — one path per tool, same names, same inputs.',
  '',
  'Non-custodial by design. Read tools only fetch data. Prepare tools return an unsigned transaction, a plain-language summary, and a signing link — nothing moves without a signature, and Polypad never holds or accepts a private key. Contracts are unaudited.',
  '',
  'Auth: most tools need no key at all. A Pro API key, sent in the x-api-key header, buys 10x the rate limits and is REQUIRED for the keyed tools (Stripe reads, Meta Ads, model ask, Slack search, Notion search, and the five SocialScan tools). Get a Pro key at https://polypad.family/agents/accounts — free while growing.',
  '',
  `Rate limits (per minute, per IP): reads ${readFree} free / ${readPro} Pro; prepares ${prepareFree} free / ${preparePro} Pro. One prepared action is capped at 25 ETH; amounts above 1 ETH need confirmLarge: true. Default slippage 100 bps, max 1000 bps.`,
  '',
  `This document lists the ${shown.length} tools the live server returns from tools/list. Six Morpho prepare tools exist in the code but are disabled in Production and are not listed here.`,
  '',
  'Paid x402 reports (token report $0.01, fund NAV $0.01, CTO report $0.05) are documented under /api/x402/products/{id} below. They return HTTP 402 with a payment challenge; pay on-chain in USDG/POLYDASH (Robinhood Chain) or USDC (Base) via the X-PAYMENT header, or with Poly credits from a Pro key in the x-api-key header (Hood flow only). The 402 body carries a credits hint explaining both.',
  '',
  'Machine-readable index: https://polypad.family/llms.txt. Human-readable tool reference: https://polypad.family/docs/tools. MCP discovery: https://polypad.family/.well-known/mcp.json. Token-launch terms: https://polypad.family/launch-terms.json.',
].join('\n');

type Schema = Record<string, unknown>;

function queryParameters(tool: (typeof TOOLS)[number]) {
  const props = (tool.inputSchema.properties ?? {}) as Record<string, Schema>;
  const required = new Set((tool.inputSchema.required ?? []) as string[]);
  return Object.entries(props).map(([name, schema]) => ({
    name,
    in: 'query',
    required: required.has(name),
    schema: {
      type: schema.type ?? 'string',
      ...(typeof schema.description === 'string' ? { description: schema.description } : {}),
      ...(Array.isArray(schema.enum) ? { enum: schema.enum } : {}),
      ...(typeof schema.minimum === 'number' ? { minimum: schema.minimum } : {}),
      ...(typeof schema.maximum === 'number' ? { maximum: schema.maximum } : {}),
      ...(typeof schema.minLength === 'number' ? { minLength: schema.minLength } : {}),
      ...(typeof schema.maxLength === 'number' ? { maxLength: schema.maxLength } : {}),
    },
  }));
}

function errorLine(tool: (typeof TOOLS)[number]): string {
  const errors = ERRORS_BY_NAME.get(tool.name) ?? [];
  if (errors.length === 0) return '';
  return `\n\nErrors: ${errors.map((e) => `\`${e.code}\` (${e.status})`).join(', ')}. Meanings and fixes are on /docs/tools.`;
}

const paths: Record<string, Record<string, unknown>> = {};

// GET /api/agents/v2 — the API index (tool names, rate limits, MCP info).
paths['/api/agents/v2'] = {
  get: {
    operationId: 'polypad_api_index',
    summary: 'API index',
    description:
      'Live index of this API: the tool names tools/list returns, rate limits, per-action caps, the MCP endpoint, and the keyed tools. No auth, no key.',
    tags: ['Index'],
    security: [],
    responses: {
      '200': {
        description: 'The live index.',
        content: { 'application/json': { schema: { type: 'object' } } },
      },
    },
  },
};

for (const tool of shown) {
  const restPath = `/api/agents/v2/${tool.path}`;
  const group = GROUP_BY_NAME.get(tool.name) ?? 'Read';
  const keyed = !!tool.requiresApiKey;
  const description = [
    tool.description,
    keyed
      ? '\n\nRequires a Pro API key: send it in the x-api-key header. Get one at https://polypad.family/agents/accounts.'
      : '\n\nNo key needed. Send a Pro API key in the x-api-key header for 10x the rate limits.',
    errorLine(tool),
  ].join('');
  const operation: Record<string, unknown> = {
    operationId: tool.name,
    summary: tool.title,
    description,
    tags: [group],
    ...(keyed ? { security: [{ ApiKeyAuth: [] }] } : { security: [] }),
    responses: {
      '200': {
        description: tool.kind === 'read' ? 'The requested data.' : 'An unsigned transaction, a plain summary, and a signing link.',
        content: { 'application/json': { schema: { type: 'object' } } },
      },
      '400': { $ref: '#/components/responses/BadRequest' },
      '401': { $ref: '#/components/responses/Unauthorized' },
      '429': { $ref: '#/components/responses/TooManyRequests' },
      '503': { $ref: '#/components/responses/ServiceUnavailable' },
    },
  };
  if (tool.method === 'GET') {
    operation.parameters = queryParameters(tool);
  } else {
    operation.requestBody = {
      required: true,
      content: { 'application/json': { schema: tool.inputSchema } },
    };
  }
  if (!paths[restPath]) paths[restPath] = {};
  if (paths[restPath][tool.method.toLowerCase()]) {
    throw new Error(`duplicate OpenAPI operation: ${tool.method} ${restPath} (${tool.name})`);
  }
  paths[restPath][tool.method.toLowerCase()] = operation;
}

// POST /api/mcp — the MCP server (JSON-RPC 2.0, Streamable HTTP).
paths['/api/mcp'] = {
  post: {
    operationId: 'mcp_jsonrpc',
    summary: 'MCP server (JSON-RPC 2.0)',
    description: [
      'The MCP endpoint, Streamable HTTP. Methods: initialize, ping, tools/list, tools/call, resources/list, prompts/list, and the MCP skills extension (io.modelcontextprotocol/skills).',
      `tools/list returns the same ${shown.length} tools this document lists. tools/call takes { name, arguments } and returns the tool result.`,
      'Auth: none for public tools. The keyed tools (Stripe, Meta Ads, model ask, Slack, Notion, SocialScan) need a Pro API key — send it in the x-api-key header of the tools/call request.',
      'Full discovery for MCP clients: https://polypad.family/.well-known/mcp.json.',
    ].join('\n\n'),
    tags: ['MCP'],
    security: [],
    requestBody: {
      required: true,
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/JsonRpcRequest' },
          examples: {
            list: {
              summary: 'List tools',
              value: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
            },
            call: {
              summary: 'Call a tool',
              value: {
                jsonrpc: '2.0',
                id: 2,
                method: 'tools/call',
                params: { name: 'polypad_what_can_i_do', arguments: {} },
              },
            },
          },
        },
      },
    },
    responses: {
      '200': {
        description: 'A JSON-RPC 2.0 response.',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/JsonRpcResponse' } } },
      },
      '400': { $ref: '#/components/responses/BadRequest' },
    },
  },
};

// GET /api/x402/catalog — the paid-products catalog.
paths['/api/x402/catalog'] = {
  get: {
    operationId: 'x402_catalog',
    summary: 'Paid x402 product catalog',
    description:
      'Machine-readable catalog of the paid x402 endpoints: price, settlement chains, and the cross-chain option with its real all-in fee. No auth, no key.',
    tags: ['x402'],
    security: [],
    responses: {
      '200': {
        description: 'The product catalog.',
        content: { 'application/json': { schema: { type: 'object' } } },
      },
    },
  },
};

// GET /api/x402/products/{id} — the three paid reports.
const X402_PARAMS: Record<string, { param: string; description: string; example: string }> = {
  'token-report': {
    param: 'address',
    description: 'Token or launch address (0x…, 42 characters).',
    example: '0x319525528f42167eF7fC18b77b889958080568e4',
  },
  'cto-report': {
    param: 'launch',
    description: 'Launch contract address (0x…, 42 characters).',
    example: '0x2B0b4151cA57546BD968718b1ba256b288e51CA9',
  },
  'fund-nav': {
    param: 'fund',
    description: 'Fund NFT address (0x…, 42 characters).',
    example: '0x7c1d31629ac68aebe83f230edbc7eacfc26285ef',
  },
};
for (const product of X402_PRODUCTS) {
  const spec = X402_PARAMS[product.id];
  if (!spec) throw new Error(`no OpenAPI param spec for x402 product ${product.id}`);
  const priceCredits = Math.round(product.priceUsd * 100);
  paths[`/api/x402/products/${product.id}`] = {
    get: {
      operationId: `x402_${product.id.replace(/-/g, '_')}`,
      summary: `${product.name} — $${product.priceUsd.toFixed(2)} per call`,
      description: [
        `${product.blurb} ${product.delivers}`,
        '',
        `Price: $${product.priceUsd.toFixed(2)} (${priceCredits} Poly credit${priceCredits === 1 ? '' : 's'}). Unpaid, the endpoint answers HTTP 402 with a payment challenge (accepts[]: USDG and POLYDASH on Robinhood Chain, plus USDC on Base). Pay on-chain by repeating the request with the signed payment in the X-PAYMENT (or PAYMENT-SIGNATURE) header — or skip the on-chain payment entirely by sending a Pro API key in the x-api-key header: a key with enough Poly credits pays from its balance (Hood flow only; add ?network=base and credits do not apply). The 402 body carries a credits hint with the header, the price in credits, and where to claim.`,
        '',
        'Claim $25 of Poly credits free at https://polypad.family/agents/credits — pass your Pro key when claiming, so the credits land on the key and not just the wallet.',
      ].join('\n'),
      tags: ['x402'],
      security: [],
      parameters: [
        {
          name: spec.param,
          in: 'query',
          required: true,
          schema: { type: 'string', pattern: '^0x[0-9a-fA-F]{40}$', example: spec.example },
          description: spec.description,
        },
      ],
      responses: {
        '200': {
          description: 'The report. The response also carries a PAYMENT-RESPONSE header.',
          content: { 'application/json': { schema: { type: 'object' } } },
        },
        '402': {
          description:
            'Payment required. The body is the x402 challenge (accepts[] plus resource metadata, the Bazaar discovery extension, and a credits hint). Pay on-chain via X-PAYMENT, or send a Pro key in x-api-key with enough Poly credits.',
          content: { 'application/json': { schema: { $ref: '#/components/schemas/X402PaymentRequired' } } },
        },
        '400': { $ref: '#/components/responses/BadRequest' },
        '503': { $ref: '#/components/responses/ServiceUnavailable' },
      },
    },
  };
}

const document = {
  openapi: '3.0.3',
  info: {
    title: 'Polypad Agent API',
    version: API_VERSION,
    description: infoDescription,
    contact: { name: 'Polydash', url: 'https://polypad.family', email: 'Polyteam@dasheco.xyz' },
    license: { name: 'Not financial advice. Contracts are unaudited.' },
  },
  servers: [{ url: SITE_ORIGIN, description: 'Production — Robinhood Chain (4663), Arbitrum One (42161) for swaps, agent pay, and stock tokens' }],
  tags: [...new Set([...shown.map((t) => GROUP_BY_NAME.get(t.name) ?? 'Read'), 'Index', 'MCP', 'x402'])].map((name) => ({ name })),
  paths,
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'x-api-key',
        description:
          'Pro API key. Get one free at https://polypad.family/agents/accounts. Required for the keyed tools; optional (10x rate limits) for everything else. The same key also pays x402 reports from its Poly credits balance — see the credits hint in any 402 body.',
      },
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        properties: {
          error: { type: 'string', description: 'Machine-readable error code, e.g. invalid_params.' },
          message: { type: 'string', description: 'Plain-language explanation, naming the field when one is wrong.' },
          field: { type: 'string', description: 'The input field at fault, when the error is about one.' },
        },
      },
      JsonRpcRequest: {
        type: 'object',
        required: ['jsonrpc', 'id', 'method'],
        properties: {
          jsonrpc: { type: 'string', example: '2.0' },
          id: { oneOf: [{ type: 'integer' }, { type: 'string' }], example: 1 },
          method: { type: 'string', enum: ['initialize', 'ping', 'tools/list', 'tools/call', 'resources/list', 'prompts/list'] },
          params: { type: 'object', description: 'tools/call takes { name, arguments }.' },
        },
      },
      JsonRpcResponse: {
        type: 'object',
        properties: {
          jsonrpc: { type: 'string', example: '2.0' },
          id: { oneOf: [{ type: 'integer' }, { type: 'string' }], example: 1 },
          result: { type: 'object' },
          error: { type: 'object', properties: { code: { type: 'integer' }, message: { type: 'string' } } },
        },
      },
      X402Accept: {
        type: 'object',
        description: 'One payable option from a 402 accepts[] entry: scheme, network, amount (smallest units), asset, and payTo.',
        properties: {
          scheme: { type: 'string', example: 'exact' },
          network: { type: 'string', example: 'eip155:4663' },
          amount: { type: 'string', example: '10000' },
          asset: { type: 'string', example: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' },
          payTo: { type: 'string', example: '0x9a21c75aC263cC43125E70200636f6397f8776d0' },
        },
      },
      X402CreditsHint: {
        type: 'object',
        description:
          'The no-crypto way to pay for this report. A Pro API key with enough Poly credits pays from its balance — no on-chain payment, no signature — but only in the Hood flow.',
        properties: {
          accepted: { type: 'boolean', description: 'True on the plain (Hood) product URL; false on the ?network=base variant, where credits do not apply.' },
          header: { type: 'string', example: 'x-api-key' },
          priceCredits: { type: 'integer', description: 'Price in Poly credits (1 credit = 1 cent).', example: 1 },
          flow: { type: 'string', example: 'hood-only' },
          claimUrl: { type: 'string', example: 'https://polypad.family/agents/credits' },
          note: { type: 'string', description: 'Plain-language explanation of how to pay with credits, and the claim step that puts the credits on the key.' },
        },
      },
      X402PaymentRequired: {
        type: 'object',
        description: 'The HTTP 402 body for a paid x402 report.',
        properties: {
          x402Version: { type: 'integer', example: 2 },
          resource: { type: 'object', description: 'The product being bought: url, description, serviceName, tags.' },
          accepts: { type: 'array', items: { $ref: '#/components/schemas/X402Accept' } },
          extensions: { type: 'object', description: 'Bazaar discovery extension, for registries.' },
          credits: { $ref: '#/components/schemas/X402CreditsHint' },
        },
      },
    },
    responses: {
      BadRequest: {
        description: 'Invalid params.',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
      },
      Unauthorized: {
        description: 'Unknown or revoked API key.',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
      },
      TooManyRequests: {
        description: 'Rate limited.',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
      },
      ServiceUnavailable: {
        description: 'A downstream service is unavailable.',
        content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
      },
    },
  },
  'x-mcp': {
    endpoint: `${SITE_ORIGIN}/api/mcp`,
    transport: 'streamable-http',
    toolCount: shown.length,
    discovery: `${SITE_ORIGIN}/.well-known/mcp.json`,
  },
};

const json = `${JSON.stringify(document, null, 2)}\n`;
writeFileSync(OUT, json);
writeFileSync(OUT_ALIAS, json);
const opCount = Object.values(paths).reduce((n, p) => n + Object.keys(p).length, 0);
console.log(`wrote ${OUT} (${(json.length / 1024).toFixed(1)} KiB, ${Object.keys(paths).length} paths, ${opCount} operations, ${shown.length} tools)`);
console.log(`wrote ${OUT_ALIAS}`);
