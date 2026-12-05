'use client'

import SiteNav from './polydash/site-nav'

// Whole site uses the dark Polypad-style theme.
// Dasheco is descriptive only — the header always shows the Polypad App
// button to the operational site; nothing here connects a wallet.
export default function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SiteNav light={false} />
      <div className="min-h-screen pt-14 bg-[#0A0A0A]">
        {children}
      </div>
    </>
  )
}
