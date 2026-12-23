// Mobile back button for subpages (simplicity pass, Dec 23, 2026).
// Shown only at or below the 800px breakpoint (globals.css), never on
// the homepage or /chat (chat is a top-level tab screen). Goes back in
// history when there is somewhere to go back to, else home — so a
// deep link opened cold still lands somewhere sensible.
"use client";

import { usePathname } from "next/navigation";

export function MobileBack() {
  const pathname = usePathname() ?? "";
  if (pathname === "/" || pathname === "/chat" || pathname.startsWith("/chat/")) {
    return null;
  }
  return (
    <button
      type="button"
      className="mobile-back"
      aria-label="Go back"
      onClick={() => {
        if (window.history.length > 1) window.history.back();
        else window.location.href = "/";
      }}
    >
      <span aria-hidden="true">‹</span> Back
    </button>
  );
}
