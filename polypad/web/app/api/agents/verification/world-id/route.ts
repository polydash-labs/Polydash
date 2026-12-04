import { NextResponse } from 'next/server';
import { resolveAgent, verifyByWorldId } from '@/lib/agents/verification';

export const dynamic = 'force-dynamic';

/**
 * POST /api/agents/verification/world-id
 *   { agentId: 6, proof: "0x…", nullifierHash: "0x…", merkleRoot: "0x…",
 *     verificationLevel: "orb" }
 * WORLD-ID PATH: the proof comes from the IDKit widget in the operator
 * UI; this route verifies it against Worldcoin's Developer API and
 * records the nullifier hash (one human verifies at most one agent).
 *
 * NOT LIVE YET: World ID contracts are not deployed on Robinhood Chain,
 * so this is off-chain verification. It needs Jon to create a Worldcoin
 * Developer Portal app + action and set WORLD_ID_APP_ID and
 * WORLD_ID_ACTION_ID in Vercel. Until then this route answers 503
 * world_id_not_configured.
 */
export async function POST(req: Request) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ error: 'Agent verification is not configured yet.' }, { status: 503 });
  }
  if (!process.env.WORLD_ID_APP_ID || !process.env.WORLD_ID_ACTION_ID) {
    return NextResponse.json(
      {
        error: 'World ID is not configured yet — the Worldcoin app has not been set up. Verify by stake or by completing a paid job instead.',
        code: 'world_id_not_configured',
      },
      { status: 503 },
    );
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Send the request as JSON.' }, { status: 400 });
  }
  const b = (body ?? {}) as Record<string, unknown>;
  const agentId = Number(b.agentId);
  const proof = typeof b.proof === 'string' ? b.proof : '';
  const nullifierHash = typeof b.nullifierHash === 'string' ? b.nullifierHash : '';
  const merkleRoot = typeof b.merkleRoot === 'string' ? b.merkleRoot : '';
  const verificationLevel = typeof b.verificationLevel === 'string' ? b.verificationLevel : 'orb';
  if (!Number.isInteger(agentId) || agentId < 1) {
    return NextResponse.json({ error: 'agentId must be a registered agent number, e.g. 6.' }, { status: 400 });
  }
  if (!proof || !nullifierHash || !merkleRoot) {
    return NextResponse.json({ error: 'Send the IDKit proof: proof, nullifierHash, and merkleRoot.' }, { status: 400 });
  }
  try {
    const agent = await resolveAgent({ agentId });
    if (!agent) return NextResponse.json({ error: 'That agent is not registered.' }, { status: 404 });
    // verifyByWorldId checks the proof against Worldcoin's API, then
    // records the nullifier (one human verifies at most one agent).
    const result = await verifyByWorldId(agentId, { proof, nullifierHash, merkleRoot, verificationLevel });
    if (!result.ok) {
      const notConfigured = (result.reason ?? '').includes('not configured');
      return NextResponse.json(
        { ok: false, reason: result.reason ?? 'Could not record the World ID verification.', code: notConfigured ? 'world_id_not_configured' : undefined },
        { status: notConfigured ? 503 : 400 },
      );
    }
    return NextResponse.json({ ok: true, agentId, method: 'world_id' }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    console.error('[verification/world-id] failed', (e as Error)?.message);
    return NextResponse.json({ error: 'Could not verify World ID right now.' }, { status: 502 });
  }
}
