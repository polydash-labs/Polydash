"use client";

/**
 * Video edit panel for Polyagent chat: upload a clip (direct to
 * Vercel Blob), set trim/caption/title/aspect, preview the spec,
 * approve, render via Shotstack, poll, play/download the output.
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
  const fileRef = useRef<HTMLInputElement | null>(null);

  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  async function loadJobs() {
    try {
      const res = await fetch("/api/video-edit", { headers });
      const data = await res.json();
      if (res.ok) setJobs(data.jobs ?? []);
    } catch { /* panel stays usable */ }
  }

  useEffect(() => { void loadJobs(); }, []);
  useEffect(() => {
    if (!jobs.some((j) => ["queued", "fetching", "rendering", "saving"].includes(j.renderStatus))) return;
    const t = setInterval(() => void loadJobs(), 8000);
    return () => clearInterval(t);
  }, [jobs]);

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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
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
