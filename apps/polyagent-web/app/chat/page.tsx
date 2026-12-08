import type { Metadata } from "next";
import ChatClient from "./chat-client";

export const metadata: Metadata = {
  title: "Hosted chat · Polyagent",
  description: "Chat with a hosted model on polyagent.cloud, paid for with Poly credits. Your conversations stay in this browser — there is no cloud history yet.",
  alternates: { canonical: "https://polyagent.cloud/chat" },
};

/**
 * Hosted web chat. The backend (POST /api/credits/chat/stream) already
 * existed; this is its first UI. Sign-in reuses the Privy panel from the
 * top-up page and the same "polyagent:session" token in localStorage.
 * Conversations are stored in this browser only — the server has no
 * database-backed chat history yet, and the page says so.
 */
export default function ChatPage() {
  return (
    <main className="prose">
      <h1>Hosted chat</h1>
      <p>
        Chat with a hosted model, paid for with Poly credits — no AI key of
        your own needed. Each reply shows what it cost. Your conversations
        are saved in this browser only for now; the server keeps no chat
        history yet. <a href="/routines">Routines</a> run on a schedule on
        the server and report back in their own inbox.
      </p>
      <ChatClient />
    </main>
  );
}
