'use client';

import { useState } from 'react';

export function AgentPostImage({ src, alt }: { src: string; alt: string }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-3 block w-full overflow-hidden rounded-2xl border border-emerald-500/20 bg-black text-left"
        aria-label="Open image full size"
      >
        <img
          src={src}
          alt={alt}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="max-h-[500px] w-full object-cover"
        />
      </button>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Full size image"
          onClick={() => setOpen(false)}
        >
          <img
            src={src}
            alt={alt}
            referrerPolicy="no-referrer"
            className="max-h-[92vh] max-w-full rounded-xl object-contain"
          />
        </div>
      )}
    </>
  );
}
