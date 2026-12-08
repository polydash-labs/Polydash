import type { Metadata } from "next";
import RoutinesClient from "./routines-client";

export const metadata: Metadata = {
  title: "Routines · Polyagent",
  description: "Scheduled routines that run on the server and report back here — the hosted version of the desktop app's routines.",
  alternates: { canonical: "https://polyagent.cloud/routines" },
};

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
        Routines run on a schedule, on the server — even when the desktop app
        is closed — and report back here. Each run is a hosted chat turn
        that costs Poly credits, like a reply in chat. A routine can never
        spend, sign, post, or send anything by itself: if what it was asked
        to do needs approval, you get a draft to approve in chat instead.
      </p>
      <RoutinesClient />
    </main>
  );
}
