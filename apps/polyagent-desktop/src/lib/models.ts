/**
 * Model lists, fallbacks, and estimated BYO cost rates.
 *
 * The model picker lists what the provider reports on GET /v1/models
 * when a key is saved; the curated lists below are the fallback when
 * that read fails, so the picker still works offline or keyless.
 * Rates are estimates from public pricing pages (xAI list Sep 2026:
 * grok-4.7 $2/$6 per 1M tokens; OpenAI list Dec 2026: gpt-5.2 $1.75/$14,
 * gpt-6-luna $0.10/$0.50; OpenRouter grok-4.7 $1.60/$4.80,
 * openai/gpt-6-luna $0.10/$0.50). They are labelled "estimated" in
 * the UI; editing the rates in Settings replaces them for that
 * install. Dec 19, 2026: the GPT-4 family (gpt-4o, gpt-4o-mini,
 * gpt-4.1, gpt-4.1-mini — shutdown Jan 14, 2027) and the already
 * shut-down gpt-5/gpt-5-mini (Dec 11, 2026) left the curated lists
 * and fallbacks for GPT-6 Luna, OpenAI's named GPT-4 replacement;
 * their rates stay below only so existing conversations still show
 * an estimated cost.
 */

import { providerBaseUrl, type PriceRate, type Provider } from "./router";

/** Curated models per provider, used when GET /models cannot be read. */
export const CURATED_MODELS: Record<string, readonly string[]> = {
  xai: ["grok-4.7", "grok-4", "grok-4-fast", "grok-3", "grok-3-mini"],
  openai: ["gpt-5.2", "gpt-6-luna"],
  openrouter: ["x-ai/grok-4.7", "openai/gpt-6-luna", "anthropic/claude-sonnet-4.5", "google/gemini-2.5-pro"],
  custom: [],
};

/**
 * Hosted Poly credits: mirrors the server allowlist default
 * (gpt-6.2-sol default, gpt-6.3-astra Max power, gpt-6-luna economy).
 * Bundled, not server-driven — a server-side model change needs a
 * desktop release to reach installed apps.
 */
export const HOSTED_MODELS: readonly string[] = ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6-luna"];

/**
 * One retry on a different model when the first comes back 503/5xx.
 * The fallback is an older, cheaper model on the same provider, never
 * a different provider — the key and billing stay the same.
 */
export const FALLBACK_MODELS: Record<string, string> = {
  xai: "grok-4",
  openai: "gpt-6-luna",
  openrouter: "openai/gpt-6-luna",
  custom: "",
};

export function fallbackModelFor(providerId: string): string {
  return FALLBACK_MODELS[providerId] ?? "";
}

export function curatedModelsFor(providerId: string): string[] {
  return [...(CURATED_MODELS[providerId] ?? [])];
}

/**
 * Read the provider's model list. Returns the curated list on any
 * failure (no key, unreachable, unexpected shape) — the picker must
 * never go empty because a list read failed.
 */
export async function fetchProviderModels(input: {
  provider: Provider;
  apiKey?: string | null;
  customBaseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<string[]> {
  const curated = curatedModelsFor(input.provider.id);
  if (!input.apiKey) return curated;
  let base: string;
  try {
    base = providerBaseUrl(input.provider, input.customBaseUrl);
  } catch {
    return curated;
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  try {
    const response = await fetchImpl(`${base}/models`, {
      headers: { Authorization: `Bearer ${input.apiKey}` },
    });
    if (!response.ok) return curated;
    const body = (await response.json().catch(() => null)) as { data?: Array<{ id?: unknown }> } | null;
    const ids = (body?.data ?? [])
      .map((entry) => (typeof entry?.id === "string" ? entry.id : ""))
      .filter((id) => id.length > 0);
    if (!ids.length) return curated;
    const seen = new Set<string>();
    return ids.filter((id) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  } catch {
    return curated;
  }
}

/**
 * Estimated USD per 1M tokens, from public pricing. Keyed by
 * "provider:model" first, then by bare model id.
 */
export const ESTIMATED_RATES: Record<string, PriceRate> = {
  "xai:grok-4.7": { usdPerMillionInput: 2, usdPerMillionOutput: 6 },
  "xai:grok-4": { usdPerMillionInput: 3, usdPerMillionOutput: 15 },
  "xai:grok-4-fast": { usdPerMillionInput: 0.2, usdPerMillionOutput: 0.5 },
  "xai:grok-3": { usdPerMillionInput: 3, usdPerMillionOutput: 15 },
  "xai:grok-3-mini": { usdPerMillionInput: 0.3, usdPerMillionOutput: 0.5 },
  "openai:gpt-5.2": { usdPerMillionInput: 1.75, usdPerMillionOutput: 14 },
  "openai:gpt-5": { usdPerMillionInput: 1.25, usdPerMillionOutput: 10 },
  "openai:gpt-6-luna": { usdPerMillionInput: 0.1, usdPerMillionOutput: 0.5 },
  "openai:gpt-5-mini": { usdPerMillionInput: 0.25, usdPerMillionOutput: 2 },
  "openai:gpt-4o": { usdPerMillionInput: 2.5, usdPerMillionOutput: 10 },
  "openai:gpt-4o-mini": { usdPerMillionInput: 0.15, usdPerMillionOutput: 0.6 },
  "openai:gpt-4.1": { usdPerMillionInput: 2, usdPerMillionOutput: 8 },
  "openai:gpt-4.1-mini": { usdPerMillionInput: 0.4, usdPerMillionOutput: 1.6 },
  "openrouter:x-ai/grok-4.7": { usdPerMillionInput: 1.6, usdPerMillionOutput: 4.8 },
  "openrouter:openai/gpt-6-luna": { usdPerMillionInput: 0.1, usdPerMillionOutput: 0.5 },
  "openrouter:openai/gpt-4o-mini": { usdPerMillionInput: 0.15, usdPerMillionOutput: 0.6 },
  "openrouter:openai/gpt-5": { usdPerMillionInput: 1.25, usdPerMillionOutput: 10 },
};

/** Estimated rate for a model, or null when the table has no entry. */
export function rateForModel(providerId: string, model: string): PriceRate | null {
  const name = model.trim();
  if (!name) return null;
  return ESTIMATED_RATES[`${providerId}:${name}`] ?? ESTIMATED_RATES[name] ?? null;
}
