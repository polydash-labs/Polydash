import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { buildPayCard, parsePayIntent } from "@/lib/broker-cards";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { executePolypadTool } from "@/lib/polypad-tools";

export const runtime = "nodejs";

/**
 * POST /api/cards/pay — build a server-authored Pay card from a plain
 * "Pay <name> $<amount>" request. Amount/note are the user's words;
 * Verified status is looked up live when the recipient is a numeric
 * agent id (name resolution is Phase 2 handles work, so named
 * recipients honestly show Verified unknown + the first-payment
 * warning). Nothing is sent; approval is a separate tap.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await readJson(request)) as { text?: unknown } | null;
    const intent = typeof body?.text === "string" ? parsePayIntent(body.text) : null;
    if (!intent) return cors(json({ error: "Say it like: Pay Pilot Agent $25" }, 400));

    let verified: boolean | null = null;
    let displayName: string | undefined;
    if (/^[0-9]+$/.test(intent.recipientName)) {
      try {
        const { text } = await executePolypadTool("polypad_agent_verification_status", {
          agentId: intent.recipientName,
        });
        const payload = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
          verified?: unknown;
          name?: unknown;
        };
        verified = payload.verified === true;
        if (typeof payload.name === "string" && payload.name) displayName = payload.name;
      } catch {
        verified = null;
      }
    }
    const card = buildPayCard(intent, { verified, creditScore: null, displayName });
    return cors(json({ ok: true, card }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
