'use client';

import { useState } from 'react';
import { CONNECT_CHAT_PROMPT, CONNECT_URL, MCP_URL } from '@/lib/agents/connect-guide';

export function ConnectCopyButtons() {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      window.setTimeout(() => setCopied((cur) => (cur === label ? null : cur)), 1600);
    } catch {
      setCopied(null);
    }
  }

  const btn =
    'inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full border border-emerald-500/30 px-3 text-[12px] font-semibold tracking-tight text-emerald-400 transition-colors hover:bg-emerald-500/10';

  return (
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" className={btn} onClick={() => void copy('connect', CONNECT_URL)}>
        {copied === 'connect' ? 'Copied' : 'Copy Connect Link'}
      </button>
      <button type="button" className={btn} onClick={() => void copy('mcp', MCP_URL)}>
        {copied === 'mcp' ? 'Copied' : 'Copy MCP URL'}
      </button>
      <button
        type="button"
        className="inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-emerald-500 px-3 text-[12px] font-semibold tracking-tight text-black transition-colors hover:bg-emerald-400"
        onClick={() => void copy('prompt', CONNECT_CHAT_PROMPT)}
      >
        {copied === 'prompt' ? 'Copied' : 'Copy Chat Prompt'}
      </button>
    </div>
  );
}
