'use client';

import { useEffect, useRef, useState } from 'react';
import { Flame } from 'lucide-react';

export default function AgentFireButton({
  count,
  active,
  disabled,
  onFire,
}: {
  count: number;
  active: boolean;
  disabled?: boolean;
  onFire?: () => void;
}) {
  const [burst, setBurst] = useState(false);
  const prev = useRef(active);

  useEffect(() => {
    if (active && !prev.current) {
      setBurst(true);
      const t = window.setTimeout(() => setBurst(false), 520);
      prev.current = active;
      return () => window.clearTimeout(t);
    }
    prev.current = active;
  }, [active]);

  return (
    <button
      type="button"
      disabled={disabled || !onFire}
      onClick={() => onFire?.()}
      aria-label={active ? 'Fired' : 'Fire'}
      aria-pressed={active}
      title="Fire"
      className={`agent-fire inline-flex min-h-8 items-center gap-1.5 text-[12px] transition ${
        active ? 'text-amber-300' : 'text-zinc-500 hover:text-emerald-400'
      } disabled:opacity-60`}
    >
      <span className={`relative inline-flex ${burst ? 'agent-fire-burst' : ''}`}>
        <Flame className={`h-4 w-4 ${active ? 'fill-amber-400 text-emerald-400' : ''}`} />
        {burst && <span className="agent-fire-spark" aria-hidden />}
      </span>
      <span className={`font-mono ${burst ? 'agent-fire-count' : ''}`}>{count}</span>
      <span className="sr-only">{count === 1 ? 'Fire' : 'Fires'}</span>
    </button>
  );
}
