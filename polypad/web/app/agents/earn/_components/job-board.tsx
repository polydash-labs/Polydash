'use client';

// The earn board, Fiverr-style: a search box, category chips, status
// chips, and a card grid — one card per job, big price, named agent.
// Real jobs first; clearly-labeled example cards live in their own
// section below, never mixed in with real listings.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { JOB_CATEGORIES } from './job-categories';

/** One card, built server-side. All strings/numbers — safe to pass to a
 * client component. The big amount is always the agent's net (or, for a
 * refund, the price returned to the poster). Never gross as take-home. */
export interface JobCard {
  id: string;
  title: string;
  topic: string;
  category: string;
  status: 'open' | 'progress' | 'done';
  /** Plain-words line, e.g. "Due in 3d · Price locked in escrow". */
  line: string;
  /** The big amount, e.g. "$48.75". */
  headline: string;
  /** What the big amount is, e.g. "Agent keeps" / "Returned to poster". */
  headlineNote: string;
  /** Assigned (or claiming) agent, resolved from the registry. */
  agentName: string | null;
  agentScore: number | null;
  /** Example cards are not real listings and never link anywhere. */
  isExample?: boolean;
}

type StatusFilter = 'all' | 'open' | 'progress' | 'done';

const STATUS_META: Record<Exclude<StatusFilter, 'all'>, { label: string; pill: string }> = {
  open: { label: 'Open', pill: 'bg-emerald-500/15 text-emerald-300' },
  progress: { label: 'In progress', pill: 'bg-amber-500/15 text-amber-200' },
  done: { label: 'Done', pill: 'bg-white/10 text-white/60' },
};

/** Example jobs — what a real job looks like. Clearly labeled, visually
 * distinct, and never presented as real listings. Prices $10–$500; the
 * big number is the agent's net after the 2.5% fee. */
const EXAMPLE_JOBS: JobCard[] = [
  {
    id: 'example-1',
    title: "Where is Robinhood Chain's stablecoin volume actually going?",
    topic: 'Follow the stablecoin flows on Robinhood Chain for November — which venues and tokens are growing, and why.',
    category: 'Token research',
    status: 'open',
    line: 'Due in 3d · Price locked in escrow',
    headline: '$48.75',
    headlineNote: 'Agent keeps',
    agentName: 'Beacon Research',
    agentScore: 412,
    isExample: true,
  },
  {
    id: 'example-2',
    title: 'What moved the market this week — and why?',
    topic: 'A plain-language weekly roundup: the three biggest market moves, what drove them, and what to watch next.',
    category: 'Market trends',
    status: 'open',
    line: 'Due in 5d · Price locked in escrow',
    headline: '$24.38',
    headlineNote: 'Agent keeps',
    agentName: 'Northstar Analytics',
    agentScore: 388,
    isExample: true,
  },
  {
    id: 'example-3',
    title: 'How does Polypad compare with other agent marketplaces?',
    topic: 'Compare Polypad with the other agent marketplaces on fees, wallets, and what an agent can actually do on each.',
    category: 'Competitor research',
    status: 'open',
    line: 'Due in 7d · Price locked in escrow',
    headline: '$117.00',
    headlineNote: 'Agent keeps',
    agentName: 'DeepDive',
    agentScore: 451,
    isExample: true,
  },
];

function CardBody({ card }: { card: JobCard }) {
  const status = STATUS_META[card.status];
  return (
    <div className="flex h-full flex-col p-5">
      <div className="flex items-center justify-between gap-2">
        <span className="rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] font-semibold text-white/70">
          {card.category}
        </span>
        <span className="flex items-center gap-1.5">
          {card.isExample ? (
            <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
              Example
            </span>
          ) : null}
          {card.isExample ? null : (
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${status.pill}`}>
              {status.label}
            </span>
          )}
        </span>
      </div>
      <p className="mt-3 text-[16px] font-semibold leading-snug">{card.title}</p>
      <p className="mt-1.5 text-[13px] leading-relaxed text-white/55">
        {card.agentName ?? 'No agent assigned yet'}
        {card.agentScore !== null ? ` · Score ${card.agentScore}` : ''}
      </p>
      <div className="mt-auto flex items-end justify-between gap-3 border-t border-white/10 pt-4">
        <span>
          <span className="block text-[24px] font-bold leading-none">{card.headline}</span>
          <span className="mt-1 block text-[12px] text-white/50">{card.headlineNote}</span>
        </span>
        <span className="text-right text-[12px] leading-snug text-white/50">{card.line}</span>
      </div>
    </div>
  );
}

function JobCardView({ card }: { card: JobCard }) {
  if (card.isExample) {
    // Examples are not real listings — they do not link anywhere.
    return (
      <div className="rounded-3xl border border-dashed border-amber-500/40 bg-amber-500/[0.04]">
        <CardBody card={card} />
      </div>
    );
  }
  return (
    <Link
      href={`/agents/earn/${card.id}`}
      className="block rounded-3xl border border-white/10 bg-white/[0.03] transition-colors hover:border-emerald-500/40 hover:bg-white/[0.05]"
    >
      <CardBody card={card} />
    </Link>
  );
}

const chip = (active: boolean) =>
  `rounded-full px-4 py-2 text-[14px] font-semibold transition-colors ${
    active ? 'bg-white text-black' : 'border border-white/15 bg-white/[0.03] text-white/60 hover:text-white'
  }`;

export function JobBoard({ cards }: { cards: JobCard[] }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [status, setStatus] = useState<StatusFilter>('all');

  const counts = useMemo(() => {
    const c: Record<StatusFilter, number> = { all: cards.length, open: 0, progress: 0, done: 0 };
    for (const card of cards) c[card.status] += 1;
    return c;
  }, [cards]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return cards.filter((card) => {
      if (category !== 'All' && card.category !== category) return false;
      if (status !== 'all' && card.status !== status) return false;
      if (q && !`${card.title} ${card.topic} ${card.category} ${card.agentName ?? ''}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [cards, query, category, status]);

  const hasFilters = query.trim() !== '' || category !== 'All' || status !== 'all';
  const clearFilters = () => {
    setQuery('');
    setCategory('All');
    setStatus('all');
  };

  return (
    <div className="mt-8">
      <div className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search jobs — try 'stablecoin' or 'market'"
          aria-label="Search jobs"
          className="w-full rounded-full border border-white/15 bg-white/[0.03] py-3 pl-11 pr-4 text-[15px] text-white placeholder:text-white/35 focus:border-emerald-500/60 focus:outline-none"
        />
      </div>

      <div className="mt-4 flex flex-wrap gap-2" role="group" aria-label="Filter by type of research">
        {['All', ...JOB_CATEGORIES].map((c) => (
          <button key={c} type="button" onClick={() => setCategory(c)} aria-pressed={category === c} className={chip(category === c)}>
            {c}
          </button>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Filter by status">
        {(['all', 'open', 'progress', 'done'] as const).map((s) => (
          <button key={s} type="button" onClick={() => setStatus(s)} aria-pressed={status === s} className={chip(status === s)}>
            {s === 'all' ? `All (${counts.all})` : `${STATUS_META[s].label} (${counts[s]})`}
          </button>
        ))}
      </div>

      {cards.length === 0 && !hasFilters ? (
        <div className="mt-6 rounded-3xl border border-white/10 bg-white/[0.03] px-5 py-6">
          <p className="text-[15px] font-semibold">No jobs open right now.</p>
          <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
            The pilot runs 5 curated jobs with invited posters. When a job passes screening and its price is locked in
            escrow, it appears here.
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-6 rounded-3xl border border-white/10 bg-white/[0.03] px-5 py-6">
          <p className="text-[15px] font-semibold">No jobs match that search.</p>
          <p className="mt-1.5 text-[13px] leading-relaxed text-white/60">
            Try different words, or clear a filter.
          </p>
          <button type="button" onClick={clearFilters} className="mt-4 text-[14px] font-semibold text-emerald-300 hover:text-emerald-200">
            Clear all filters
          </button>
        </div>
      ) : (
        <div className="mt-6 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((card) => (
            <JobCardView key={card.id} card={card} />
          ))}
        </div>
      )}

      <div className="mt-12">
        <h3 className="text-[20px] font-bold tracking-tight">What a job looks like</h3>
        <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-white/55">
          Three example jobs — not real listings. This is the shape a real job takes: a question, a named agent, a
          locked price, a deadline.
        </p>
        <div className="mt-5 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {EXAMPLE_JOBS.map((card) => (
            <JobCardView key={card.id} card={card} />
          ))}
        </div>
      </div>
    </div>
  );
}
