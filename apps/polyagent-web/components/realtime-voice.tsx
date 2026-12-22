"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Hands-free realtime voice for /chat (OpenAI Realtime API, GA).
 *
 * Flow: Start mints an ephemeral client secret from our server
 * (POST /api/credits/voice/realtime/session — one 5-minute block is
 * reserved from the Poly balance), then the browser connects to
 * OpenAI directly over WebRTC (SDP exchange at
 * https://api.openai.com/v1/realtime/calls). The mic streams in, the
 * model's voice plays back, and transcripts stream over the
 * "oai-events" data channel. Stop closes the connection and settles
 * the session (POST .../realtime/end — ceiled minutes, capped at the
 * reserved block); the transcript is appended to the chat history so
 * the conversation continues in text, where the read-only Polypad
 * tools run.
 *
 * No tools exist in the voice session, so nothing can be sent, paid,
 * posted, or signed from it — approval-class actions are only ever
 * drafted aloud. The session stops itself at the block cap; starting
 * again mints a fresh block.
 */

export interface RealtimeInfo {
  enabled: boolean;
  usdPerMinute: number;
  maxMinutes: number;
  model: string;
}

export interface VoiceTurn {
  role: "user" | "assistant";
  content: string;
}

interface SessionResponse {
  ephemeralKey?: string;
  requestId?: string;
  model?: string;
  minutesReserved?: number;
  reserveCents?: number;
  usdPerMinute?: number;
  startedAtMs?: number;
  balanceCents?: number;
  error?: string;
}

interface EndResponse {
  minutesBilled?: number;
  costCents?: number;
  balanceCents?: number;
  cancelled?: boolean;
  error?: string;
}

const REALTIME_CALLS_URL = "https://api.openai.com/v1/realtime/calls";

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export default function RealtimeVoicePanel({
  token,
  disabled,
  realtime,
  onTranscript,
  onBalance,
  onLiveChange,
}: {
  token: string;
  disabled: boolean;
  realtime: RealtimeInfo | null;
  onTranscript: (turns: VoiceTurn[]) => void;
  onBalance: (balanceCents: number) => void;
  onLiveChange: (live: boolean) => void;
}) {
  const [status, setStatus] = useState<"idle" | "starting" | "live">("idle");
  // The timer and connection callbacks close over the render they were
  // created in, so status lives in a ref too — otherwise Stop reads a
  // stale "starting" and settles the session as cancelled.
  const statusRef = useRef<"idle" | "starting" | "live">("idle");
  const setStatusBoth = (next: "idle" | "starting" | "live") => {
    statusRef.current = next;
    setStatus(next);
  };
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [turns, setTurns] = useState<VoiceTurn[]>([]);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sessionRef = useRef<{ requestId: string; startedAtMs: number; model: string } | null>(null);
  const turnsRef = useRef<VoiceTurn[]>([]);
  const usageRef = useRef<{ inputTokens: number | null; outputTokens: number | null }>({
    inputTokens: null,
    outputTokens: null,
  });
  const connectedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const endingRef = useRef(false);
  const liveRef = useRef(false);

  const setLive = (live: boolean) => {
    liveRef.current = live;
    onLiveChange(live);
  };

  // Best-effort settle if the tab closes mid-session, so the reserve
  // does not stay held until the next mint lazy-settles it.
  useEffect(() => {
    const onBeforeUnload = () => {
      const session = sessionRef.current;
      if (!session || endingRef.current) return;
      endingRef.current = true;
      void fetch("/api/credits/voice/realtime/end", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ requestId: session.requestId, startedAtMs: session.startedAtMs }),
        keepalive: true,
      });
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [token]);

  function stopTimer() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  function teardown() {
    stopTimer();
    try {
      pcRef.current?.close();
    } catch {
      // Already closed.
    }
    pcRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.srcObject = null;
      audioRef.current = null;
    }
  }

  async function endSession(cancelled: boolean) {
    const session = sessionRef.current;
    if (!session || endingRef.current) return;
    endingRef.current = true;
    try {
      const res = await fetch("/api/credits/voice/realtime/end", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          requestId: session.requestId,
          startedAtMs: session.startedAtMs,
          ...(usageRef.current.inputTokens !== null ? { inputTokens: usageRef.current.inputTokens } : {}),
          ...(usageRef.current.outputTokens !== null ? { outputTokens: usageRef.current.outputTokens } : {}),
          ...(cancelled ? { cancelled: true } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as EndResponse;
      if (res.ok) {
        if (typeof body.balanceCents === "number") onBalance(body.balanceCents);
        if (body.cancelled) {
          setNotice("Voice session ended before connecting — nothing was charged.");
        } else if (typeof body.costCents === "number" && typeof body.minutesBilled === "number") {
          setNotice(
            `Voice chat: ${body.minutesBilled} minute${body.minutesBilled === 1 ? "" : "s"}, ${dollars(body.costCents)}.`,
          );
        }
      } else {
        setError(body.error ?? "The voice session could not be settled — try again in a moment.");
      }
    } catch {
      setError("Couldn't reach the server to settle the voice session. It settles automatically next time you start voice chat.");
    } finally {
      sessionRef.current = null;
    }
  }

  async function stopVoice() {
    if (statusRef.current !== "live" && statusRef.current !== "starting") return;
    const wasLive = statusRef.current === "live";
    const neverConnected = !connectedRef.current;
    setStatusBoth("idle");
    setLive(false);
    teardown();
    // The transcript lands in the chat history even when the session
    // never connected (it will just be empty and skipped).
    const finished = turnsRef.current.filter((t) => t.content.trim() !== "");
    turnsRef.current = [];
    if (finished.length > 0) onTranscript(finished);
    setTurns([]);
    setElapsedSeconds(0);
    await endSession(!wasLive || neverConnected);
    endingRef.current = false;
  }

  function pushTurn(turn: VoiceTurn) {
    turnsRef.current = [...turnsRef.current, turn];
    setTurns(turnsRef.current);
  }

  function appendAssistantDelta(delta: string) {
    const current = turnsRef.current;
    const last = current[current.length - 1];
    if (last && last.role === "assistant") {
      const updated = [...current.slice(0, -1), { role: "assistant" as const, content: last.content + delta }];
      turnsRef.current = updated;
      setTurns(updated);
    } else {
      pushTurn({ role: "assistant", content: delta });
    }
  }

  function handleRealtimeEvent(event: Record<string, unknown>) {
    const type = event.type;
    if (type === "response.output_audio_transcript.delta" && typeof event.delta === "string") {
      appendAssistantDelta(event.delta);
    } else if (type === "response.output_audio_transcript.done" && typeof event.transcript === "string") {
      // The done event carries the full turn — use it when the deltas
      // never arrived, otherwise it matches what is already shown.
      const current = turnsRef.current;
      const last = current[current.length - 1];
      if (last && last.role === "assistant" && last.content.trim() === "") {
        const updated = [...current.slice(0, -1), { role: "assistant" as const, content: event.transcript }];
        turnsRef.current = updated;
        setTurns(updated);
      }
    } else if (
      type === "conversation.item.input_audio_transcription.completed" &&
      typeof event.transcript === "string" &&
      event.transcript.trim() !== ""
    ) {
      pushTurn({ role: "user", content: event.transcript.trim() });
    } else if (type === "response.done") {
      // Usage is per response, so it accumulates across the session.
      // It is recorded in the usage log only — billing is wall-clock
      // minutes and never trusts these numbers.
      const response = event.response as Record<string, unknown> | undefined;
      const usage = response?.usage as Record<string, unknown> | undefined;
      if (typeof usage?.input_tokens === "number") {
        usageRef.current.inputTokens = (usageRef.current.inputTokens ?? 0) + usage.input_tokens;
      }
      if (typeof usage?.output_tokens === "number") {
        usageRef.current.outputTokens = (usageRef.current.outputTokens ?? 0) + usage.output_tokens;
      }
    } else if (type === "error") {
      const err = event.error as Record<string, unknown> | undefined;
      setError(typeof err?.message === "string" ? err.message : "The voice session hit an error.");
    }
  }

  async function startVoice() {
    if (statusRef.current !== "idle" || disabled || !token || !realtime?.enabled) return;
    setError("");
    setNotice("");
    setStatusBoth("starting");
    setTurns([]);
    turnsRef.current = [];
    usageRef.current = { inputTokens: null, outputTokens: null };
    connectedRef.current = false;
    endingRef.current = false;
    let session: SessionResponse | null = null;
    try {
      const res = await fetch("/api/credits/voice/realtime/session", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      session = (await res.json().catch(() => ({}))) as SessionResponse;
      if (!res.ok || !session.ephemeralKey || !session.requestId) {
        setStatusBoth("idle");
        setError(session?.error ?? "Voice chat did not start. Nothing was charged.");
        return;
      }
      if (typeof session.balanceCents === "number") onBalance(session.balanceCents);
      sessionRef.current = {
        requestId: session.requestId,
        startedAtMs: session.startedAtMs ?? Date.now(),
        model: session.model ?? realtime.model,
      };
      const maxMinutes = session.minutesReserved ?? realtime.maxMinutes;

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      streamRef.current = stream;
      const pc = new RTCPeerConnection();
      pcRef.current = pc;
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "connected") connectedRef.current = true;
        if (pc.connectionState === "failed" || pc.connectionState === "closed") {
          if (liveRef.current) void stopVoice();
        }
      };
      pc.ontrack = (event) => {
        const audio = new Audio();
        audio.srcObject = event.streams[0];
        audioRef.current = audio;
        void audio.play().catch(() => {
          setError("Couldn't play the voice reply — check the browser's autoplay permission.");
        });
      };
      const channel = pc.createDataChannel("oai-events");
      channel.onmessage = (message) => {
        try {
          handleRealtimeEvent(JSON.parse(message.data) as Record<string, unknown>);
        } catch {
          // A malformed event is ignored; the transcript keeps flowing.
        }
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const answer = await fetch(`${REALTIME_CALLS_URL}?model=${encodeURIComponent(sessionRef.current.model)}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${session.ephemeralKey}`,
          "content-type": "application/sdp",
        },
        body: offer.sdp ?? "",
      });
      if (!answer.ok) {
        throw new Error("OpenAI did not accept the voice connection.");
      }
      await pc.setRemoteDescription({ type: "answer", sdp: await answer.text() });
      setStatusBoth("live");
      setLive(true);
      const startedAt = Date.now();
      setElapsedSeconds(0);
      timerRef.current = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAt) / 1000);
        setElapsedSeconds(elapsed);
        // The block cap is enforced here: at max minutes the session
        // stops and settles, and starting again mints a fresh block.
        if (elapsed >= maxMinutes * 60) {
          void stopVoice();
        }
      }, 1000);
    } catch (err) {
      teardown();
      const neverConnected = !connectedRef.current;
      setStatusBoth("idle");
      setLive(false);
      if (session?.requestId) {
        // A failed start settles as cancelled (free inside the grace
        // window) instead of leaving the reserve held.
        sessionRef.current = {
          requestId: session.requestId,
          startedAtMs: session.startedAtMs ?? Date.now(),
          model: session.model ?? realtime.model,
        };
        await endSession(neverConnected);
        endingRef.current = false;
      }
      setError(
        err instanceof DOMException && err.name === "NotAllowedError"
          ? "The microphone is blocked. Allow microphone access and try again — nothing was charged."
          : "Voice chat couldn't connect. Nothing was charged.",
      );
    }
  }

  if (!realtime?.enabled) return null;

  const rate = realtime.usdPerMinute;
  const costSoFarCents = Math.ceil(Math.max(1, Math.ceil(elapsedSeconds / 60)) * rate * 100);
  const live = status === "live";

  return (
    <div className="voice-panel" aria-label="Hands-free voice chat">
      <div className="voice-panel-top">
        <span>
          <strong>Voice chat</strong> — talk hands-free, no typing.{" "}
          {dollars(Math.round(rate * 100))} per minute, billed per started minute, in {realtime.maxMinutes}-minute blocks.
        </span>
        {status === "idle" ? (
          <button type="button" className="btn" onClick={() => void startVoice()} disabled={disabled}>
            Start voice chat
          </button>
        ) : (
          <button type="button" className="btn" onClick={() => void stopVoice()}>
            {status === "starting" ? "Connecting…" : "Stop voice chat"}
          </button>
        )}
      </div>
      {live && (
        <p className="voice-live-line">
          Listening… {formatElapsed(elapsedSeconds)} · about {dollars(costSoFarCents)} so far · stops at{" "}
          {formatElapsed(realtime.maxMinutes * 60)} — start again to keep talking.
        </p>
      )}
      {turns.length > 0 && (
        <div className="voice-transcript" aria-label="Voice transcript">
          {turns.map((turn, i) => (
            <p key={i} className={turn.role === "user" ? "msg-text" : "msg-thinking"}>
              <strong>{turn.role === "user" ? "You" : "Polyagent"}:</strong> {turn.content}
            </p>
          ))}
        </div>
      )}
      {error && <p className="notice">{error}</p>}
      {notice && <p className="notice">{notice}</p>}
    </div>
  );
}
