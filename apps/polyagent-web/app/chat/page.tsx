import type { Metadata } from "next";
import ChatClient from "./chat-client";

export const metadata: Metadata = {
  title: "Hosted chat · Polyagent",
  description: "Chat with a hosted model on polyagent.cloud, paid for with Poly credits. Your conversations can sync to your account — encrypted on this device before upload — or stay in this browser only.",
  alternates: { canonical: "https://polyagent.cloud/chat" },
};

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
    <main className="prose">
      <h1>Hosted chat</h1>
      <p>
        Chat with a hosted model, paid for with Poly credits — no AI key of
        your own needed. Each reply shows what it cost. Your conversations
        are saved in this browser, and can sync to your account from the
        sidebar — encrypted on this device before upload, so the server
        can&rsquo;t read them. <a href="/routines">Routines</a> run on a schedule on
        the server and report back in their Inbox on the Routines page.
      </p>
      <ChatClient />
    </main>
  );
}
