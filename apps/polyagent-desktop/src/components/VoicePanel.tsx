import { useEffect, useRef, useState } from "react";
import { BUILTIN_TOOLS } from "../lib/builtins";
import type { ToolDefinition } from "../lib/router";
import {
  REALTIME_URL,
  appendAudioEvent,
  audioConstraints,
  buildSessionUpdate,
  continuationEvents,
  downsample,
  effectFromVoiceEvent,
  floatToPcm16Base64,
  noteVoiceEffect,
  pcm16Base64ToFloat32,
  realtimeSubprotocol,
  type VoiceFunctionCall,
} from "../lib/voice";

export function VoicePanel(props: {
  voice: string;
  micDeviceId: string;
  instructions: string;
  tools: ToolDefinition[];
  webSearch: boolean;
  xSearch: boolean;
  mint: () => Promise<string>;
  answerTool: (call: VoiceFunctionCall) => Promise<string>;
  onLine: (role: "user" | "assistant", text: string) => void;
  onClose: () => void;
}) {
  const [status, setStatus] = useState("Connecting…");
  const [lines, setLines] = useState<Array<{ role: "user" | "assistant"; text: string }>>([]);
  const [error, setError] = useState<string | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const audio = new AudioContext({ sampleRate: 24000 });
    let socket: WebSocket | null = null;
    let stream: MediaStream | null = null;
    let processor: ScriptProcessorNode | null = null;
    let closed = false;
    let pending: VoiceFunctionCall[] = [];
    let assistant = "";
    let userText = "";
    let nextPlay = 0;
    const stop = () => {
      closed = true;
      processor?.disconnect();
      stream?.getTracks().forEach((track) => track.stop());
      socket?.close();
      void audio.close();
    };

    void (async () => {
      try {
        const token = await propsRef.current.mint();
        if (closed) return;
        stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints(propsRef.current.micDeviceId) });
        socket = new WebSocket(REALTIME_URL, [realtimeSubprotocol(token)]);
        socket.addEventListener("open", () => {
          setStatus("Listening");
          socket?.send(JSON.stringify(buildSessionUpdate({
            voice: propsRef.current.voice,
            instructions: propsRef.current.instructions,
            tools: [...BUILTIN_TOOLS, ...propsRef.current.tools],
            webSearch: propsRef.current.webSearch,
            xSearch: propsRef.current.xSearch,
          })));
          const source = audio.createMediaStreamSource(stream as MediaStream);
          processor = audio.createScriptProcessor(4096, 1, 1);
          const mute = audio.createGain();
          mute.gain.value = 0;
          processor.onaudioprocess = (event) => {
            if (socket?.readyState !== WebSocket.OPEN) return;
            const samples = downsample(event.inputBuffer.getChannelData(0), audio.sampleRate, 24000);
            socket.send(JSON.stringify(appendAudioEvent(floatToPcm16Base64(samples))));
          };
          source.connect(processor);
          processor.connect(mute);
          mute.connect(audio.destination);
        });
        socket.addEventListener("message", (message) => {
          if (typeof message.data !== "string") return;
          let effect;
          try {
            effect = effectFromVoiceEvent(JSON.parse(message.data) as unknown);
          } catch {
            return;
          }
          if (effect.type === "audio") {
            const samples = pcm16Base64ToFloat32(effect.pcm16Base64);
            const buffer = audio.createBuffer(1, Math.max(1, samples.length), 24000);
            buffer.getChannelData(0).set(samples);
            const node = audio.createBufferSource();
            node.buffer = buffer;
            node.connect(audio.destination);
            const startAt = Math.max(audio.currentTime, nextPlay);
            node.start(startAt);
            nextPlay = startAt + buffer.duration;
          } else           if (effect.type === "user") {
            userText = effect.text;
            setLines((current) => upsert(current, "user", effect.text));
          } else if (effect.type === "assistant") {
            assistant = effect.text;
            setLines((current) => upsert(current, "assistant", effect.text));
          }
          if (effect.type === "done") {
            if (userText.trim()) propsRef.current.onLine("user", userText);
            if (assistant.trim()) propsRef.current.onLine("assistant", assistant);
            userText = "";
            assistant = "";
          }
          if (effect.type === "tool" || effect.type === "done") {
            const noted = noteVoiceEffect(pending, effect);
            pending = noted.pending;
            if (!noted.flush) return;
            const calls = pending;
            pending = [];
            void (async () => {
              const outputs = [];
              for (const call of calls) {
                outputs.push({ callId: call.callId, output: await propsRef.current.answerTool(call) });
              }
              for (const event of continuationEvents(outputs)) socket?.send(JSON.stringify(event));
            })();
          }
        });
        socket.addEventListener("error", () => setError("The voice connection failed."));
        socket.addEventListener("close", () => {
          if (!closed) setStatus("Disconnected");
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : "Voice could not start.");
        setStatus("Stopped");
      }
    })();

    return stop;
  }, []);

  return (
    <section className="voice-panel">
      <div className="row">
        <strong>Hands-free</strong>
        <span>{status}</span>
        <button className="stop" type="button" onClick={props.onClose}>Stop</button>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="voice-lines">
        {lines.length === 0 && <p>Speak when you are ready. Tools that change anything still wait for approval.</p>}
        {lines.map((line, index) => (
          <p key={`${line.role}-${index}`}><b>{line.role === "user" ? "You" : "Polyagent"}.</b> {line.text}</p>
        ))}
      </div>
    </section>
  );
}

function upsert(lines: Array<{ role: "user" | "assistant"; text: string }>, role: "user" | "assistant", text: string) {
  const next = lines.slice();
  const last = next[next.length - 1];
  if (last?.role === role) next[next.length - 1] = { role, text };
  else next.push({ role, text });
  return next;
}
