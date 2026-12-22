import ChatClient from "./chat-client";
import { pageMetadata } from "@/lib/page-metadata";

export const metadata = pageMetadata(
  "Hosted chat · Polyagent",
  "Chat with a hosted model, paid in Poly credits — every reply shows its cost. Chats save here, or sync across devices locked with your passphrase.",
  "/chat",
);

/**
 * Hosted web chat. The backend (POST /api/credits/chat/stream) already
 * existed; this is its first UI. Sign-in reuses the Privy panel from the
 * top-up page and the same "polyagent:session" token in localStorage.
 * Conversations live in this browser, and can sync to the account
 * through the encrypted sync endpoints (POST /api/sync/push, GET
 * /api/sync/pull) — the passphrase never leaves the device and the
 * server only stores ciphertext. Without sync, the page says so.
 */
export default function ChatPage() {
  return (
    <main className="prose chat-page">
      <h1>Hosted chat</h1>
      <p>
        Chat with a hosted model, paid in Poly credits — every reply shows
        its cost, no AI key needed. Chats save in this browser; turn on
        sync with a passphrase to carry them across devices, locked so
        only you can read them (forget the passphrase and synced chats
        can&rsquo;t be read back). <a href="/routines">Routines</a> run on
        schedule and report to their inbox.
      </p>
      <ChatClient />
    </main>
  );
}
