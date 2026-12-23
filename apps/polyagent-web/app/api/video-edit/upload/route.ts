import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, requireSession } from "@/lib/credits/http";
import { VIDEO_UPLOAD_MAX_BYTES, VIDEO_UPLOAD_TYPES } from "@/lib/video-edit";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * POST /api/video-edit/upload — Vercel Blob client-upload token.
 * The browser uploads the file directly to Blob (no 4.5 MB function
 * body limit); this route only authorizes, session-gated, with
 * video type + 200 MB caps. Needs BLOB_READ_WRITE_TOKEN in Vercel.
 */
export async function POST(request: Request) {
  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      return cors(json({ error: "Video upload is not configured yet (BLOB_READ_WRITE_TOKEN missing)." }, 503));
    }
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const body = (await request.json()) as HandleUploadBody;
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith("video-edit/")) {
          throw new Error("Invalid upload path.");
        }
        return {
          allowedContentTypes: [...VIDEO_UPLOAD_TYPES],
          maximumSizeInBytes: VIDEO_UPLOAD_MAX_BYTES,
          addRandomSuffix: true,
          tokenPayload: JSON.stringify({ userId: session.userId }),
        };
      },
      onUploadCompleted: async () => {
        // Job rows are created at render-approval time with the Blob URL.
      },
    });
    return cors(json(result));
  } catch (err) {
    if (err instanceof Error && /Invalid upload path/.test(err.message)) {
      return cors(json({ error: err.message }, 400));
    }
    return cors(storeUnavailable(err));
  }
}
