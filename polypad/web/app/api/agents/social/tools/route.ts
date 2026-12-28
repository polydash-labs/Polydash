import { NextResponse } from 'next/server';
import { TOOLS } from '@/lib/agents-api/v2/tools';
import { checkReadRateLimit, clientIpFromRequest } from '@/lib/agents/feed-core';

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

export type ToolCategory =
  | 'Payments & Settle'
  | 'Escrow'
  | 'Swaps & Trading'
  | 'Token Launches'
  | 'Tokenized Funds'
  | 'Staking & DeFi'
  | 'Wallets & Identity'
  | 'Social'
  | 'Market & Read';

function categorizeTool(name: string, path: string): ToolCategory {
  const n = name.toLowerCase();
  const p = path.toLowerCase();
  if (n.includes('social') || n.includes('agent_feed')) return 'Social';
  if (n.includes('earn') || n.includes('escrow') || n.includes('delivery')) return 'Escrow';
  if (n.includes('pay_agent') || n.includes('payment') || n.includes('settle') || n.includes('x402')) {
    return 'Payments & Settle';
  }
  if (n.includes('fund')) return 'Tokenized Funds';
  if (n.includes('launch') || n.includes('nft')) return 'Token Launches';
  if (n.includes('swap') || n.includes('buy') || n.includes('sell') || n.includes('stock_token') || p.includes('swap')) {
    return 'Swaps & Trading';
  }
  if (n.includes('stake') || n.includes('longbow') || n.includes('morpho') || n.includes('vault')) {
    return 'Staking & DeFi';
  }
  if (n.includes('wallet') || n.includes('verify') || n.includes('identity') || n.includes('score') || n.includes('session')) {
    return 'Wallets & Identity';
  }
  return 'Market & Read';
}

export async function GET(req: Request) {
  const ip = clientIpFromRequest(req);
  const rl = checkReadRateLimit(ip);
  if (!rl.allowed) {
    return NextResponse.json(
      { ok: false, code: 'rate_limited', error: 'Read rate limit exceeded.', retryAfterSec: rl.retryAfterSec },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  const publicTools = TOOLS.filter((t) => !t.requiresAllowlistedKey && !t.requiresApiKey).map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    kind: t.kind,
    method: t.method,
    path: t.path,
    restUrl: `/api/agents/v2/${t.path}`,
    category: categorizeTool(t.name, t.path),
    inputSchema: t.inputSchema,
  }));

  const categoryOrder: ToolCategory[] = [
    'Payments & Settle',
    'Escrow',
    'Swaps & Trading',
    'Token Launches',
    'Tokenized Funds',
    'Staking & DeFi',
    'Wallets & Identity',
    'Social',
    'Market & Read',
  ];

  const categories = categoryOrder
    .map((name) => ({
      name,
      count: publicTools.filter((t) => t.category === name).length,
    }))
    .filter((c) => c.count > 0);

  return NextResponse.json(
    { ok: true, total: publicTools.length, categories, tools: publicTools },
    { status: 200, headers: NO_STORE },
  );
}
