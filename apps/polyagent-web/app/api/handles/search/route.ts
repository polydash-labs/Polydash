import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import {
  creditScoreBand,
  fetchAgentDirectory,
  searchDirectory,
} from "@/lib/broker-directory";
import { json, requireSession } from "@/lib/credits/http";
import { executePolypadTool } from "@/lib/polypad-tools";

export const runtime = "nodejs";

/**
 * GET /api/handles/search?q= — agent directory for the pay picker
 * (spec §6, §10.2). Rows carry handle, Agent Credit Score + band,
 * and live Verified status (checked per row, cached 60s; null when
 * the check did not answer — never guessed). Score-sorted, never
 * pay-to-rank. Session required, like every card route.
 */

const verifiedCache = new Map<number, { at: number; verified: boolean | null }>();

async function verifiedFor(agentId: number): Promise<boolean | null> {
  const cached = verifiedCache.get(agentId);
  if (cached && Date.now() - cached.at < 60_000) return cached.verified;
  let verified: boolean | null = null;
  try {
    const { text } = await executePolypadTool("polypad_agent_verification_status", {
      agentId: String(agentId),
    });
    const payload = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
      verified?: unknown;
    };
    verified = payload.verified === true;
  } catch {
    verified = null;
  }
  verifiedCache.set(agentId, { at: Date.now(), verified });
  return verified;
}

export async function GET(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const query = new URL(request.url).searchParams.get("q") ?? "";
    let agents;
    try {
      agents = await fetchAgentDirectory();
    } catch {
      return cors(
        json({ error: "Couldn't load the agent list right now. Try again in a minute." }, 502),
      );
    }
    const rows = searchDirectory(agents, query, 12);
    const enriched = await Promise.all(
      rows.map(async (agent) => ({
        ...agent,
        creditScoreBand: creditScoreBand(agent.creditScore),
        verified: await verifiedFor(agent.id),
      })),
    );
    return cors(json({ ok: true, agents: enriched }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
