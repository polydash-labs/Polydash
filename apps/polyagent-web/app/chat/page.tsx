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
        your own needed. Each reply shows what it cost.
      </p>
      <p>
        <strong>Polyagent remembers your chats.</strong> They are saved in
        this browser, so they are here when you come back. If you want them
        on your other devices too, turn on sync in the sidebar: you pick a
        passphrase, your chats are locked with it on this device before
        they are uploaded, and only that passphrase can unlock them — the
        server stores the locked copy and can&rsquo;t read it. The same
        passphrase works in the desktop app. Keep it safe: if you forget
        it, the synced chats can&rsquo;t be read back. Pictures Polyagent
        makes for you stay on the device that made them.
      </p>
      <p>
        Want Polyagent to check in on its own — like a morning briefing?{" "}
        <a href="/routines">Routines</a> run on a schedule on the server,
        even when the app is closed, and report back in their own inbox.
      </p>
      <ChatClient />
    </main>
  );
}
