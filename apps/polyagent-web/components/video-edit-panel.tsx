"use client";

/**
 * Video edit panel for Polyagent chat: upload a clip (direct to
 * Vercel Blob), set trim/caption/title/aspect, preview the spec,
 * approve, render via Shotstack, poll, play/download the output.
 * Also: ask a question about the uploaded clip and analyze it with
 * TwelveLabs (Pegasus) after explicit consent, polling for the
 * AI-generated result.
 */
import { useEffect, useRef, useState } from "react";
import { upload } from "@vercel/blob/client";
import { VIDEO_EDIT_ASPECTS, type VideoEditAspect } from "@/lib/video-edit";

interface Job {
  id: string;
  renderStatus: string;
  renderUrl: string | null;
  renderError: string | null;
  createdAt: number;
}

interface Analysis {
  id: string;
  prompt: string;
  status: string;
  resultText: string | null;
  error: string | null;
  createdAt: number;
}

const ANALYZE_CONSENT =
  "I consent to sending this video to TwelveLabs for AI analysis.";

interface Transcript {
  id: string;
  status: string;
  transcript: string | null;
  utterances: Array<{ start: number; end: number; transcript: string }>;
  srt: string | null;
  vtt: string | null;
  error: string | null;
  createdAt: number;
}

const TRANSCRIBE_CONSENT =
  "I consent to sending this video to Deepgram for transcription.";

function downloadText(filename: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function VideoEditPanel({ token, onClose }: { token: string; onClose: () => void }) {
  const [sourceUrl, setSourceUrl] = useState("");
  const [fileName, setFileName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [trimStart, setTrimStart] = useState(0);
  const [trimEnd, setTrimEnd] = useState("");
  const [caption, setCaption] = useState("");
  const [title, setTitle] = useState("");
  const [aspect, setAspect] = useState<VideoEditAspect>("9:16");
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [question, setQuestion] = useState("");
  const [analyzeConsent, setAnalyzeConsent] = useState(false);
  const [analyzeBusy, setAnalyzeBusy] = useState(false);
  const [analyzeError, setAnalyzeError] = useState("");
  const [analyses, setAnalyses] = useState<Analysis[]>([]);
  const [transcribeConsent, setTranscribeConsent] = useState(false);
  const [transcribeBusy, setTranscribeBusy] = useState(false);
  const [transcribeError, setTranscribeError] = useState("");
  const [transcripts, setTranscripts] = useState<Transcript[]>([]);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const muxFileRef = useRef<HTMLInputElement | null>(null);
  const [muxConsent, setMuxConsent] = useState(false);
  const [muxMsg, setMuxMsg] = useState("");

  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  async function loadJobs() {
    try {
      const res = await fetch("/api/video-edit", { headers });
      const data = await res.json();
      if (res.ok) setJobs(data.jobs ?? []);
    } catch { /* panel stays usable */ }
  }

  async function loadAnalyses() {
    try {
      const res = await fetch("/api/video-analyze", { headers });
      const data = await res.json();
      if (res.ok) setAnalyses(data.analyses ?? []);
    } catch { /* panel stays usable */ }
  }

  async function loadTranscripts() {
    try {
      const res = await fetch("/api/video-transcribe", { headers });
      const data = await res.json();
      if (res.ok) setTranscripts(data.transcripts ?? []);
    } catch { /* panel stays usable */ }
  }

  useEffect(() => { void loadJobs(); void loadAnalyses(); void loadTranscripts(); }, []);
  useEffect(() => {
    if (!jobs.some((j) => ["queued", "fetching", "rendering", "saving"].includes(j.renderStatus))) return;
    const t = setInterval(() => void loadJobs(), 8000);
    return () => clearInterval(t);
  }, [jobs]);
  useEffect(() => {
    if (!analyses.some((a) => ["queued", "processing"].includes(a.status))) return;
    const t = setInterval(() => void loadAnalyses(), 8000);
    return () => clearInterval(t);
  }, [analyses]);

  function resetApproval() { setApproved(false); }

  async function pickFile(file: File | undefined) {
    if (!file) return;
    setError("");
    if (!file.type.startsWith("video/")) { setError("Pick a video file (MP4, MOV, WebM)."); return; }
    if (file.size > 200 * 1024 * 1024) { setError("Video is over the 200 MB cap."); return; }
    setUploading(true);
    setFileName(file.name);
    try {
      const blob = await upload(`video-edit/${Date.now()}-${file.name}`, file, {
        access: "public",
        handleUploadUrl: "/api/video-edit/upload",
        headers: { authorization: `Bearer ${token}` },
      });
      setSourceUrl(blob.url);
      resetApproval();
      setAnalyzeConsent(false);
      setTranscribeConsent(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  }

  async function pickLargeFile(file: File | undefined) {
    if (!file) return;
    if (!muxConsent) { setMuxMsg("Check the Mux consent box first."); return; }
    setUploading(true); setMuxMsg("Preparing private Mux upload…");
    try {
      const res = await fetch("/api/video-upload", { method: "POST", headers,
        body: JSON.stringify({ approved: true, consentMux: true, fileName: file.name, fileSizeBytes: file.size }) });
      const data = await res.json();
      if (!res.ok || !data.uploadUrl) { setMuxMsg(data.error || "Couldn't start the Mux upload."); return; }
      setMuxMsg(`Uploading ${(file.size/1024/1024).toFixed(0)} MB privately to Mux… keep this open.`);
      const put = await fetch(data.uploadUrl, { method: "PUT", body: file });
      setMuxMsg(put.ok ? "Uploaded to Mux ✓ Processing privately (signed playback)." : "Mux upload failed — try again on Wi-Fi.");
    } catch { setMuxMsg("Couldn't upload to Mux. Try again."); }
    finally { setUploading(false); }
  }

  async function render() {
    if (!approved || !sourceUrl) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/video-edit", {
        method: "POST",
        headers,
        body: JSON.stringify({
          approved: true, sourceUrl, trimStart,
          trimEnd: trimEnd === "" ? null : Number(trimEnd),
          caption, title, aspect,
        }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.error ?? "Render failed to start.");
      await loadJobs();
    } catch {
      setError("Render failed to start — check connection.");
    } finally {
      setBusy(false);
    }
  }

  async function analyze() {
    if (!analyzeConsent || !sourceUrl) return;
    setAnalyzeBusy(true);
    setAnalyzeError("");
    try {
      const res = await fetch("/api/video-analyze", {
        method: "POST",
        headers,
        body: JSON.stringify({
          approved: true,
          consent: ANALYZE_CONSENT,
          videoUrl: sourceUrl,
          question,
        }),
      });
      const data = await res.json();
      if (!res.ok) setAnalyzeError(data.error ?? "Analysis failed to start.");
      await loadAnalyses();
    } catch {
      setAnalyzeError("Analysis failed to start — check connection.");
    } finally {
      setAnalyzeBusy(false);
    }
  }

  async function transcribe() {
    if (!transcribeConsent || !sourceUrl) return;
    setTranscribeBusy(true);
    setTranscribeError("");
    try {
      const res = await fetch("/api/video-transcribe", {
        method: "POST",
        headers,
        body: JSON.stringify({
          approved: true,
          consent: TRANSCRIBE_CONSENT,
          videoUrl: sourceUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) setTranscribeError(data.error ?? "Transcription failed.");
      await loadTranscripts();
    } catch {
      setTranscribeError("Transcription failed — check connection.");
    } finally {
      setTranscribeBusy(false);
    }
  }

  return (
    <section className="video-edit-panel" aria-label="Edit video">
      <header>
        <strong>🎬 Edit video</strong>
        <button type="button" className="btn" onClick={onClose} aria-label="Close video editor">✕</button>
      </header>
      <p className="note">Upload a clip, set the edit, approve, render. Renders run on Shotstack; daily cap 10.</p>
      <input ref={fileRef} type="file" accept="video/mp4,video/quicktime,video/webm,video/x-m4v" hidden
        onChange={(e) => void pickFile(e.target.files?.[0])} />
      <button type="button" className="btn" disabled={uploading} onClick={() => fileRef.current?.click()}>
        {uploading ? "Uploading…" : sourceUrl ? `Replace video (${fileName})` : "Upload video"}
      </button>
      {sourceUrl && <video src={sourceUrl} controls playsInline style={{ maxWidth: "100%", maxHeight: 240 }} />}
      <p className="note">Large / long video (over 200 MB): upload privately to Mux with signed playback.</p>
      <label>
        <input type="checkbox" checked={muxConsent} onChange={(e) => setMuxConsent(e.target.checked)} />{" "}
        I consent to Mux private storage/playback of this video
      </label>
      <input ref={muxFileRef} type="file" accept="video/*" hidden
        onChange={(e) => void pickLargeFile(e.target.files?.[0])} />
      <button type="button" className="btn" disabled={uploading || !muxConsent} onClick={() => muxFileRef.current?.click()}>
        Upload large video (Mux)
      </button>
      {muxMsg && <p className="note">{muxMsg}</p>}
      <label>Trim start (sec)
        <input type="number" min={0} value={trimStart} onChange={(e) => { setTrimStart(Number(e.target.value)); resetApproval(); }} />
      </label>
      <label>Trim end (sec, blank = to end)
        <input type="number" min={0} value={trimEnd} onChange={(e) => { setTrimEnd(e.target.value); resetApproval(); }} />
      </label>
      <label>Title overlay
        <input value={title} maxLength={80} onChange={(e) => { setTitle(e.target.value); resetApproval(); }} placeholder="Highlight" />
      </label>
      <label>Caption overlay
        <input value={caption} maxLength={120} onChange={(e) => { setCaption(e.target.value); resetApproval(); }} placeholder="Caption text" />
      </label>
      <label>Aspect
        <select value={aspect} onChange={(e) => { setAspect(e.target.value as VideoEditAspect); resetApproval(); }}>
          {VIDEO_EDIT_ASPECTS.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
      </label>
      {sourceUrl && (
        <p className="note">
          Preview: {trimStart}s → {trimEnd || "end"}, {aspect}
          {title ? `, title “${title}”` : ""}{caption ? `, caption “${caption}”` : ""}
        </p>
      )}
      <label>
        <input type="checkbox" checked={approved} disabled={!sourceUrl}
          onChange={(e) => setApproved(e.target.checked)} />{" "}
        I approve this exact edit for rendering
      </label>
      <button type="button" className="btn btn-primary" disabled={!approved || busy || uploading} onClick={() => void render()}>
        {busy ? "Starting render…" : "Approve & render edit"}
      </button>
      {error && <p className="note" role="alert">{error}</p>}
      <hr />
      <strong>🔍 Analyze with AI</strong>
      <p className="note">
        Ask a question about the uploaded clip. Analysis runs on TwelveLabs
        (Pegasus); daily cap 10. Results are AI-generated — verify before relying on them.
      </p>
      <label>Question about this video
        <input value={question} maxLength={2000}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="What happens in this clip? Key moments and timestamps?" />
      </label>
      <label>
        <input type="checkbox" checked={analyzeConsent} disabled={!sourceUrl}
          onChange={(e) => setAnalyzeConsent(e.target.checked)} />{" "}
        {ANALYZE_CONSENT}
      </label>
      <button type="button" className="btn btn-primary"
        disabled={!sourceUrl || !analyzeConsent || analyzeBusy || uploading}
        onClick={() => void analyze()}>
        {analyzeBusy ? "Starting analysis…" : "Analyze with AI"}
      </button>
      {analyzeError && <p className="note" role="alert">{analyzeError}</p>}
      {analyses.length > 0 && (
        <ul>
          {analyses.map((analysis) => (
            <li key={analysis.id}>
              {new Date(analysis.createdAt).toLocaleString()} — {analysis.status}
              {analysis.error ? ` (${analysis.error})` : ""}
              {analysis.resultText && (
                <div>
                  <p className="note">AI-generated analysis (TwelveLabs Pegasus):</p>
                  <p style={{ whiteSpace: "pre-wrap" }}>{analysis.resultText}</p>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <hr />
      <strong>📝 Transcribe</strong>
      <p className="note">
        Speech-to-text for the uploaded clip via Deepgram (Nova-3); daily cap 10.
        Transcripts are AI-generated — verify names and numbers.
      </p>
      <label>
        <input type="checkbox" checked={transcribeConsent} disabled={!sourceUrl}
          onChange={(e) => setTranscribeConsent(e.target.checked)} />{" "}
        {TRANSCRIBE_CONSENT}
      </label>
      <button type="button" className="btn btn-primary"
        disabled={!sourceUrl || !transcribeConsent || transcribeBusy || uploading}
        onClick={() => void transcribe()}>
        {transcribeBusy ? "Transcribing…" : "Transcribe"}
      </button>
      {transcribeError && <p className="note" role="alert">{transcribeError}</p>}
      {transcripts.length > 0 && (
        <ul>
          {transcripts.map((record) => (
            <li key={record.id}>
              {new Date(record.createdAt).toLocaleString()} — {record.status}
              {record.error ? ` (${record.error})` : ""}
              {record.status === "completed" && (
                <div>
                  <p className="note">AI-generated transcript (Deepgram Nova-3):</p>
                  {record.utterances.length > 0 ? (
                    <ul>
                      {record.utterances.map((u, i) => (
                        <li key={i}>[{clock(u.start)}] {u.transcript}</li>
                      ))}
                    </ul>
                  ) : (
                    <p>{record.transcript || "No speech detected."}</p>
                  )}
                  {record.srt && (
                    <button type="button" className="btn"
                      onClick={() => downloadText("captions.srt", record.srt!, "application/x-subrip")}>
                      Download SRT
                    </button>
                  )}
                  {record.vtt && (
                    <button type="button" className="btn"
                      onClick={() => downloadText("captions.vtt", record.vtt!, "text/vtt")}>
                      Download VTT
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {jobs.length > 0 && (
        <ul>
          {jobs.map((job) => (
            <li key={job.id}>
              {new Date(job.createdAt).toLocaleString()} — {job.renderStatus}
              {job.renderError ? ` (${job.renderError})` : ""}
              {job.renderUrl && (
                <>
                  <video src={job.renderUrl} controls playsInline style={{ maxWidth: "100%", maxHeight: 240 }} />
                  <a href={job.renderUrl} target="_blank" rel="noreferrer">Open / download</a>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
