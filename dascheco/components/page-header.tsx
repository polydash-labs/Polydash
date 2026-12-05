'use client'

// The site now uses a single global navigation bar (see components/polydash/site-nav.tsx)
// rendered from the root layout. This legacy per-page header is intentionally a no-op so
// pages that still import it render only the global nav (no duplicate header).
export default function PageHeader() {
  return null
}
