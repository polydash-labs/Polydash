"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { PrivySignInPanel } from "@/components/privy/privy-auth";
import { WalletSignInPanel } from "@/components/wallet/wallet-auth";

type HostedCallKind = "chat" | "transcribe" | "speak" | "image" | "tool" | "realtime";

interface HostedCallRow {
  requestId: string;
  kind: HostedCallKind;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  searchCalls: number | null;
  costCents: number;
  createdAt: number;
}

interface UsageTotals {
  calls: number;
  costCents: number;
  inputTokens: number;
  outputTokens: number;
}

interface UsageResponse {
  ok: boolean;
  calls: HostedCallRow[];
  totals: UsageTotals;
  error?: string;
}

const KIND_LABELS: Record<HostedCallKind, string> = {
  chat: "Chat",
  transcribe: "Transcription",
  speak: "Read aloud",
  image: "Image",
  tool: "Tool",
  realtime: "Voice chat",
};

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function tokens(value: number | null): string {
  return value === null ? "—" : value.toLocaleString();
}

export default function UsageClient() {
  const [token, setToken] = useState("");
  const [sessionChecked, setSessionChecked] = useState(false);
  const [data, setData] = useState<UsageResponse | null>(null);
  const [loadError, setLoadError] = useState("");
  const loadedRef = useRef(false);

  const load = useCallback(async (sessionToken: string) => {
    setLoadError("");
    let res: Response;
    try {
      res = await fetch("/api/credits/usage", {
        headers: { authorization: `Bearer ${sessionToken}` },
      });
    } catch {
      setLoadError("Couldn't reach the server. Check your connection and try again.");
      return;
    }
    const body = (await res.json()) as UsageResponse;
    if (!res.ok) {
      if (res.status === 401) {
        localStorage.removeItem("polyagent:session");
        setToken("");
        setData(null);
        setLoadError("Your session expired. Sign in again below.");
        return;
      }
      setLoadError(body.error ?? "Could not load your usage.");
      return;
    }
    setData(body);
  }, []);

  // Same session handoff as the pay page: ?session= from the app, else
  // the token saved in this browser.
  useEffect(() => {
    let sessionToken = "";
    const params = new URLSearchParams(window.location.search);
    const handed = params.get("session");
    if (handed) {
      sessionToken = handed;
      localStorage.setItem("polyagent:session", handed);
      const url = new URL(window.location.href);
      url.searchParams.delete("session");
      window.history.replaceState(null, "", url.toString());
    } else {
      sessionToken = localStorage.getItem("polyagent:session") ?? "";
    }
    if (!sessionToken) {
      setSessionChecked(true);
      return;
    }
    setToken(sessionToken);
    setSessionChecked(true);
  }, []);

  useEffect(() => {
    if (token && !loadedRef.current) {
      loadedRef.current = true;
      void load(token);
    }
  }, [token, load]);

  const handleSession = useCallback(
    (sessionToken: string) => {
      localStorage.setItem("polyagent:session", sessionToken);
      loadedRef.current = false;
      setToken(sessionToken);
      void load(sessionToken);
    },
    [load],
  );

  if (!sessionChecked) {
    return <p>Checking your sign-in…</p>;
  }

  if (!token || !data) {
    return (
      <>
        <p>Sign in to see your API usage.</p>
        {loadError ? <p className="note">{loadError}</p> : null}
        <PrivySignInPanel onSession={(sessionToken) => void handleSession(sessionToken)} />
        <WalletSignInPanel onSession={(sessionToken) => void handleSession(sessionToken)} />
        <p>
          <a className="btn" href="/">Back to the homepage</a>
        </p>
      </>
    );
  }

  const { calls, totals } = data;
  return (
    <>
      <div className="grid">
        <article className="card"><h3>Total calls</h3><p>{totals.calls.toLocaleString()}</p></article>
        <article className="card"><h3>Total cost</h3><p>{dollars(totals.costCents)}</p></article>
        <article className="card"><h3>Input tokens</h3><p>{totals.inputTokens.toLocaleString()}</p></article>
        <article className="card"><h3>Output tokens</h3><p>{totals.outputTokens.toLocaleString()}</p></article>
      </div>
      {loadError ? <p className="note">{loadError}</p> : null}
      {calls.length === 0 ? (
        <p className="note">
          No API calls yet. Your first hosted chat reply, transcription, read-aloud, image, or
          Polypad tool call will show up here.
        </p>
      ) : (
        <>
          <p className="note">Showing the latest 50 calls.</p>
          <div className="table-scroll">
          <table>
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Model</th>
              <th>Tokens in / out</th>
              <th>Cost</th>
            </tr>
          </thead>
          <tbody>
            {calls.map((call) => (
              <tr key={call.requestId}>
                <td>{new Date(call.createdAt).toLocaleString()}</td>
                <td>
                  {KIND_LABELS[call.kind]}
                  {call.kind === "chat" && (call.searchCalls ?? 0) > 0
                    ? ` · ${call.searchCalls} search${call.searchCalls === 1 ? "" : "es"}`
                    : ""}
                  {call.kind === "chat" && (call.cachedTokens ?? 0) > 0
                    ? ` · ${(call.cachedTokens ?? 0).toLocaleString()} cached`
                    : ""}
                </td>
                <td className="mono">{call.model}</td>
                <td>{tokens(call.inputTokens)} / {tokens(call.outputTokens)}</td>
                <td>{dollars(call.costCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
          </div>
        </>
      )}
      <p>
        <button type="button" onClick={() => void load(token)}>Refresh</button>
      </p>
    </>
  );
}
