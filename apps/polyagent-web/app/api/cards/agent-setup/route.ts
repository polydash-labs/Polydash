import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import {
  buildAgentRegisteredCard,
  buildAgentSetupCard,
  nameStatus,
  parseAgentSetupIntent,
  validateAgentSetup,
  type AgentSetupDetails,
} from "@/lib/agent-setup";
import { parseBrokerCard } from "@/lib/broker-cards";
import { fetchAgentDirectory, normalizeName } from "@/lib/broker-directory";
import { json, readJson, requireSession } from "@/lib/credits/http";

export const runtime = "nodejs";

/**
 * POST /api/cards/agent-setup — the Agent setup card.
 *
 * { text } or { details } builds a server-authored setup card: the
 * name is checked against the live Polypad agent directory here,
 * never guessed. Registration itself finishes on
 * polypad.family/agents/create, signed by the user's own wallet
 * (there is no register prepare tool in the Polypad MCP, and
 * Polyagent never registers anything for the user).
 *
 * { action: "check", card } looks the card's name up in the live
 * directory after the user registers; only a real directory row
 * turns it into the confirmation card with the agent id.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as {
      text?: unknown;
      details?: Partial<AgentSetupDetails>;
      action?: unknown;
      card?: unknown;
    } | null;

    const agents = await fetchAgentDirectory().catch(() => null);

    if (body?.action === "check") {
      const card = parseBrokerCard(body.card);
      if (!card || card.type !== "agent_setup") {
        return cors(json({ error: "That setup card couldn't be read. Ask me to set up the agent again." }, 400));
      }
      const name = card.fields.agent_name ?? "";
      if (!agents) {
        return cors(
          json({ error: "Couldn't check the Polypad directory right now. Try again in a minute." }, 502),
        );
      }
      const found = agents.find((agent) => normalizeName(agent.name) === normalizeName(name));
      if (!found) {
        return cors(
          json({
            ok: true,
            card,
            message: `"${name}" isn't in the Polypad directory yet. Finish registering on Polypad, then tap Check registration again.`,
          }),
        );
      }
      const done = buildAgentRegisteredCard(card, found);
      await store.putBrokerCard(session.userId, done, Date.now());
      return cors(json({ ok: true, card: done }));
    }

    const intent = typeof body?.text === "string" ? parseAgentSetupIntent(body.text) : null;
    const details: AgentSetupDetails = {
      name: typeof body?.details?.name === "string" ? body.details.name : (intent?.name ?? ""),
      does: typeof body?.details?.does === "string" ? body.details.does : (intent?.does ?? ""),
      rateUsd:
        typeof body?.details?.rateUsd === "string" ? body.details.rateUsd : (intent?.rateUsd ?? ""),
    };
    if (!intent && !body?.details) {
      return cors(json({ error: "Say it like: Set up an agent named Scout that researches tokens" }, 400));
    }
    // A bare "set up an agent" still gets a card — the fields are
    // editable on the card, so missing details are filled in there,
    // not interrogated in chat. Provided details must be valid.
    if (details.name.trim() || details.does.trim() || details.rateUsd.trim()) {
      const problem = validateAgentSetup({ ...details, name: details.name.trim() || "Agent" });
      if (problem && details.name.trim()) return cors(json({ error: problem }, 400));
      if (problem && !details.name.trim() && (details.does.trim() || details.rateUsd.trim())) {
        return cors(json({ error: problem }, 400));
      }
    }
    const card = buildAgentSetupCard(details, nameStatus(details.name, agents));
    await store.putBrokerCard(session.userId, card, Date.now());
    return cors(json({ ok: true, card }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
