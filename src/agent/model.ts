import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4 } from "@ai-sdk/provider";

const DEFAULT_MODELS = "google/gemini-3.5-flash-lite,google/gemini-3.8-flash,groq/openai/gpt-oss-120b";

/** An overloaded model can hang instead of failing. Move on if it has not started answering by then. */
const START_TIMEOUT_MS = 10_000;

/** Creates "provider/model", or null when that provider has no API key. */
function createModel(spec: string): LanguageModelV4 | null {
  const [provider, ...rest] = spec.trim().split("/");
  const id = rest.join("/");
  const { GOOGLE_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, OPENROUTER_BASE_URL } = process.env;
  if (provider === "google" && GOOGLE_API_KEY) return createGoogle({ apiKey: GOOGLE_API_KEY })(id);
  if (provider === "groq" && GROQ_API_KEY) return createGroq({ apiKey: GROQ_API_KEY })(id);
  if (provider === "openrouter" && OPENROUTER_API_KEY) {
    return createOpenAICompatible({ name: "openrouter", baseURL: OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1", apiKey: OPENROUTER_API_KEY, includeUsage: true })(id);
  }
  return null;
}

/** Models that failed a moment ago, and when to try them again. Without this, every step would wait for them again. */
const restingUntil = new Map<string, number>();
const REST_MS = 30_000;

/** One model that tries each candidate in turn. In the app the last one is the rule-based backup, which cannot fail. */
export function withFallback(models: LanguageModelV4[], onUse: (modelId: string) => void = () => {}, startTimeoutMs = START_TIMEOUT_MS): LanguageModelV4 {
  async function firstSuccess<T>(userSignal: AbortSignal | undefined, call: (model: LanguageModelV4, abortSignal: AbortSignal) => PromiseLike<T>): Promise<T> {
    const awake = models.filter((model) => (restingUntil.get(model.modelId) ?? 0) < Date.now());
    let lastError: unknown;
    for (const model of awake.length ? awake : models) {
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(new Error(`no answer within ${startTimeoutMs} ms`)), startTimeoutMs);
      try {
        const result = await call(model, userSignal ? AbortSignal.any([userSignal, timeout.signal]) : timeout.signal);
        onUse(model.modelId);
        return result;
      } catch (error) {
        if (userSignal?.aborted) throw error;
        console.warn(`${model.modelId} failed, trying the next model:`, error instanceof Error ? error.message.split("\n")[0] : error);
        restingUntil.set(model.modelId, Date.now() + REST_MS);
        lastError = error;
      } finally {
        clearTimeout(timer); // The answer has started, so a long stream is not cut off.
      }
    }
    throw lastError;
  }

  return {
    specificationVersion: "v4",
    provider: "twiggy",
    modelId: "fallback",
    supportedUrls: {},
    doGenerate: (options) => firstSuccess(options.abortSignal, (model, abortSignal) => model.doGenerate({ ...options, abortSignal })),
    doStream: (options) => firstSuccess(options.abortSignal, (model, abortSignal) => model.doStream({ ...options, abortSignal })),
  };
}

/** The AI models that have an API key, best first. May be empty: GENIE_MODELS=none runs Genie on the backup alone. */
export const configuredModels = (): LanguageModelV4[] =>
  (process.env.GENIE_MODELS || DEFAULT_MODELS).split(",").map(createModel).filter((model) => model !== null);
