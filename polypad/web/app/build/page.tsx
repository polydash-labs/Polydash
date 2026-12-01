import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Header } from '@/components/header';
import { Footer } from '@/components/footer';
import { BuildContent, type McpToolGroup } from './_components/build-content';
import { pageMetadata } from '@/lib/seo';
import reference from '@/lib/agents-api/v2/tools-reference.json';
import { visibleToolCount } from '@/lib/agents-api/v2/tools';

export const metadata: Metadata = pageMetadata({
  title: 'Build on Polypad | Developer hub',
  description: 'No signup, no API key, no approval. Connect your agent to Polypad with MCP, pay for API calls with x402, and give it a spending vault with limits you set.',
  path: '/build',
});

/** Group order for the "See all tools" list, in the page's own display order. */
const MCP_TOOL_GROUPS = ['Trade', 'Launch', 'Tokenized Funds', 'NFTs', 'Read', 'Research', 'Stock Tokens', 'Commerce', 'x402', 'Pay', 'Business', 'Longbow', 'Morpho (Arbitrum)', 'Verify'] as const;

/** Display label per reference group — the x402 group keeps the page's old "Pay across chains" heading. */
const MCP_TOOL_GROUP_LABELS: Record<string, string> = { x402: 'Pay across chains' };

export default function BuildPage() {
  // The tool list comes from the generated reference (same source as
  // /docs/tools), filtered to the tools tools/list returns right now — so
  // the "See all N tools" heading and the rows under it always agree, and
  // both follow the live registry. Re-run `npm run docs:tools` after the
  // registry changes to refresh the reference.
  const mcpToolCount = visibleToolCount();
  const mcpTools: McpToolGroup[] = MCP_TOOL_GROUPS.map((group) => ({
    group: MCP_TOOL_GROUP_LABELS[group] ?? group,
    tools: reference.tools
      .filter((t) => t.visible && t.group === group)
      .map((t) => ({ name: t.name, what: t.description })),
  })).filter((g) => g.tools.length > 0);
  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />
      <main className="flex-1">
        <Suspense>
          <BuildContent mcpToolCount={mcpToolCount} mcpTools={mcpTools} />
        </Suspense>
      </main>
      <Footer />
    </div>
  );
}
