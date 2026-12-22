import { moneyIntentBlockReason } from "@/lib/injection-guard";
import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { buildEscrowCard, parseEscrowIntent, ESCROW_MAX_USD, ESCROW_MIN_USD } from "@/lib/broker-cards";
import {
  creditScoreBand,
  fetchAgentDirectory,
  lookalikesOf,
  normalizeName,
  resolveRecipient,
  type DirectoryAgent,
} from "@/lib/broker-directory";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { executePolypadTool } from "@/lib/polypad-tools";

export const runtime = "nodejs";

/**
 * POST /api/cards/escrow — build a server-authored Hire-an-agent
 * (escrow) card from "Hire Pilot Agent $50 to write …" (Phase 3).
 *
 * Same trust path as Pay: the name resolves exactly against the live
 * Polypad agent directory (score + Verified), ambiguous/unknown names
 * return candidates and the server never guesses who gets hired.
 * The card is stored server-side under the account before it can be
 * approved or signed. Nothing is posted and no money is locked here:
 * approval is a separate tap, then the job goes to screening, and
 * only after screening does the wallet sign the escrow lock.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as {
      text?: unknown;
      agentId?: unknown;
      knownNames?: unknown;
    } | null;
    const blocked = typeof body?.text === "string" ? moneyIntentBlockReason(body.text) : null;
    if (blocked) return cors(json({ error: blocked }, 400));
    const intent = typeof body?.text === "string" ? parseEscrowIntent(body.text) : null;
    if (!intent) {
      return cors(
        json(
          {
            error: `Say it like: Hire Pilot Agent $50 to write 5 product descriptions. Jobs are $${ESCROW_MIN_USD}–$${ESCROW_MAX_USD} for now, and the job needs a sentence describing the work.`,
          },
          400,
        ),
      );
    }
    const knownNames = Array.isArray(body?.knownNames)
      ? body.knownNames.filter((name): name is string => typeof name === "string").slice(0, 100)
      : [];

    let agents: DirectoryAgent[];
    try {
      agents = await fetchAgentDirectory();
    } catch {
      return cors(
        json(
          { error: "Couldn't load the agent list right now, so I can't check who that is. Try again in a minute — nothing was sent." },
          502,
        ),
      );
    }

    const pickedId =
      typeof body?.agentId === "number" && Number.isInteger(body.agentId) ? body.agentId : null;
    const resolution = resolveRecipient(
      pickedId != null ? String(pickedId) : intent.recipientName,
      agents,
    );
    if (resolution.kind !== "exact") {
      const candidates = resolution.kind === "ambiguous" ? resolution.candidates : resolution.suggestions;
      return cors(
        json({
          ok: true,
          needsChoice: true,
          amountUsd: intent.amountUsd,
          task: intent.task,
          candidates,
          message:
            candidates.length > 0
              ? `More than one agent could match "${intent.recipientName}", or that exact name isn't registered — pick exactly who gets hired.`
              : `I couldn't find an agent called "${intent.recipientName}". Check the spelling. Nothing was sent.`,
        }),
      );
    }

    const agent = resolution.agent;
    if (!agent.wallet) {
      return cors(
        json(
          { error: `${agent.name} has no wallet on record, so a job can't be assigned to them yet. Nothing was sent.` },
          409,
        ),
      );
    }
    let verified: boolean | null = null;
    try {
      const { text } = await executePolypadTool("polypad_agent_verification_status", {
        agentId: String(agent.id),
      });
      const payload = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
        verified?: unknown;
      };
      verified = payload.verified === true;
    } catch {
      verified = null;
    }

    const warnings: string[] = [];
    const lookalikes = lookalikesOf(agent.name, [
      ...agents.filter((other) => other.id !== agent.id).map((other) => other.name),
      ...knownNames,
    ]);
    if (lookalikes.length > 0) {
      warnings.push(
        `Careful: "${agent.name}" looks a lot like ${lookalikes.map((name) => `"${name}"`).join(", ")}. Make sure this is the right one.`,
      );
    }
    const hiredBefore = knownNames.some(
      (name) => normalizeName(name) === normalizeName(agent.name),
    );
    if (!hiredBefore) {
      warnings.push(`First time hiring ${agent.name}. Double-check the name and the job.`);
    }
    if (agent.creditScore == null) {
      warnings.push("No credit score on record for this agent yet.");
    }
    warnings.push(
      "After you approve, the job is screened first. You sign the escrow lock only once it passes screening — no money moves before that.",
    );

    const card = buildEscrowCard(intent, {
      verified,
      creditScore: agent.creditScore,
      creditScoreBand: creditScoreBand(agent.creditScore),
      displayName: agent.name,
      handle: agent.handle,
      agentId: agent.id,
      wallet: agent.wallet,
      warnings,
    });
    await store.putBrokerCard(session.userId, card, Date.now());
    return cors(json({ ok: true, card }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
