/**
 * Print (or save) a snapshot of /launch-terms.json straight from Robinhood Chain, with no server running.
 * Read-only: eth_call only, no key, no signing. Uses the same reads as the route and the MCP tool.
 *
 *   npx tsx scripts/launch-terms-snapshot.ts            # JSON to stdout
 *   npx tsx scripts/launch-terms-snapshot.ts out.json   # write a file
 *   npx tsx scripts/launch-terms-snapshot.ts --md       # Markdown table of values and sources
 */
import { writeFileSync } from 'node:fs';
import { defaultCtx } from '../lib/agents-api/v2/core';
import { readLaunchTerms } from '../lib/agents-api/v2/launch-terms';
import { visibleTools } from '../lib/agents-api/v2/tools';

async function main() {
  const terms = await readLaunchTerms(defaultCtx(), visibleTools().map((t) => t.name));
  const arg = process.argv[2];
  if (arg === '--md') {
    const rows = ['| Field | Value | Unit | Source |', '|---|---|---|---|'];
    for (const [k, f] of Object.entries(terms.fields)) {
      const v = f.value === null ? `**unavailable**` : `${f.display ?? String(f.value)}${f.display && String(f.value) !== f.display ? ` (\`${String(f.value)}\`)` : ''}`;
      const s = f.source.type === 'onchain'
        ? `on-chain: ${f.source.contractName} \`${f.source.contract}\` \`${f.source.function}\` @ block ${f.source.blockNumber} ([explorer](${f.source.explorerUrl}))`
        : `**not on-chain**: ${f.source.codePath} ([verified source](${f.source.verifiedSourceUrl ?? ''}))`;
      rows.push(`| ${k} | ${v} | ${f.unit} | ${s} |`);
    }
    console.log(`Robinhood Chain (chainId ${terms.chainId}), block ${terms.blockNumber}, generated ${terms.generatedAt}\n`);
    console.log(rows.join('\n'));
    return;
  }
  const json = JSON.stringify(terms, null, 2);
  if (arg) writeFileSync(arg, json + '\n');
  else console.log(json);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
