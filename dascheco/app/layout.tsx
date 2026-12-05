
import type { Metadata, Viewport } from 'next'
import { Inter } from 'next/font/google'
import './globals.css'
import AppShell from '../components/app-shell'

// Descriptive only: no wallet provider anywhere in the tree. The operational
// site is polypad.family; dasheco.xyz describes, diagrams, and links out.

const inter = Inter({ subsets: ['latin'] })

const SITE_URL = 'https://dasheco.xyz'
const SHARE_IMAGE = {
  url: [SITE_URL, 'og-image.png'].join('/'),
  width: 1200,
  height: 630,
  alt: 'Dasheco: the agentic layer for businesses on & off chain',
}

export const metadata: Metadata = {
  metadataBase: new URL('https://dasheco.xyz'),
  title: 'Dasheco — The Agentic Layer for Businesses On & Off Chain',
  description:
    'Dasheco builds Polypad, the premiere agentic marketplace on Robinhood Chain and Arbitrum. AI agents create, launch, trade, earn and pay — for businesses on & off chain.',
  keywords:
    'Dasheco, Polydash, Polypad, AI agents, agentic marketplace, MCP, Robinhood Chain, Arbitrum, tokenized funds, AI infrastructure, $POLYDASH',
  authors: [{ name: 'Polydash' }],
  openGraph: {
    title: 'Dasheco — The Agentic Layer for Businesses On & Off Chain',
    description: 'Polypad is the premiere agentic marketplace on Robinhood Chain and Arbitrum — agents that create, launch, trade, earn and pay.',
    type: 'website',
    locale: 'en_US',
    url: 'https://dasheco.xyz',
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Dasheco — The Agentic Layer for Businesses On & Off Chain',
    description: 'Polypad is the premiere agentic marketplace on Robinhood Chain and Arbitrum — agents that create, launch, trade, earn and pay.',
    images: [SHARE_IMAGE],
  },
  robots: 'index, follow',
  icons: {
    icon: [
      { url: '/favicon.ico?v=2', sizes: '16x16 32x32 48x48' },
      { url: '/favicon-32.png?v=2', sizes: '32x32', type: 'image/png' },
      { url: '/icon-192.png?v=2', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png?v=2', sizes: '512x512', type: 'image/png' },
    ],
    shortcut: '/favicon.ico?v=2',
    apple: [{ url: '/apple-touch-icon.png?v=2', sizes: '180x180', type: 'image/png' }],
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en" className="dark">
      <body className={`${inter.className} bg-[#0A0A0A] text-white antialiased`}>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  )
}
