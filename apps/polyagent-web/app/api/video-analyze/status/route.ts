import { cors, emptyCors, storeUnavailable } from "@/lib/account";
import { getAccountStore } from "@/lib/account-store";
import { json, requireSession } from "@/lib/credits/http";
import { deepgramConfigured, probeDeepgram } from "@/lib/deepgram";
import { probeTwelveLabs, twelvelabsConfigured } from "@/lib/twelvelabs";
import { muxConfigured, muxSigningConfigured } from "@/lib/mux";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * GET /api/video-analyze/status — public configured flags so the UI can
 * show/hide analysis (TwelveLabs) and transcription (Deepgram).
 * Top-level `configured` stays the TwelveLabs flag for compatibility.
 * With ?probe=1 and a valid session it also runs authenticated auth
 * probes (TwelveLabs GET /indexes, Deepgram GET /v1/projects); keys
 * themselves are never returned.
 */
export async function GET(request: Request) {
  const configured = twelvelabsConfigured();
  const deepgram = deepgramConfigured();
  const probe = new URL(request.url).searchParams.get("probe");
  if (probe !== "1" && probe !== "true") {
    return cors(
      json({
        ok: true,
        configured,
        twelvelabs: { configured },
        deepgram: { configured: deepgram },
        mux: { configured: muxConfigured(), signedPlayback: true, signingConfigured: muxSigningConfigured() },
      }),
    );
  }
  try {
    const store = await getAccountStore();
    const { session, error } = await requireSession(store, request);
    if (error || !session) return cors(error ?? json({ error: "Sign in again." }, 401));
    const [twelvelabsProbe, deepgramProbe] = await Promise.all([
      probeTwelveLabs(),
      probeDeepgram(),
    ]);
    return cors(
      json({
        ok: true,
        configured: twelvelabsProbe.configured,
        twelvelabs: { configured: twelvelabsProbe.configured },
        deepgram: { configured: deepgramProbe.configured },
        probe: { ok: twelvelabsProbe.ok, error: twelvelabsProbe.error },
        probes: {
          twelvelabs: { ok: twelvelabsProbe.ok, error: twelvelabsProbe.error },
          deepgram: { ok: deepgramProbe.ok, error: deepgramProbe.error },
        },
      }),
    );
  } catch (err) {
    return cors(storeUnavailable(err));
  }
}
