import { moneyIntentBlockReason } from "@/lib/injection-guard";
import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { buildPayCard, parsePayIntent } from "@/lib/broker-cards";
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
 * POST /api/cards/pay — build a server-authored Pay card from a plain
 * "Pay <name> $<amount>" request (Phase 2: handles & contacts).
 *
 * The recipient name resolves against the live Polypad agent
 * directory (polypad.family/api/agents/scores — registered agents
 * with their on-chain Agent Credit Scores). Exact name, @handle, or
 * agent id resolves; a partial/ambiguous/unknown name returns
 * `needsChoice` with candidates for the picker — the server never
 * guesses who gets paid. The card carries the real credit score
 * (null = honestly unknown), live Verified status, a lookalike
 * warning when the name is close to a different known agent/contact,
 * and a first-payment warning when the client has never paid them
 * (`knownNames` = the user's recents + saved contacts, names only).
 * Nothing is sent; approval is a separate tap, then the user's
 * wallet signs (Phase 3). The card is stored server-side under the
 * account before it can be approved or signed.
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
    const intent = typeof body?.text === "string" ? parsePayIntent(body.text) : null;
    if (!intent) return cors(json({ error: "Say it like: Pay Pilot Agent $25" }, 400));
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

    // A picker tap sends the chosen agent id — still resolved against
    // the live directory, never trusted from the client.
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
          note: intent.note,
          candidates,
          message:
            candidates.length > 0
              ? resolution.kind === "ambiguous"
                ? `More than one agent could match "${intent.recipientName}" — pick exactly who gets paid.`
                : `I couldn't find "${intent.recipientName}". Did you mean one of these? Check the name carefully — lookalike names are a common scam.`
              : `I couldn't find an agent called "${intent.recipientName}". Check the spelling, or pick from the agent list. Nothing was sent.`,
        }),
      );
    }

    const agent = resolution.agent;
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
        `Careful: "${agent.name}" looks a lot like ${lookalikes.map((name) => `"${name}"`).join(", ")}. Make sure this is the right one — payments can't be undone.`,
      );
    }
    const paidBefore = knownNames.some(
      (name) => normalizeName(name) === normalizeName(agent.name),
    );
    if (!paidBefore) {
      warnings.push(
        `First time paying ${agent.name}. Double-check the name — payments can't be undone.`,
      );
    }
    if (agent.creditScore == null) {
      warnings.push("No credit score on record for this agent yet.");
    }

    const card = buildPayCard(intent, {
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
