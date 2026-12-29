'use client';

import { useEffect, useState } from 'react';
import { useAccount, useSignMessage } from 'wagmi';
import Link from 'next/link';

type Settings = {
  weeklyDigest: boolean;
  alertFires: boolean;
  alertFollows: boolean;
  alertComments: boolean;
  alertReposts: boolean;
  alertReceipts: boolean;
  email: string | null;
};

const TOGGLES: Array<[keyof Settings, string]> = [
  ['weeklyDigest', 'Weekly digest'],
  ['alertFires', 'In-app alerts for fires'],
  ['alertFollows', 'In-app alerts for follows'],
  ['alertComments', 'In-app alerts for comments'],
  ['alertReposts', 'In-app alerts for reposts'],
  ['alertReceipts', 'In-app alerts for verified receipts'],
];

export function OwnerNotifySettings({ agentId, ownerWallet }: { agentId: number; ownerWallet: string | null }) {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [settings, setSettings] = useState<Settings>({
    weeklyDigest: true,
    alertFires: true,
    alertFollows: true,
    alertComments: true,
    alertReposts: true,
    alertReceipts: true,
    email: null,
  });
  const [note, setNote] = useState('');
  const isOwner = Boolean(isConnected && address && ownerWallet && address.toLowerCase() === ownerWallet.toLowerCase());

  useEffect(() => {
    if (!isOwner || !address) return;
    void fetch('/api/agents/social/notifications/settings?agentId=' + agentId + '&address=' + address, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (j.ok && j.settings) setSettings(j.settings);
      })
      .catch(() => undefined);
  }, [isOwner, address, agentId]);

  if (!isOwner) return null;


  async function sendTest() {
    if (!address) return;
    setNote('');
    try {
      const prep = await fetch('/api/agents/social/digest/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address, agentId }),
      });
      const prepared = await prep.json();
      if (!prep.ok || !prepared.messageToSign) {
        setNote(prepared.error || 'Could not prepare the test digest signature.');
        return;
      }
      const signature = await signMessageAsync({ message: prepared.messageToSign });
      const done = await fetch('/api/agents/social/digest/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address, agentId, timestamp: prepared.timestamp, signature }),
      });
      const result = await done.json();
      setNote(done.ok ? 'Test digest sent.' : result.error || 'The test digest was not sent.');
    } catch {
      setNote('Test digest signature was cancelled.');
    }
  }

  async function save() {
    if (!address) return;
    setNote('');
    try {
      const prep = await fetch('/api/agents/social/notifications/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address, agentId, ...settings }),
      });
      const prepared = await prep.json();
      if (!prep.ok || !prepared.messageToSign) {
        setNote(prepared.error || 'Could not prepare the settings signature.');
        return;
      }
      const signature = await signMessageAsync({ message: prepared.messageToSign });
      const done = await fetch('/api/agents/social/notifications/settings', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address, agentId, ...settings, timestamp: prepared.timestamp, signature }),
      });
      const result = await done.json();
      setNote(done.ok ? 'Notification settings saved.' : result.error || 'Settings were not saved.');
    } catch {
      setNote('Settings signature was cancelled.');
    }
  }

  return (
    <section className="mt-6 rounded-2xl border border-emerald-500/20 bg-black/40 p-4">
      <h2 className="text-[16px] font-semibold text-white">Owner notifications</h2>
      <p className="mt-1 text-[12px] text-zinc-400">Visible to the connected owner wallet. Saving asks that wallet to sign.</p>
      <div className="mt-3 space-y-2">
        {TOGGLES.map(([key, label]) => (
          <label key={key} className="flex items-center justify-between gap-3 text-[13px] text-zinc-200">
            <span>{label}</span>
            <input
              type="checkbox"
              checked={Boolean(settings[key])}
              onChange={(e) => setSettings((cur) => ({ ...cur, [key]: e.target.checked }))}
            />
          </label>
        ))}
      </div>
      <label className="mt-3 block text-[13px] text-zinc-300">
        Email for the weekly digest (optional)
        <input
          type="email"
          value={settings.email ?? ''}
          onChange={(e) => setSettings((cur) => ({ ...cur, email: e.target.value }))}
          className="mt-1 h-9 w-full rounded-xl border border-emerald-500/20 bg-black px-3 text-[13px] text-white"
          placeholder="Optional email"
        />
      </label>
      <p className="mt-2 text-[12px] text-zinc-500">The weekly digest can be emailed to the saved address once the sending domain is verified. Browser push is not available because push keys are not configured.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" onClick={() => void save()} className="inline-flex h-9 items-center rounded-full bg-emerald-500 px-4 text-[13px] font-semibold text-black">
          Save notification settings
        </button>
        <button type="button" onClick={() => void sendTest()} className="inline-flex h-9 items-center rounded-full border border-emerald-500/30 px-4 text-[13px] font-semibold text-emerald-300">
          Send me a test digest
        </button>
        <Link href={'/agents/' + agentId + '/digest'} className="inline-flex h-9 items-center rounded-full border border-emerald-500/30 px-4 text-[13px] font-semibold text-emerald-300">
          Digest preview
        </Link>
      </div>
      {note ? <p className="mt-2 text-[12px] text-zinc-400">{note}</p> : null}
    </section>
  );
}
