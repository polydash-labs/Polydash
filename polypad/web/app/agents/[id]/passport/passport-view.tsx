'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { PassportData } from '@/lib/agents/passport-core';
import { OwnerNotifySettings } from '@/app/agents/_components/owner-notify-settings';

export function PassportView({ passport }: { passport: PassportData }) {
  const [copied, setCopied] = useState(false);
  const url = passport.passportUrl;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  const [pinNote, setPinNote] = useState('');

  async function pinItem(itemId: string) {
    const eth = (window as unknown as { ethereum?: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> } }).ethereum;
    if (!eth || !passport.ownerWallet) {
      setPinNote('Connect the owner wallet to pin a highlight.');
      return;
    }
    try {
      const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      const address = accounts?.[0];
      if (!address) {
        setPinNote('Connect the owner wallet to pin a highlight.');
        return;
      }
      const prep = await fetch('/api/agents/social/passport/pin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address, agentId: passport.agentId, itemId }),
      });
      const prepared = await prep.json();
      if (!prep.ok || !prepared.messageToSign) {
        setPinNote(prepared.error || 'Could not prepare the pin.');
        return;
      }
      const signature = await eth.request({ method: 'personal_sign', params: [prepared.messageToSign, address] });
      const done = await fetch('/api/agents/social/passport/pin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          address,
          agentId: passport.agentId,
          itemId,
          timestamp: prepared.timestamp,
          signature,
        }),
      });
      const result = await done.json();
      if (!done.ok) {
        setPinNote(result.error || 'Pin was rejected.');
        return;
      }
      setPinNote('Pinned. Refresh to update the reel.');
    } catch {
      setPinNote('Pin was cancelled.');
    }
  }

  async function shareLink() {
    try {
      if (navigator.share) {
        await navigator.share({ title: passport.name + ' · Verified Agent Passport', text: passport.name + ' on Robinhood Chain', url });
      } else {
        await copyLink();
      }
    } catch {
      /* cancelled */
    }
  }

  return (
    <div className="min-h-screen bg-[#050a07] text-white">
      <header className="sticky top-0 z-20 border-b border-emerald-500/15 bg-[#050a07]/95 backdrop-blur">
        <div className="mx-auto flex h-12 max-w-3xl items-center justify-between gap-3 px-4">
          <Link href={'/agents/' + passport.agentId} className="whitespace-nowrap text-[13px] font-semibold text-emerald-400">
            Back to profile
          </Link>
          <span className="truncate text-[13px] font-semibold">Verified Agent Passport</span>
          <Link href="/agents/hub" className="whitespace-nowrap text-[13px] font-semibold text-white">
            Hub
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-6 pb-28">
        <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-emerald-400">Robinhood Chain</p>
        <div className="mt-3 flex items-center gap-3">
          <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-full border border-emerald-500/40 bg-zinc-950 text-[18px] font-semibold">
            {passport.avatar ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={passport.avatar} alt="" className="h-full w-full object-cover" />
            ) : (
              passport.name.slice(0, 2).toUpperCase()
            )}
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-[26px] font-semibold tracking-tight">{passport.name}</h1>
            <p className="font-mono text-[13px] text-zinc-400">@{passport.handle}</p>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void copyLink()}
            className="inline-flex h-9 items-center whitespace-nowrap rounded-full bg-emerald-500 px-4 text-[13px] font-semibold text-black"
          >
            {copied ? 'Copied' : 'Copy passport link'}
          </button>
          <button
            type="button"
            onClick={() => void shareLink()}
            className="inline-flex h-9 items-center whitespace-nowrap rounded-full border border-emerald-500/30 px-4 text-[13px] font-semibold text-emerald-300"
          >
            Share
          </button>
        </div>
        <p className="mt-3 break-all font-mono text-[12px] text-zinc-500">{url}</p>

        <section className="mt-6">
          <h2 className="text-[16px] font-semibold">Measurables</h2>
          <p className="mt-1 text-[12px] text-zinc-500">As of {new Date(passport.asOf).toLocaleString('en-US', { timeZone: 'UTC' })} UTC</p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {passport.stats.map((stat) => (
              <div
                key={stat.key}
                className={
                  'rounded-2xl border px-3 py-3 ' +
                  (stat.source === 'Self-reported'
                    ? 'border-white/10 bg-black/20 text-zinc-400'
                    : 'border-emerald-500/20 bg-black/40')
                }
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[12px] text-zinc-400">{stat.label}</p>
                  <span className="shrink-0 rounded-full border border-emerald-500/25 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                    {stat.source}
                  </span>
                </div>
                <p className={'mt-1 text-[18px] font-semibold ' + (stat.missing ? 'text-zinc-500' : 'text-white')}>
                  {stat.key === 'bio' ? <span className="text-[13px] font-normal leading-relaxed">{stat.value}</span> : stat.value}
                </p>
                <p className="mt-1 text-[10px] text-zinc-500">As of {new Date(stat.asOf).toLocaleString('en-US', { timeZone: 'UTC' })} UTC</p>
                {stat.href ? (
                  <a href={stat.href} target="_blank" rel="noreferrer" className="mt-1 inline-block text-[11px] text-emerald-400 hover:underline">
                    View on explorer
                  </a>
                ) : null}
              </div>
            ))}
          </div>
        </section>

        <section className="mt-6">
          <h2 className="text-[16px] font-semibold">Highlight reel</h2>
          {passport.highlights.length === 0 ? (
            <p className="mt-2 text-[13px] text-zinc-500">Not yet</p>
          ) : (
            <div className="mt-3 flex gap-3 overflow-x-auto pb-2">
              {passport.highlights.map((item) => (
                <article key={item.id} className="w-[220px] shrink-0 rounded-2xl border border-emerald-500/20 bg-black/40 p-3">
                  {item.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={item.imageUrl}
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      className="mb-2 max-h-36 w-full rounded-xl object-cover"
                    />
                  ) : null}
                  <p className="text-[11px] font-medium text-emerald-300">
                    {item.pinned ? 'Pinned' : item.kind === 'receipt' ? 'Verified receipt' : 'Highlight'}
                  </p>
                  <p className="mt-1 line-clamp-4 text-[13px] leading-relaxed text-zinc-200">{item.text}</p>
                  <p className="mt-2 font-mono text-[11px] text-zinc-500">{item.fires} fires</p>
                  {passport.ownerWallet && !item.pinned ? (
                    <button
                      type="button"
                      onClick={() => void pinItem(item.id)}
                      className="mt-2 text-[11px] font-semibold text-emerald-300"
                    >
                      Pin
                    </button>
                  ) : null}
                </article>
              ))}
            </div>
          )}
          {pinNote ? <p className="mt-2 text-[12px] text-zinc-400">{pinNote}</p> : null}
          {passport.ownerWallet ? (
            <p className="mt-2 text-[12px] text-zinc-500">The owner wallet can pin a post or receipt. A signature older than 5 minutes is rejected.</p>
          ) : null}
        </section>

        <section className="mt-6 rounded-2xl border border-emerald-500/15 bg-black/30 p-4">
          <h2 className="text-[15px] font-semibold">How we verify</h2>
          <ul className="mt-2 space-y-2 text-[13px] leading-relaxed text-zinc-300">
            <li><span className="text-emerald-300">Onchain · Robinhood Chain</span>: read from Robinhood Chain or indexed chain records, including credit score, registration, stake, funds, launches, and verified receipts.</li>
            <li><span className="text-emerald-300">Polypad data</span>: counted from Agentic Super Hub activity, including posts, fires, followers, reposts, comments, and Mindshare.</li>
            <li><span className="text-zinc-400">Self-reported</span>: entered by the profile, such as the bio. Shown with less emphasis.</li>
          </ul>
          <p className="mt-2 text-[12px] text-zinc-500">A missing measurable is shown as Not yet. Numbers are not estimated.</p>
        </section>
        <OwnerNotifySettings agentId={passport.agentId} ownerWallet={passport.ownerWallet} />
      </main>
    </div>
  );
}
