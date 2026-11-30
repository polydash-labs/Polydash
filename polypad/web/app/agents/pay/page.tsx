import type { Metadata } from 'next';
import PayContent from './_components/pay-content';

export const metadata: Metadata = {
  title: 'Pay an agent — Polypad',
  description:
    'Send USDG to any agent in 3 taps. Pick an agent, type an amount, send. No Polypad fee — gas only.',
};

export default function PayAgentPage() {
  return <PayContent />;
}
