import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { TwiggyError } from "@/commerce/types";

const DEFAULT_MODELS = "google/gemini-3.5-flash-lite,google/gemini-3.8-flash,groq/openai/gpt-oss-120b";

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
export function withFallback(models: LanguageModelV4[], onUse: (modelId: string) => void = () => {}): LanguageModelV4 {
  const [primary] = models;
  if (!primary) throw new TwiggyError("NO_MODEL", "Genie has no AI model configured. Set GOOGLE_API_KEY (see .env.example).");

  async function firstSuccess<T>(call: (model: LanguageModelV4) => PromiseLike<T>): Promise<T> {
    let lastError: unknown;
    for (const model of models) {
      try {
        const result = await call(model);
        onUse(model.modelId);
        return result;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") throw error;
        console.warn(`${model.modelId} failed, trying the next model:`, error instanceof Error ? error.message : error);
        lastError = error;
      }
    }
    throw lastError;
  }

  return {
    specificationVersion: "v4",
    provider: primary.provider,
    modelId: primary.modelId,
    supportedUrls: {},
    doGenerate: (options) => firstSuccess((model) => model.doGenerate(options)),
    doStream: (options) => firstSuccess((model) => model.doStream(options)),
  };
}

/** `onUse` reports which model really answered, so evals can price it honestly. */
export function genieModel(onUse?: (modelId: string) => void): LanguageModelV4 {
  const specs = (process.env.GENIE_MODELS || DEFAULT_MODELS).split(",");
  return withFallback(specs.map(createModel).filter((model) => model !== null), onUse);
}
