import { cors, emptyCors } from "@/lib/account";
import { json } from "@/lib/credits/http";
import { allowedModels } from "@/lib/credits/hosted";

export const runtime = "nodejs";

export function OPTIONS() {
  return emptyCors();
}

/**
 * Models the hosted chat proxy may serve, from
 * POLYAGENT_CREDITS_ALLOWED_MODELS (default: gpt-5.2, gpt-4o-mini). Public
 * config — no auth needed; the chat page's model picker reads this.
 */
export async function GET() {
  const { models, default: defaultModel } = allowedModels(process.env);
  return cors(json({ models, default: defaultModel }));
}
