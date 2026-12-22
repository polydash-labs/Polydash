/**
 * Generate agents/polypad-mcp/schemas/tools_v2.json from the live tool
 * definitions — the schema mirror the stdio MCP server forwards from.
 *
 * Reads lib/agents-api/v2/tools.ts (the same source the MCP server and the
 * REST routes serve). The registry always lists every tool, including
 * flag-gated and owner-only ones; visibility is a runtime concern of
 * tools/list, not of this mirror. agents/tests/test_polypad_mcp.py fails
 * if the names here drift from the TypeScript registry.
 *
 *   npm run gen:agent-tools
 *
 * Do NOT edit the JSON by hand — edit the tool definitions and re-run.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS } from '../lib/agents-api/v2/tools';
import { LIMITS } from '../lib/agents-api/v2/config';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '..', '..', 'agents', 'polypad-mcp', 'schemas', 'tools_v2.json');

const out = {
  version: 2,
  note: 'Generated from polypad/web/lib/agents-api/v2/tools.ts by npm run gen:agent-tools. Do not edit by hand.',
  limits: {
    defaultSlippageBps: LIMITS.defaultSlippageBps,
    maxSlippageBps: LIMITS.maxSlippageBps,
    confirmLargeWei: LIMITS.confirmLargeWei.toString(),
    maxActionWei: LIMITS.maxActionWei.toString(),
    maxBodyBytes: LIMITS.maxBodyBytes,
    rate: {
      read: LIMITS.rate.read.limit,
      prepare: LIMITS.rate.prepare.limit,
      perWalletPrepare: LIMITS.rate.perWalletPrepare.limit,
      intent: LIMITS.rate.intent.limit,
    },
  },
  tools: TOOLS.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.inputSchema,
    'x-method': t.method,
    'x-path': t.path,
    'x-kind': t.kind,
  })),
};

// Escape non-ASCII (\u2014 style) to match the file's established format,
// so regenerating does not rewrite every em dash in the mirror.
const json = JSON.stringify(out, null, 2).replace(/[\u0080-\uffff]/g, (c) =>
  `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
);
writeFileSync(OUT, `${json}\n`);
console.log(`Wrote ${OUT} (${out.tools.length} tools)`);
