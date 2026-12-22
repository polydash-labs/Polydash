import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Page not found · Polyagent",
  description: "Nothing on polyagent.cloud lives at this address.",
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return (
    <main className="prose">
      <h1>That page is not here.</h1>
      <p>Nothing on polyagent.cloud lives at this address.</p>
      <p><a href="/">Back to the download page</a></p>
      <p><a href="/chat">Open hosted chat</a></p>
      <p><a href="/credits/pay">Top up Poly credits</a></p>
      <p><a href="/pricing">See pricing</a></p>
    </main>
  );
}
