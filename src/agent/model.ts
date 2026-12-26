import { createGoogle } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { streamFrom } from "./stream";

const DEFAULT_MODELS = "google/gemini-3.5-flash-lite,groq/openai/gpt-oss-120b,google/gemini-3.8-flash";

/** An overloaded model can hang instead of failing, before its answer or halfway through. Move on after this long without news. */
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
export function withFallback(models: LanguageModelV4[], onUse: (modelId: string) => void = () => {}, timeoutMs = START_TIMEOUT_MS): LanguageModelV4 {
  const rest = (model: LanguageModelV4, error: unknown) => {
    console.warn(`${model.modelId} failed, trying the next model:`, error instanceof Error ? error.message.split("\n")[0] : error);
    restingUntil.set(model.modelId, Date.now() + REST_MS);
  };

  async function firstSuccess<T>(candidates: LanguageModelV4[], userSignal: AbortSignal | undefined, call: (model: LanguageModelV4, abortSignal: AbortSignal) => PromiseLike<T>) {
    const awake = candidates.filter((model) => (restingUntil.get(model.modelId) ?? 0) < Date.now());
    let lastError: unknown = new Error("No model left to try");
    for (const model of awake.length ? awake : candidates) {
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
      try {
        const result = await call(model, userSignal ? AbortSignal.any([userSignal, timeout.signal]) : timeout.signal);
        onUse(model.modelId);
        return { result, model };
      } catch (error) {
        if (userSignal?.aborted) throw error;
        rest(model, error);
        lastError = error;
      } finally {
        clearTimeout(timer); // The answer has started. relay() watches the rest of it.
      }
    }
    throw lastError;
  }

  /** Passes a stream on. If it stalls, breaks or says nothing, the next model answers instead. */
  async function* relay(options: LanguageModelV4CallOptions, first: Awaited<ReturnType<typeof start>>): AsyncGenerator<LanguageModelV4StreamPart> {
    let { result, model } = first;
    let candidates = models;
    for (let attempt = 0; ; attempt += 1) {
      const reader = result.stream.getReader();
      const openText = new Set<string>();
      let said = false;
      let calledTool = false;
      try {
        for (;;) {
          const { done, value: part } = await within(timeoutMs, reader.read());
          if (done) throw new Error("the answer ended early");
          if (part.type === "error") throw part.error;
          if (part.type === "finish" && !said && !calledTool) throw new Error("empty answer");
          // Half-written tool input is useless if the model dies, so only complete tool calls go through.
          if (part.type.startsWith("tool-input-") || (attempt && part.type === "stream-start")) continue;
          if (part.type === "tool-call") calledTool = true;
          if (part.type === "text-start" || part.type === "text-delta" || part.type === "text-end") {
            const id = `${attempt}-${part.id}`;
            if (part.type === "text-start") openText.add(id);
            if (part.type === "text-delta" && part.delta.trim()) said = true;
            if (part.type === "text-end") openText.delete(id);
            yield { ...part, id };
          } else yield part;
          if (part.type === "finish") return;
        }
      } catch (error) {
        reader.cancel(error).catch(() => {});
        if (options.abortSignal?.aborted) throw error;
        for (const id of openText) yield { type: "text-end", id };
        if (calledTool) {
          // The tool call is complete, so the turn can go on from its result.
          return yield { type: "finish", finishReason: { unified: "tool-calls", raw: undefined }, usage: NO_USAGE };
        }
        rest(model, error);
        candidates = candidates.slice(candidates.indexOf(model) + 1);
        ({ result, model } = await start(options, candidates));
      }
    }
  }

  const start = (options: LanguageModelV4CallOptions, candidates = models) =>
    firstSuccess(candidates, options.abortSignal, (model, abortSignal) => model.doStream({ ...options, abortSignal }));

  return {
    specificationVersion: "v4",
    provider: "twiggy",
    modelId: "fallback",
    supportedUrls: {},
    doGenerate: async (options) =>
      (await firstSuccess(models, options.abortSignal, (model, abortSignal) => model.doGenerate({ ...options, abortSignal }))).result,
    async doStream(options) {
      const first = await start(options);
      return { ...first.result, stream: streamFrom(relay(options, first)) };
    },
  };
}

const NO_USAGE = { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } };

function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`stalled for ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** The AI models that have an API key, best first. May be empty: GENIE_MODELS=none runs Genie on the backup alone. */
export const configuredModels = (): LanguageModelV4[] =>
  (process.env.GENIE_MODELS || DEFAULT_MODELS).split(",").map(createModel).filter((model) => model !== null);
