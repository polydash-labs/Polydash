"use client";

import { useCallback, useEffect, useState } from "react";
import { privyEnabled } from "@/lib/privy-config";
import { EmailSignInGate } from "@/components/auth/sign-in-gate";

const SESSION_KEY = "polyagent:session";

type ScheduleKind = "daily" | "hourly" | "weekly" | "interval" | "event";
const ROUTINE_EVENTS = ["webhook","github","gmail","wallet_inflow","price_threshold","dlmm_range_exit","fund_mint","fund_redeem","escrow_status"];

interface Routine {
  id: string;
  name: string;
  prompt: string;
  schedule: { kind: ScheduleKind; time?: string; minute?: number; weekday?: number; intervalMinutes?: number; event?: string; timezone?: string };
  scheduleDescription: string;
  research: boolean;
  emailResults: boolean;
  enabled: boolean;
  paused: boolean;
  consecutiveFailures: number;
  lastRunAt: number | null;
  nextRunAt: number;
  lastRun: Run | null;
}

interface Run {
  id: string;
  routineId: string;
  routineName?: string;
  status: "done" | "draft" | "skipped_no_balance" | "skipped" | "failed";
  needsApproval: boolean;
  resultText: string | null;
  note: string | null;
  costCents: number;
  balanceAfterCents: number | null;
  startedAt: number;
  finishedAt: number;
}

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function when(ms: number | null): string {
  if (!ms) return "Never yet";
  return new Date(ms).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function statusLabel(run: Run): string {
  switch (run.status) {
    case "done":
      return "Ran";
    case "draft":
      return "Draft — needs your approval";
    case "skipped_no_balance":
      return "Skipped — no Poly credits";
    case "skipped":
      return "Skipped — daily limit reached";
    case "failed":
      return "Did not run";
  }
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export default function RoutinesClient() {
  const [token, setToken] = useState("");
  const [checked, setChecked] = useState(false);
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  // Create form.
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [kind, setKind] = useState<ScheduleKind>("daily");
  const [time, setTime] = useState("08:00");
  const [minute, setMinute] = useState("0");
  const [weekday, setWeekday] = useState("1");
  const [intervalMinutes, setIntervalMinutes] = useState("15");
  const [eventName, setEventName] = useState("webhook");
  const [research, setResearch] = useState(false);
  const [emailResults, setEmailResults] = useState(false);

  const load = useCallback(async (sessionToken: string) => {
    setError("");
    try {
      const [routinesRes, runsRes] = await Promise.all([
        fetch("/api/routines", { headers: { authorization: `Bearer ${sessionToken}` } }),
        fetch("/api/routines/runs?limit=20", { headers: { authorization: `Bearer ${sessionToken}` } }),
      ]);
      if (routinesRes.status === 401 || runsRes.status === 401) {
        localStorage.removeItem(SESSION_KEY);
        setToken("");
        setError("Your session expired. Sign in again below.");
        return;
      }
      const routinesBody = (await routinesRes.json()) as { routines?: Routine[]; error?: string };
      const runsBody = (await runsRes.json()) as { runs?: Run[]; error?: string };
      if (!routinesRes.ok) {
        setError(routinesBody.error ?? "Could not load your routines.");
        return;
      }
      if (!runsRes.ok) {
        setError(runsBody.error ?? "Could not load your routine results.");
        return;
      }
      setRoutines(routinesBody.routines ?? []);
      setRuns(runsBody.runs ?? []);
    } catch {
      setError("Couldn't reach the server. Check your connection and try again.");
    }
  }, []);

  useEffect(() => {
    const saved = localStorage.getItem(SESSION_KEY) ?? "";
    if (saved) {
      setToken(saved);
      void load(saved);
    }
    setChecked(true);
  }, [load]);

  async function handleSession(sessionToken: string) {
    localStorage.setItem(SESSION_KEY, sessionToken);
    setToken(sessionToken);
    await load(sessionToken);
  }

  async function call(path: string, init?: RequestInit): Promise<{ ok: boolean; body: Record<string, unknown> }> {
    const res = await fetch(path, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init?.headers ?? {}) },
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, body };
  }

  async function createRoutine() {
    setError("");
    setNotice("");
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const schedule = kind === "hourly" ? { kind, minute: Number(minute), timezone }
      : kind === "weekly" ? { kind, time, weekday: Number(weekday), timezone }
      : kind === "interval" ? { kind, intervalMinutes: Number(intervalMinutes), timezone }
      : kind === "event" ? { kind, event: eventName, timezone }
      : { kind, time, timezone };
    setBusy(true);
    const { ok, body } = await call("/api/routines", {
      method: "POST",
      body: JSON.stringify({ name, prompt, schedule, research, emailResults }),
    });
    setBusy(false);
    if (!ok) {
      setError(typeof body.error === "string" ? body.error : "Could not save the routine.");
      return;
    }
    setName("");
    setPrompt("");
    setResearch(false);
    setEmailResults(false);
    setNotice("Routine saved. It will run on its schedule and report back here.");
    await load(token);
  }

  async function patchRoutine(id: string, patch: Record<string, unknown>, note: string) {
    setError("");
    setNotice("");
    const { ok, body } = await call(`/api/routines/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
    if (!ok) {
      setError(typeof body.error === "string" ? body.error : "Could not update the routine.");
      return;
    }
    setNotice(note);
    await load(token);
  }

  async function deleteRoutine(id: string) {
    setError("");
    setNotice("");
    const { ok, body } = await call(`/api/routines/${id}`, { method: "DELETE" });
    if (!ok) {
      setError(typeof body.error === "string" ? body.error : "Could not delete the routine.");
      return;
    }
    setNotice("Routine deleted, along with its run history.");
    await load(token);
  }

  async function runNow(id: string) {
    setError("");
    setNotice("");
    setBusy(true);
    const { ok, body } = await call(`/api/routines/${id}/run-now`, { method: "POST" });
    setBusy(false);
    if (!ok) {
      setError(typeof body.error === "string" ? body.error : "Could not run the routine.");
      return;
    }
    setNotice("Routine ran. See the result in the inbox below.");
    await load(token);
  }

  // Signed-out panel is also the server-rendered / pre-check state.
  if (!checked || !token) {
    return (
      <div>
        <h2>Sign in to use routines</h2>
        <p>Routines belong to your account, so they need a sign-in — the same one as hosted chat.</p>
        {privyEnabled ? (
          <EmailSignInGate onSession={(sessionToken) => void handleSession(sessionToken)} />
        ) : (
          <p>
            <a href="/chat">Sign in from hosted chat first</a>, then come back here.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    );
  }

  return (
    <div>
      {error && <p role="alert">{error}</p>}
      {notice && <p>{notice}</p>}

      <h2>New routine</h2>
      <p>
        Say what it should do in plain words — for example, a morning check-in that briefs you
        every day at 8:00 AM. Each run costs Poly credits like a reply in chat, and the cost is
        shown with the result. It can read and write you a result, but it can never spend, sign,
        post, or send anything on its own.
      </p>
      <div>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Morning briefing" maxLength={80} />
        </label>
        <label>
          What should it do?
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Send me a short morning briefing: the latest Poly news and anything I need to decide today."
            maxLength={2000}
            rows={3}
          />
        </label>
        <label>
          Schedule
          <select value={kind} onChange={(e) => setKind(e.target.value as ScheduleKind)}>
            <option value="daily">Every day</option>
            <option value="hourly">Every hour</option>
            <option value="weekly">Every week</option>
            <option value="interval">Every N minutes</option>
            <option value="event">When an event fires</option>
          </select>
        </label>
        {(kind === "daily" || kind === "weekly") && (
          <label>
            Time
            <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
        )}
        {kind === "hourly" && (
          <label>
            Minute past the hour
            <input
              type="number"
              min={0}
              max={59}
              value={minute}
              onChange={(e) => setMinute(e.target.value)}
            />
          </label>
        )}
        {kind === "interval" && (<label>Every how many minutes? (5–1,440)<input type="number" min={5} max={1440} value={intervalMinutes} onChange={(e) => setIntervalMinutes(e.target.value)} /></label>)}
        {kind === "event" && (<label>Event trigger<select value={eventName} onChange={(e) => setEventName(e.target.value)}>{ROUTINE_EVENTS.map((e) => <option key={e} value={e}>{e}</option>)}</select></label>)}
        {kind === "weekly" && (
          <label>
            Day
            <select value={weekday} onChange={(e) => setWeekday(e.target.value)}>
              {WEEKDAYS.map((day, i) => (
                <option key={day} value={String(i)}>{day}</option>
              ))}
            </select>
          </label>
        )}
        <p>Times are in your time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"}).</p>
        <label>
          <input type="checkbox" checked={research} onChange={(e) => setResearch(e.target.checked)} />
          Research — use web search and read-only Polypad lookups, and cite sources. Costs a little more per run; it still never spends, signs, posts, or sends anything.
        </label>
        <label>
          <input type="checkbox" checked={emailResults} onChange={(e) => setEmailResults(e.target.checked)} />
          Email me the result — sent to your account&apos;s verified email address after each run, as well as here. Wallet-only accounts have no verified email, so nothing is emailed.
        </label>
        <button type="button" disabled={busy || !name.trim() || !prompt.trim()} onClick={() => void createRoutine()}>
          Save routine
        </button>
      </div>

      <h2>Your routines</h2>
      {routines.length === 0 ? (
        <p>
          No routines yet — add your first one above. For example: “Every day at 8:00 AM, send me a
          short morning briefing.”
        </p>
      ) : (
        routines.map((routine) => (
          <div key={routine.id}>
            <strong>{routine.name}</strong>
            <div>
              {routine.scheduleDescription} · {routine.paused ? "Paused after repeated failures" : routine.enabled ? "On" : "Off"}
              {routine.research ? " · Research" : ""}
              {routine.emailResults ? " · Emailed" : ""}
            </div>
            <div>{routine.prompt}</div>
            <div>Next run: {routine.enabled && !routine.paused ? when(routine.nextRunAt) : "Not scheduled"}</div>
            <div>Last run: {when(routine.lastRunAt)}</div>
            {routine.lastRun?.note && <div>{routine.lastRun.note}</div>}
            <button type="button" onClick={() => void patchRoutine(routine.id, { enabled: !routine.enabled }, routine.enabled ? "Routine turned off." : "Routine turned on.")}>
              {routine.enabled ? "Turn off" : "Turn on"}
            </button>{" "}
            <button type="button" onClick={() => void patchRoutine(routine.id, { research: !routine.research }, routine.research ? "Research turned off — runs go back to text-only." : "Research turned on — runs will search the web and use read-only Polypad lookups.")}>
              {routine.research ? "Research off" : "Research on"}
            </button>{" "}
            <button type="button" onClick={() => void patchRoutine(routine.id, { emailResults: !routine.emailResults }, routine.emailResults ? "Email delivery turned off." : "Email delivery turned on — results go to your verified email as well as here.")}>
              {routine.emailResults ? "Stop emailing" : "Email results"}
            </button>{" "}
            {routine.paused && (
              <>
                <button type="button" onClick={() => void patchRoutine(routine.id, { paused: false }, "Routine resumed with a fresh start.")}>
                  Resume
                </button>{" "}
              </>
            )}
            <button type="button" disabled={busy} onClick={() => void runNow(routine.id)}>Run now</button>{" "}
            <button type="button" onClick={() => void deleteRoutine(routine.id)}>Delete</button>
          </div>
        ))
      )}

      <h2>Inbox — what your routines did</h2>
      {runs.length === 0 ? (
        <p>
          Nothing has run yet. Once a routine runs on its schedule, its result shows up here with
          what it cost. Press “Run now” on a routine to see a first result right away.
        </p>
      ) : (
        runs.map((run) => (
          <div key={run.id}>
            <strong>{run.routineName ?? "Routine"}</strong> · {statusLabel(run)} · {when(run.startedAt)}
            {run.costCents > 0 && <span> · Cost {dollars(run.costCents)}</span>}
            {run.note && <div>{run.note}</div>}
            {run.resultText && <div>{run.resultText}</div>}
            {run.needsApproval && (
              <div>
                This is a draft — it needs your approval. <a href="/chat">Open chat to approve it</a>.
              </div>
            )}
          </div>
        ))
      )}
      <p>
        <a href="/chat">Back to hosted chat</a>
      </p>
    </div>
  );
}
