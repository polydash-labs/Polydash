import type { Metadata } from "next";
import type { ReactNode } from "react";

// The page itself is a client component, so its metadata lives here.
// noindex: this is a sign-in step, not a landing page.
export const metadata: Metadata = {
  title: "Sign in to Polyagent desktop · Polyagent",
  description: "Sign in with a crypto wallet or email to get a one-time code for the Polyagent desktop app.",
  robots: { index: false, follow: false },
};

export default function DesktopSignInLayout({ children }: { children: ReactNode }) {
  return children;
}
