import { describe, expect, it } from "vitest";
import {
  appendAudioEvent,
  audioConstraints,
  buildSessionUpdate,
  buildTtsRequest,
  clampSpeed,
  continuationEvents,
  DEFAULT_VOICE,
  effectFromVoiceEvent,
  mintClientSecret,
  noteVoiceEffect,
  parseClientSecret,
  parseTranscript,
  REALTIME_URL,
  realtimeSubprotocol,
  settleVoiceCall,
  STT_MODEL,
  transcribeAudio,
} from "./voice";

describe("voice requests", () => {
  it("builds text-to-speech with eve, clamped speed, and no key in the body", () => {
    const { url, body } = buildTtsRequest({ text: "Hello there", voiceId: "Ara", speed: 4 });
    expect(url).toBe("https://api.x.ai/v1/tts");
    expect(body).toEqual({ text: "Hello there", voice_id: "ara", language: "en", speed: 1.5 });
    expect(clampSpeed(0.1)).toBe(0.7);
    expect(buildTtsRequest({ text: "Hi", voiceId: "not a voice!" }).body.voice_id).toBe(DEFAULT_VOICE);
    expect(JSON.stringify(body)).not.toContain("test-key");
  });

  it("parses a transcript and posts grok-voice-transcribe-2.0 without the key in the form", async () => {
    expect(parseTranscript({ text: " Hello ", language: "en" })).toBe("Hello");
    let auth = "";
    let model = "";
    const text = await transcribeAudio({
      apiKey: "test-key",
      audio: new Blob(["audio"], { type: "audio/webm" }),
      fetchImpl: async (url, init) => {
        expect(String(url)).toBe("https://api.x.ai/v1/stt");
        auth = (init?.headers as Record<string, string>).Authorization;
        model = String((init?.body as FormData).get("model"));
        expect(String(init?.body)).not.toContain("test-key");
        return new Response(JSON.stringify({ text: "what happened today" }), { status: 200 });
      },
    });
    expect(auth).toBe("Bearer test-key");
    expect(model).toBe(STT_MODEL);
    expect(text).toBe("what happened today");
  });

  it("mints a client secret and connects with the documented subprotocol", async () => {
    expect(parseClientSecret({ secret: { value: "ek_test" } })).toBe("ek_test");
    expect(realtimeSubprotocol("ek_test")).toBe("xai-client-secret.ek_test");
    expect(REALTIME_URL).toBe("wss://api.x.ai/v1/realtime?model=grok-voice-latest");
    let body = "";
    const token = await mintClientSecret({
      apiKey: "test-key",
      fetchImpl: async (url, init) => {
        expect(String(url)).toBe("https://api.x.ai/v1/realtime/client_secrets");
        body = String(init?.body);
        expect((init?.headers as Record<string, string>).Authorization).toBe("Bearer test-key");
        expect(body).not.toContain("test-key");
        return new Response(JSON.stringify({ secret: { value: "ek_live" } }), { status: 200 });
      },
    });
    expect(token).toBe("ek_live");
    expect(JSON.parse(body)).toEqual({ expires_after: { seconds: 300 } });
  });

  it("configures a realtime session and reads stream events", () => {
    const update = buildSessionUpdate({
      voice: "eve",
      instructions: "Be brief.",
      webSearch: true,
      xSearch: false,
      tools: [{ name: "memory_search", description: "Search notes", parameters: { type: "object", properties: {} } }],
    });
    expect(update.type).toBe("session.update");
    const session = update.session as { voice: string; tools: Array<{ type: string; name?: string }> };
    expect(session.voice).toBe("eve");
    expect(session.tools.map((tool) => tool.type)).toEqual(["web_search", "function"]);
    expect(appendAudioEvent("AQID")).toEqual({ type: "input_audio_buffer.append", audio: "AQID" });
    expect(effectFromVoiceEvent({ type: "response.output_audio.delta", delta: "AQID" })).toEqual({ type: "audio", pcm16Base64: "AQID" });
    expect(effectFromVoiceEvent({ type: "conversation.item.input_audio_transcription.updated", transcript: "hello" })).toEqual({ type: "user", text: "hello" });
    expect(effectFromVoiceEvent({ type: "response.output_audio_transcript.done", transcript: "Sure." })).toEqual({ type: "assistant", text: "Sure." });
    const call = effectFromVoiceEvent({
      type: "response.function_call_arguments.done",
      name: "memory_write",
      call_id: "call_1",
      arguments: "{\"title\":\"Name\",\"body\":\"Jon\"}",
    });
    expect(call).toEqual({
      type: "tool",
      call: { name: "memory_write", callId: "call_1", arguments: "{\"title\":\"Name\",\"body\":\"Jon\"}" },
    });
    expect(effectFromVoiceEvent({ type: "response.done" })).toEqual({ type: "done" });
    const noted = noteVoiceEffect([], { type: "tool", call: { name: "memory_search", callId: "c", arguments: "{}" } });
    expect(noted.flush).toBe(false);
    expect(noteVoiceEffect(noted.pending, { type: "done" }).flush).toBe(true);
  });

  it("does not execute a voice tool the user denies", async () => {
    let ran = false;
    const settled = await settleVoiceCall({
      call: { name: "memory_write", callId: "call_1", arguments: "{\"title\":\"Name\",\"body\":\"Jon\"}" },
      approve: async () => false,
      execute: async () => {
        ran = true;
        return "saved";
      },
    });
    expect(ran).toBe(false);
    expect(settled.executed).toBe(false);
    expect(settled.output).toMatch(/denied/i);
    const events = continuationEvents([{ callId: "call_1", output: settled.output }]);
    expect(events[0]).toMatchObject({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: "call_1" },
    });
    expect(events[1]).toEqual({ type: "response.create" });
    expect(JSON.stringify(events)).not.toContain("saved");
  });

  it("uses the chosen microphone when one is set", () => {
    expect(audioConstraints("")).toMatchObject({ echoCancellation: true });
    expect(audioConstraints("")).not.toHaveProperty("deviceId");
    expect(audioConstraints("mic-1").deviceId).toEqual({ exact: "mic-1" });
  });
});
