import { describe, expect, it } from "vitest";
import { getProvider } from "./router";
import {
  curatedModelsFor,
  fallbackModelFor,
  fetchProviderModels,
  HOSTED_MODELS,
  rateForModel,
} from "./models";

describe("models", () => {
  it("lists the default model first for each provider", () => {
    expect(curatedModelsFor("xai")[0]).toBe("grok-4.7");
    expect(curatedModelsFor("openai")).toContain("gpt-6-luna");
    // Retiring Jan 14, 2027 (GPT-4 family) and shut down Dec 11, 2026
    // (gpt-5 line): none of these may be offered or fallen back to.
    for (const dead of ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini", "gpt-5-mini"]) {
      expect(curatedModelsFor("openai")).not.toContain(dead);
    }
    expect(curatedModelsFor("openrouter")).not.toContain("openai/gpt-4o-mini");
    expect(curatedModelsFor("openrouter")).not.toContain("openai/gpt-5");
    expect(curatedModelsFor("openrouter")[0]).toBe("x-ai/grok-4.7");
    expect(HOSTED_MODELS).toEqual(["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6-luna"]);
  });

  it("falls back to an older model on the same provider", () => {
    expect(fallbackModelFor("xai")).toBe("grok-4");
    expect(fallbackModelFor("openai")).toBe("gpt-6-luna");
    expect(fallbackModelFor("openrouter")).toBe("openai/gpt-6-luna");
    expect(fallbackModelFor("custom")).toBe("");
    expect(fallbackModelFor("xai")).not.toBe("grok-4.7");
  });

  it("ships estimated rates from public pricing for the default models", () => {
    expect(rateForModel("xai", "grok-4.7")).toEqual({ usdPerMillionInput: 2, usdPerMillionOutput: 6 });
    expect(rateForModel("openai", "gpt-4o")).toEqual({ usdPerMillionInput: 2.5, usdPerMillionOutput: 10 });
    expect(rateForModel("openai", "gpt-5.2")).toEqual({ usdPerMillionInput: 1.75, usdPerMillionOutput: 14 });
    expect(rateForModel("openai", "gpt-6-luna")).toEqual({ usdPerMillionInput: 0.1, usdPerMillionOutput: 0.5 });
    expect(rateForModel("openrouter", "openai/gpt-6-luna")).toEqual({ usdPerMillionInput: 0.1, usdPerMillionOutput: 0.5 });
    expect(rateForModel("openrouter", "x-ai/grok-4.7")).toEqual({ usdPerMillionInput: 1.6, usdPerMillionOutput: 4.8 });
    expect(rateForModel("xai", "grok-unknown")).toBeNull();
    expect(rateForModel("xai", "")).toBeNull();
  });

  it("reads /models when a key exists and falls back to the curated list otherwise", async () => {
    const listed = await fetchProviderModels({
      provider: getProvider("openai"),
      apiKey: "key",
      fetchImpl: (async () =>
        new Response(JSON.stringify({ data: [{ id: "gpt-5" }, { id: "gpt-4o" }, { id: "gpt-4o" }] }), { status: 200 })) as typeof fetch,
    });
    expect(listed).toEqual(["gpt-5", "gpt-4o"]);

    const keyless = await fetchProviderModels({ provider: getProvider("openai") });
    expect(keyless).toEqual(curatedModelsFor("openai"));

    const failing = await fetchProviderModels({
      provider: getProvider("openai"),
      apiKey: "key",
      fetchImpl: (async () => new Response("nope", { status: 500 })) as typeof fetch,
    });
    expect(failing).toEqual(curatedModelsFor("openai"));
  });
});
