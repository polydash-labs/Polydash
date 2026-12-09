/**
 * Email delivery of routine results.
 *
 * A routine with emailResults on gets its done/draft result emailed
 * after the run, to the account's verified email address and nowhere
 * else. The address comes from the account record itself
 * (store.getUserById) — the address the user proved by signing in
 * with a magic-link code, Privy, or a verified GitHub email — never
 * from the routine, the prompt, or any client-sent field. A
 * wallet-only account has no email, so nothing is sent.
 *
 * Email is best-effort and never fails a run: the run is already
 * stored in the inbox when this is called, and every outcome is
 * reported back as a plain-language suffix for the run note.
 */
import { sendEmail } from "../account.ts";
import type { AccountStore } from "../account-store.ts";
import { dollars, type RoutineRecord, type RoutineRunRecord } from "../routines.ts";

/** Plain-text body: the result first, then what it cost and where to read it. */
export function routineResultEmailBody(routine: RoutineRecord, run: RoutineRunRecord): string {
  const lines = [
    `Your Polyagent routine "${routine.name}" ran.`,
    "",
  ];
  if (run.status === "draft") {
    lines.push("This result is a draft — it asks for an approval-class action, so nothing was done. Open Polyagent chat to approve it.");
    lines.push("");
  }
  lines.push(run.resultText ?? "(No result text.)");
  lines.push("");
  lines.push(`Cost ${dollars(run.costCents)}.`);
  if (run.balanceAfterCents !== null) lines.push(`Balance after: ${dollars(run.balanceAfterCents)}.`);
  lines.push("Read it in Polyagent: https://polyagent.cloud/routines");
  return lines.join("\n");
}

export function routineResultEmailSubject(routine: RoutineRecord, run: RoutineRunRecord): string {
  return run.status === "draft"
    ? `Polyagent routine: ${routine.name} (draft — needs your approval)`
    : `Polyagent routine: ${routine.name}`;
}

/**
 * Email one stored run's result, when the routine asked for it.
 * Returns the note suffix for the run: what happened with the email,
 * in plain words. Never throws.
 */
export async function deliverRoutineResultEmail(
  store: AccountStore,
  env: Record<string, string | undefined>,
  routine: RoutineRecord,
  run: RoutineRunRecord,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  if (!routine.emailResults) return "";
  if (run.status !== "done" && run.status !== "draft") return "";
  const user = await store.getUserById(routine.userId).catch(() => null);
  const email = user?.email ?? null;
  if (!email) {
    return " Email delivery is on, but this account has no verified email address, so no email was sent.";
  }
  try {
    await sendEmail(
      env,
      { to: email, subject: routineResultEmailSubject(routine, run), text: routineResultEmailBody(routine, run) },
      fetchImpl,
    );
    return ` Emailed to ${email}.`;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Email delivery failed.";
    return ` The email could not be sent (${message}) — the result is still in your routines inbox.`;
  }
}
