import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { APICallError } from "ai";
import { TwiggyError } from "@/commerce/types";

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

/** One model that tries each candidate in turn, so a rate limit on one provider does not stop Genie. */
export function withFallback(models: LanguageModelV4[], onUse: (modelId: string) => void = () => {}, startTimeoutMs = START_TIMEOUT_MS): LanguageModelV4 {
  const [primary] = models;
  if (!primary) throw new TwiggyError("NO_MODEL", "Genie has no AI model configured. Set GOOGLE_API_KEY (see .env.example).");

  async function firstSuccess<T>(userSignal: AbortSignal | undefined, call: (model: LanguageModelV4, abortSignal: AbortSignal) => PromiseLike<T>): Promise<T> {
    const errors: unknown[] = [];
    for (const model of models) {
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(new Error(`no answer within ${startTimeoutMs} ms`)), startTimeoutMs);
      try {
        const result = await call(model, userSignal ? AbortSignal.any([userSignal, timeout.signal]) : timeout.signal);
        onUse(model.modelId);
        return result;
      } catch (error) {
        if (userSignal?.aborted) throw error;
        console.warn(`${model.modelId} failed, trying the next model:`, error instanceof Error ? error.message : error);
        errors.push(error);
      } finally {
        clearTimeout(timer); // The answer has started, so a long stream is not cut off.
      }
    }
    // Prefer an error the AI SDK knows it may retry, such as a rate limit.
    throw errors.find((error) => APICallError.isInstance(error) && error.isRetryable) ?? errors[0];
  }

  return {
    specificationVersion: "v4",
    provider: primary.provider,
    modelId: primary.modelId,
    supportedUrls: {},
    doGenerate: (options) => firstSuccess(options.abortSignal, (model, abortSignal) => model.doGenerate({ ...options, abortSignal })),
    doStream: (options) => firstSuccess(options.abortSignal, (model, abortSignal) => model.doStream({ ...options, abortSignal })),
  };
}

/** `onUse` reports which model really answered, so evals can price it honestly. */
export function genieModel(onUse?: (modelId: string) => void): LanguageModelV4 {
  const specs = (process.env.GENIE_MODELS || DEFAULT_MODELS).split(",");
  return withFallback(specs.map(createModel).filter((model) => model !== null), onUse);
}
