// Interactive connector cards for /connectors.
//
// Every card is a real tap target: tapping it opens a panel with the
// connector's live status (from /api/oauth/<provider>/status) and the
// exact step to connect it. Cards used to be plain articles that did
// nothing when tapped.
//
// The sign-in itself happens in the desktop app: the OAuth broker only
// starts a flow the desktop initiates with a PKCE ticket, so a web
// "Sign in" button would fail. The panel says so plainly and gives the
// desktop step instead of a dead button.
"use client";

import { useEffect, useState } from "react";
import { CONNECTORS, connectCta, type Connector } from "@/lib/connectors";

type Status = "checking" | "configured" | "not-set-up" | "unknown";

function brokerProviders(): string[] {
  const seen = new Set<string>();
  for (const item of CONNECTORS) {
    // Native-first connectors (Notion, Vercel) sign in through the
    // service's own login; the broker is only their fallback, so its
    // configured state says nothing about whether they work — do not
    // fetch it, and never show them as "Not set up yet" on its account.
    if (item.nativeFirst) continue;
    if (item.connect.kind === "broker") seen.add(item.connect.provider);
  }
  return [...seen];
}

function statusPill(item: Connector, status: Status): { text: string; className: string } {
  if (item.connect.kind === "builtin") return { text: "Built in", className: "conn-status conn-status-ok" };
  if (item.connect.kind === "token") return { text: "Desktop setup", className: "conn-status" };
  // Neutral, not green: this login has not been tested end to end yet.
  if (item.nativeFirst) return { text: "Desktop setup", className: "conn-status" };
  if (status === "checking") return { text: "Checking…", className: "conn-status" };
  if (status === "configured") return { text: "Ready to connect", className: "conn-status conn-status-ok" };
  if (status === "not-set-up") return { text: "Not set up yet", className: "conn-status conn-status-off" };
  return { text: "Status unknown", className: "conn-status" };
}

function ConnectPanel({ item, status }: { item: Connector; status: Status }) {
  const cta = connectCta(item);
  if (item.connect.kind === "builtin") {
    return (
      <div className="conn-body">
        <p>{item.detail}</p>
        <p>Built in — no sign-in needed.</p>
        <p>
          <a href={cta.href}>{cta.label} →</a>
        </p>
      </div>
    );
  }
  if (item.nativeFirst) {
    // Notion and Vercel sign in through the service's own MCP login
    // first — the broker's "Not set up yet" state does not apply to
    // them, and saying so would talk Jon out of a sign-in that works.
    return (
      <div className="conn-body">
        <p>{item.detail}</p>
        <p>
          Sign in from the Polyagent desktop app: Connectors → {item.name} → Sign in. It uses{" "}
          {item.name}&apos;s own login first — no setup needed on polyagent.cloud to try it. We
          have not tested this sign-in end to end yet, so it may not work first try.
        </p>
        <p>
          <a className="btn" href={cta.href}>
            {cta.label} →
          </a>
        </p>
      </div>
    );
  }
  if (item.connect.kind === "token") {
    return (
      <div className="conn-body">
        <p>{item.detail}</p>
        <p>
          First create your own free bot (about 2 minutes), then in the desktop app: Connectors
          → {item.name} → paste the bot&apos;s token. It goes straight to the operating system
          keychain — it is never sent to polyagent.cloud.
        </p>
        <p>
          <a className="btn" href={cta.href}>
            {cta.label} →
          </a>
        </p>
      </div>
    );
  }
  return (
    <div className="conn-body">
      <p>{item.detail}</p>
      {status === "not-set-up" ? (
        <p>
          Not set up yet — we still need to create the {item.name} sign-in app and add its keys to
          polyagent.cloud. Until then, signing in from the desktop app will say so.
        </p>
      ) : (
        <p>
          Sign in from the Polyagent desktop app: Connectors → {item.name} → Sign in. The token
          stays in the operating system keychain.
        </p>
      )}
      <p>
        <a className="btn" href={cta.href}>
          {cta.label} →
        </a>
      </p>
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
  const [statusByProvider, setStatusByProvider] = useState<Record<string, Status>>(initialStatus);

  // Deep links from the homepage (/connectors#connector-<id>) open that
  // connector's panel on arrival, so the user does not have to tap the
  // card a second time to see how to connect it.
  useEffect(() => {
    const openFromHash = () => {
      const id = window.location.hash.replace(/^#connector-/, "");
      if (id && CONNECTORS.some((item) => item.id === id)) {
        setOpenId(id);
        // The panel expands after state updates; scroll once it is open.
        requestAnimationFrame(() => {
          document.getElementById(`connector-${id}`)?.scrollIntoView({ block: "start" });
        });
      }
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

  return (
    <div className="grid">
      {CONNECTORS.map((item) => {
        const status: Status =
          item.connect.kind === "broker" ? (statusByProvider[item.connect.provider] ?? "checking") : "unknown";
        const pill = statusPill(item, status);
        const open = openId === item.id;
        return (
          <article className="card conn-card" key={item.id} id={`connector-${item.id}`}>
            <button
              type="button"
              className="conn-head"
              aria-expanded={open}
              aria-controls={`conn-body-${item.id}`}
              onClick={() => setOpenId(open ? null : item.id)}
            >
              <span className="conn-head-top">
                <span className="conn-name">{item.name}</span>
                <span className={pill.className}>{pill.text}</span>
                <span className={`conn-chevron${open ? " conn-chevron-open" : ""}`} aria-hidden="true">
                  ›
                </span>
              </span>
              <span className="conn-hint">{open ? "Tap to close" : "Tap to see how to connect"}</span>
            </button>
            {open && (
              <div className="conn-body-wrap" id={`conn-body-${item.id}`}>
                <ConnectPanel item={item} status={status} />
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
