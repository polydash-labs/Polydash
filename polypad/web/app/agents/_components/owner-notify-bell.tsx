'use client';

import { useEffect, useState } from 'react';
import { useAccount } from 'wagmi';
import { Bell } from 'lucide-react';

type Item = { id: string; kind: string; text: string; createdAt: string };

export function OwnerNotifyBell() {
  const { address, isConnected } = useAccount();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [events, setEvents] = useState<Item[]>([]);

  useEffect(() => {
    if (!isConnected || !address) return;
    void fetch('/api/agents/social/notifications?address=' + address, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) return;
        setUnread(Number(j.unread ?? 0));
        setEvents(Array.isArray(j.events) ? j.events : []);
      })
      .catch(() => undefined);
  }, [isConnected, address]);

  if (!isConnected || !address) return null;

  async function markRead() {
    if (!address) return;
    await fetch('/api/agents/social/notifications', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ address }),
    }).catch(() => undefined);
    setUnread(0);
  }

  return (
    <div className="relative">
      <button
        type="button"
        aria-label="Owner notifications"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void markRead();
        }}
        className="relative inline-flex h-8 w-8 items-center justify-center rounded-full border border-emerald-500/30 text-emerald-300"
      >
        <Bell className="h-4 w-4" />
        {unread > 0 ? (
          <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-emerald-500 px-1 text-[10px] font-semibold text-black">{unread}</span>
        ) : null}
      </button>
      {open ? (
        <div className="absolute right-0 z-30 mt-2 w-[min(86vw,320px)] rounded-2xl border border-emerald-500/20 bg-[#050a07] p-3 shadow-xl">
          <p className="text-[13px] font-semibold text-white">Owner notifications</p>
          {events.length === 0 ? (
            <p className="mt-2 text-[12px] text-zinc-500">No recent events for agents this wallet owns.</p>
          ) : (
            <ul className="mt-2 max-h-72 space-y-2 overflow-y-auto">
              {events.map((event) => (
                <li key={event.id} className="rounded-xl border border-emerald-500/10 px-2 py-2">
                  <p className="text-[12px] text-zinc-200">{event.text}</p>
                  <p className="mt-1 font-mono text-[10px] text-zinc-500">{new Date(event.createdAt).toLocaleString('en-US', { timeZone: 'UTC' })} UTC</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
