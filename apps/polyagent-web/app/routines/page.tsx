import RoutinesClient from "./routines-client";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Routines · Poly",
  "Scheduled routines that run on the server and report back here — the hosted version of the desktop app's routines.",
  "/routines",
);

/**
 * Hosted routines inbox. The desktop app's routines only run while the
 * app is open; these run on the server (Vercel Cron → /api/routines/run)
 * and their results land here. A routine is a plain-language schedule
 * plus a prompt, run as a metered text-only chat turn — it can never
 * spend, sign, post, or send anything on its own. Anything that would
 * need approval comes back as a draft to approve in chat instead.
 */
export default function RoutinesPage() {
  return (
    <main className="prose">
      <h1>Routines</h1>
      <p>
        A routine is a job you give Poly once, in plain words, and it
        does it again on a schedule — every few minutes, every day, every
        hour, every week, or when an event fires (webhook, GitHub, Gmail,
        wallet inflow, price, DLMM range, fund mint/redeem, escrow status).
        The server checks every minute. It runs on the server, even when the app is closed, and the
        result lands in the inbox below. For example, a morning check-in:
        “Every day at 8:00 AM, send me a short briefing on the latest
        Poly news and anything I need to decide today.”
      </p>
      <h2>How it works</h2>
      <p>
        1. Sign in and write what the routine should do. 2. Pick when it
        runs. 3. Read the result here — or tick “Email me the result” and
        it also goes to your account&rsquo;s verified email address (only
        that address, never any other; a wallet-only account has no
        verified email, so nothing is emailed). The server checks once an
        hour, so a routine runs within the hour after its set time. Press
        “Run now” on a routine to see a result right away.
      </p>
      <h2>What it costs</h2>
      <p>
        Each run costs Poly credits, the same way a reply in chat does —
        there is no fixed price, and the exact cost is shown with every
        result in the inbox. A routine with Research on also searches the
        web and looks things up, so it costs a little more. If your
        balance is empty, the routine simply skips that run and says so —
        it never runs up a bill.
      </p>
      <p>
        A routine can never spend, sign, post, or send anything by itself:
        if what it was asked to do needs approval, you get a draft to
        approve in chat instead. If a routine keeps failing, it pauses
        itself and tells you here.
      </p>
      <RoutinesClient />
    </main>
  );
}
