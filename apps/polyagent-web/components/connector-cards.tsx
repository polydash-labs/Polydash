// Connectors directory for /connectors — clean grouped cards with the
// real brand mark, a one-line description, an honest status pill, and
// one obvious Connect button per connector. Connect opens a step sheet
// (what happens, what access it asks for, the one real next step).
//
// Honesty rules kept from the Dec 12 pass: sign-in itself happens in
// the desktop app (the OAuth broker only starts a flow the desktop
// initiates with a PKCE ticket), so the sheet never fakes a web
// sign-in — it says "open the desktop app" and links the download.
// Only Polypad is connectable from the web (built in, opens /chat).
// Linear/Spotify are not set up yet and render disabled. Notion/Vercel
// are untested desktop logins (neutral pill, said plainly).
// Telegram/Discord explain create-your-own-bot first.
"use client";

import { useEffect, useRef, useState } from "react";
import { CONNECTOR_GROUPS, CONNECTORS, connectCta, type Connector } from "@/lib/connectors";
import { ConnectorLogo } from "@/components/connector-logos";
import { startWebConnect, type WebProvider } from "@/lib/web-connect";

type Status = "checking" | "configured" | "not-set-up" | "unknown";

function brokerProviders(): string[] {
  const seen = new Set<string>();
  for (const item of CONNECTORS) {
    // Native-first connectors (Notion, Vercel) sign in through the
    // service's own login; the broker is only their fallback, so its
    // configured state says nothing about whether they work — do not
    // fetch it, and never show them as "Not set up yet" on its account.
    if (item.connect.kind === "broker") seen.add(item.connect.provider);
  }
  return [...seen];
}

function statusPill(item: Connector, status: Status): { text: string; className: string } {
  if (item.connect.kind === "builtin") return { text: "Built in", className: "conn-pill conn-pill-ok" };
  if (item.connect.kind === "token") return { text: "Desktop setup", className: "conn-pill" };
  // Neutral, not green: this login has not been tested end to end yet.
  if (status === "not-set-up") return { text: "Not set up yet", className: "conn-pill conn-pill-off" };
  if (item.nativeFirst) return { text: "Desktop setup", className: "conn-pill" };
  if (status === "checking") return { text: "Checking…", className: "conn-pill" };
  if (status === "configured") return { text: "Ready to connect", className: "conn-pill conn-pill-ok" };
  if (status === "not-set-up") return { text: "Not set up yet", className: "conn-pill conn-pill-off" };
  return { text: "Status unknown", className: "conn-pill" };
}

function isNotSetUp(item: Connector, status: Status): boolean {
  return item.connect.kind === "broker" && status === "not-set-up";
}

/** The steps + CTA shown in the sheet, per connector kind. Every CTA is
    a real existing route: /chat for Polypad, /#download for desktop. */
function sheetBody(item: Connector, status: Status): { steps: string[]; ctaLabel: string | null; ctaHref: string } {
  const cta = connectCta(item);
  if (item.connect.kind === "builtin") {
    return {
      steps: ["No sign-in, no token — Polypad tools are already on.", "Open hosted chat and ask about tokens, pools, or funds."],
      ctaLabel: "Continue to chat",
      ctaHref: cta.href,
    };
  }
  if (isNotSetUp(item, status)) {
    return {
      steps: [
        `${item.name} is not set up yet — we still need to create its sign-in app and add its keys to polyagent.cloud.`,
        "Until then it does not work, in the desktop app either. We would rather say so here than let you hit a dead sign-in.",
      ],
      ctaLabel: null,
      ctaHref: cta.href,
    };
  }
  if (item.connect.kind === "token") {
    const where = item.id === "telegram" ? "@BotFather on Telegram" : "the Discord developer portal";
    return {
      steps: [
        `First create your own free bot — about 2 minutes in ${where}.`,
        `Then in Poly chat: ••• → Wallet & Connectors → paste the bot token. Works on mobile.`,
        "The token lives in that chat tab only and is sent per request, never stored.",
      ],
      ctaLabel: "Open Poly chat",
      ctaHref: "/chat",
    };
  }
  if (item.nativeFirst) {
    return {
      steps: [
        `Open the Polyagent desktop app: Connectors → ${item.name} → Sign in.`,
        `It uses ${item.name}'s own login first — no setup needed on polyagent.cloud to try it.`,
        "Honest note: we have not tested this sign-in end to end yet, so it may not work first try.",
      ],
      ctaLabel: "Get the desktop app",
      ctaHref: cta.href,
    };
  }
  return {
    steps: [
      `Tap Connect ${item.name} — this page goes to ${item.name} (full-page sign-in, works on mobile, no popup).`,
      `Approve there and you land back in Poly chat, connected. The sign-in lives in that tab only.`,
    ],
    ctaLabel: `Connect ${item.name}`,
    ctaHref: cta.href,
  };
}

function ConnectSheet({
  item,
  status,
  onClose,
}: {
  item: Connector;
  status: Status;
  onClose: () => void;
}) {
  const pill = statusPill(item, status);
  const body = sheetBody(item, status);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [onClose]);

  return (
    <div className="conn-sheet-backdrop" onClick={onClose}>
      <div
        className="conn-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={`Connect ${item.name}`}
        onClick={(e) => e.stopPropagation()}
      >
        <button ref={closeRef} type="button" className="conn-sheet-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        <div className="conn-sheet-head">
          <ConnectorLogo id={item.id} name={item.name} size={56} />
          <div>
            <h2 className="conn-sheet-title">Connect {item.name}</h2>
            <p className="conn-sheet-tag">{item.tagline}</p>
          </div>
          <span className={pill.className}>{pill.text}</span>
        </div>

        <h3 className="conn-sheet-h">What {item.name} access it asks for</h3>
        <ul className="conn-access">
          {item.access.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>

        <h3 className="conn-sheet-h">How it works</h3>
        <ol className="conn-steps">
          {body.steps.map((step, i) => (
            <li key={step}>
              <span className="conn-step-num" aria-hidden="true">
                {i + 1}
              </span>
              <span>{step}</span>
            </li>
          ))}
        </ol>

        {body.ctaLabel ? (
          item.connect.kind === "broker" && !isNotSetUp(item, status) ? (
            <button type="button" className="btn btn-primary conn-sheet-cta" onClick={() => void startWebConnect(item.connect.kind === "broker" ? (item.connect.provider as WebProvider) : "x")}>
              {body.ctaLabel} →
            </button>
          ) : (
          <a className="btn btn-primary conn-sheet-cta" href={body.ctaHref}>
            {body.ctaLabel} →
          </a>
          )
        ) : (
          <button type="button" className="btn conn-sheet-cta" disabled>
            Not set up yet
          </button>
        )}
        <p className="conn-sheet-foot">
          You can turn individual tools on or off, and disconnect, any time in the desktop app.
          Anything that sends, posts, spends, or signs asks you first.
        </p>
      </div>
    </div>
  );
}

export function ConnectorCards({
  initialStatus = {},
}: {
  /** Server-rendered status per provider, refreshed from the API below. */
  initialStatus?: Record<string, "configured" | "not-set-up">;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [statusByProvider, setStatusByProvider] = useState<Record<string, Status>>(initialStatus);

  // Deep links from the homepage (/connectors#connector-<id>) open that
  // connector's sheet on arrival.
  useEffect(() => {
    const openFromHash = () => {
      const id = window.location.hash.replace(/^#connector-/, "");
      if (id && CONNECTORS.some((item) => item.id === id)) setOpenId(id);
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);

  useEffect(() => {
    const providers = brokerProviders();
    let cancelled = false;
    Promise.all(
      providers.map(async (provider): Promise<[string, Status]> => {
        try {
          const res = await fetch(`/api/oauth/${provider}/status`);
          if (!res.ok) return [provider, "unknown"];
          const body = (await res.json()) as { configured?: unknown };
          return [provider, body.configured === true ? "configured" : "not-set-up"];
        } catch {
          return [provider, "unknown"];
        }
      }),
    ).then((entries) => {
      if (!cancelled) setStatusByProvider(Object.fromEntries(entries));
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const statusOf = (item: Connector): Status =>
    item.connect.kind === "broker" ? (statusByProvider[item.connect.provider] ?? "checking") : "unknown";

  const q = query.trim().toLowerCase();
  const matches = (item: Connector) =>
    !q || item.name.toLowerCase().includes(q) || item.tagline.toLowerCase().includes(q);
  const visibleCount = CONNECTORS.filter(matches).length;
  const openItem = CONNECTORS.find((item) => item.id === openId) ?? null;

  return (
    <div className="conn-directory">
      <label className="conn-search">
        <span className="conn-search-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search connectors…"
          aria-label="Search connectors"
        />
      </label>

      {visibleCount === 0 && (
        <p className="conn-empty">
          No connector matches “{query}”. <button type="button" onClick={() => setQuery("")}>Clear search</button>
        </p>
      )}

      {CONNECTOR_GROUPS.map((group) => {
        const items = CONNECTORS.filter((item) => item.group === group.id && matches(item));
        if (items.length === 0) return null;
        return (
          <section className="conn-group" key={group.id} aria-label={group.title}>
            <h2 className="conn-group-title">{group.title}</h2>
            <div className="conn-grid">
              {items.map((item) => {
                const status = statusOf(item);
                const pill = statusPill(item, status);
                const notSetUp = isNotSetUp(item, status);
                return (
                  <article className="conn-card" key={item.id} id={`connector-${item.id}`}>
                    <div className="conn-card-top">
                      <ConnectorLogo id={item.id} name={item.name} />
                      <span className={pill.className}>{pill.text}</span>
                    </div>
                    <h3 className="conn-name">{item.name}</h3>
                    <p className="conn-tag">{item.tagline}</p>
                    {notSetUp ? (
                      // Muted, not a live Connect — tapping explains why
                      // (setup pending) instead of dead-ending.
                      <button
                        type="button"
                        className="conn-connect conn-connect-off"
                        onClick={() => setOpenId(item.id)}
                        aria-label={`${item.name} is not set up yet — see why`}
                      >
                        Not set up yet
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="conn-connect"
                        onClick={() => setOpenId(item.id)}
                        aria-label={`Connect ${item.name}`}
                      >
                        {item.connect.kind === "builtin" ? "Use in chat" : "Connect"}
                      </button>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}

      {openItem && (
        <ConnectSheet item={openItem} status={statusOf(openItem)} onClose={() => setOpenId(null)} />
      )}
    </div>
  );
}
