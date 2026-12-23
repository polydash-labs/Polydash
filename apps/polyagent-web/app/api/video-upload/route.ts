import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, readJson, requireSession } from "@/lib/credits/http";
import {
  MUX_DAILY_CAP, muxConfigured, muxSigningConfigured, createMuxDirectUpload,
  getMuxUpload, getMuxAsset, muxPlayback, countRecentMuxUploads,
  createMuxUploadRecord, getOwnedMuxUpload, updateMuxUploadRecord,
} from "@/lib/mux";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * POST /api/video-upload — large video direct to Mux (signed playback
 * only). Browser PUTs bytes to the returned URL. Requires session,
 * approved=true and consent naming Mux; daily cap per user.
 * GET /api/video-upload?id= — owned upload/asset status + playback.
 */
export async function POST(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    if (!muxConfigured()) return cors(json({ error: "Large upload is not configured yet — nothing uploaded." }, 503));
    const body = (await readJson(request)) as Record<string, unknown>;
    if (body.approved !== true || body.consentMux !== true) {
      return cors(json({ error: "Approve the upload and consent to Mux processing first." }, 400));
    }
    if ((await countRecentMuxUploads(session.userId)) >= MUX_DAILY_CAP) {
      return cors(json({ error: `Daily large-upload cap reached (${MUX_DAILY_CAP}/day). Try tomorrow.` }, 429));
    }
    const created = await createMuxDirectUpload({
      passthrough: session.userId,
      corsOrigin: request.headers.get("origin") || "https://polyagent.cloud",
    });
    if (!created.ok) return cors(json({ error: created.message }, created.reason === "provider_auth" ? 503 : 502));
    const upload = await createMuxUploadRecord({
      userId: session.userId, muxUploadId: created.uploadId,
      fileName: String(body.fileName || "").slice(0, 200),
      fileSizeBytes: Number(body.fileSizeBytes) || undefined,
    });
    return cors(json({ ok: true, upload, uploadUrl: created.uploadUrl,
      note: "Uploading privately to Mux (signed playback)." }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}

export async function GET(request: Request) {
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const id = new URL(request.url).searchParams.get("id");
    if (!id) return cors(json({ ok: true, muxConfigured: muxConfigured(), signingConfigured: muxSigningConfigured() }));
    let upload = await getOwnedMuxUpload(session.userId, id);
    if (!upload) return cors(json({ error: "Upload not found." }, 404));
    if (muxConfigured() && upload.status !== "ready" && upload.status !== "errored") {
      const up = await getMuxUpload(upload.muxUploadId);
      if (up.ok && up.assetId) {
        const asset = await getMuxAsset(up.assetId);
        if (asset.ok) {
          upload = (await updateMuxUploadRecord(session.userId, id,
            { status: asset.status, muxAssetId: up.assetId, playbackId: asset.playbackId || undefined })) || upload;
        }
      } else if (up.ok) {
        upload = (await updateMuxUploadRecord(session.userId, id, { status: up.status })) || upload;
      }
    }
    const playback = upload.status === "ready" ? muxPlayback(upload.playbackId) : null;
    return cors(json({ ok: true, upload, playback }));
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
