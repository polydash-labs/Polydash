import type { Metadata } from 'next';
import { TrustShell } from '@/components/trust/trust-shell';
import { trustMetadata } from '@/lib/trust';
import { StatusContent } from './_components/status-content';

export const metadata: Metadata = trustMetadata({
  title: 'Status | Polypad',
  description: 'Live health of Polypad, Polyagent, the agent API, pay-per-call reports, Robinhood Chain, and the automation keeper — checked in your browser, right now.',
  path: '/status',
});

export default function StatusPage() {
  return (
    <TrustShell
      title="Status"
      intro={<>Live health of Polypad and Polyagent, checked in your browser right now. Best effort — no SLA yet.</>}
    >
      <StatusContent />
    </TrustShell>
  );
}
