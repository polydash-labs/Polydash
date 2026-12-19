import { cors, emptyCors } from "@/lib/account";
import { json } from "@/lib/credits/http";
import { allowedModels } from "@/lib/credits/hosted";
import { realtimePricing } from "@/lib/credits/realtime";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * Models the hosted chat proxy may serve, from
 * POLYAGENT_CREDITS_ALLOWED_MODELS (default: gpt-6.2-sol, gpt-6.3-astra Max power, gpt-6-luna economy). Public
 * config — no auth needed; the chat page's model picker reads this.
 * Also reports hands-free realtime voice availability and its
 * per-minute rate, so the chat page shows the voice panel only when
 * the flag is on and discloses the exact rate before starting.
 */
export async function GET() {
  const { models, default: defaultModel } = allowedModels(process.env);
  const realtime = realtimePricing(process.env);
  return cors(json({
    models,
    default: defaultModel,
    realtime: {
      enabled: realtime.enabled && realtime.usdPerMinute > 0,
      usdPerMinute: realtime.usdPerMinute,
      maxMinutes: realtime.maxMinutes,
      model: realtime.model,
    },
  }));
}
