import { cors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import { handlePolypadToolBody } from "@/lib/polypad-tools";

export const runtime = "nodejs";

/**
 * POST /api/polypad/tools — one read-only Polypad call for a signed-in
 * hosted chat turn. See lib/polypad-tools.ts.
 *
 * The caller is the /chat page: the model asks for a read-only Polypad
 * tool, the page posts { tool, arguments } here with the Polyagent
 * session, and the server makes the MCP call and returns the text.
 * Approval-class tools (prepare_*, pay, stake, claim, escrow-create)
 * are refused here — on a hosted turn they become a draft the model
 * writes, never a call. A session is required first, so an anonymous
 * caller cannot use this server as a free MCP proxy.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = await readJson(request);
    const result = await handlePolypadToolBody(body, fetch);
    if (!result.ok) return cors(json({ error: result.error }, result.status));
    // Log the call (free — tool calls are not charged) so the user's
    // API usage shows it. Logging never breaks the tool call: a
    // failed write is swallowed, and only successful calls are logged —
    // a refused or failed tool is not a call.
    try {
      await store.recordHostedToolCall(session.userId, result.tool, Date.now());
    } catch {
      // Ignore: the tool already ran and the user already has the
      // answer; a missing log row is not worth failing the turn over.
    }
    // Broker cards are stored server-side before they can be approved
    // or signed (Phase 3) — signing reads amounts from the stored
    // copy, never from the client.
    if (result.card) {
      try {
        await store.putBrokerCard(session.userId, result.card, Date.now());
      } catch {
        // The card still renders; it just cannot be signed until
        // re-asked (the sign route says so plainly).
      }
    }
    return cors(json({ ok: true, tool: result.tool, result: result.result, summary: result.summary, card: result.card }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
