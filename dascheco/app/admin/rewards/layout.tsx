import type { Metadata } from 'next'

export const metadata: Metadata = {
  title: 'Rewards Admin - Polydash',
  robots: { index: false, follow: false },
}

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-[#F7F9F8] text-black">{children}</div>
}
