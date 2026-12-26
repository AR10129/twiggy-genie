import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { generateId } from "ai";
import { asResult, asStream, nextStep, readPrompt, type LoadSituation } from "./backup/model";
import { codeCanAnswer } from "./simple";

/** Remembers how the AI turned a sentence into search filters. Never a result, a price or an order. */
export interface FilterCache {
  get(sentence: string): Promise<Record<string, unknown> | null>;
  set(sentence: string, filters: Record<string, unknown>): Promise<void>;
}

export const RULES = "rules";

/**
 * Asks code first at every step, and the AI only when code is not sure. Both use the same tools, so the
 * consent gate and the guardrails do not depend on who answered.
 */
export function codeFirst(load: LoadSituation, ai: LanguageModelV4, { onUse = () => {}, cache }: { onUse?: (id: string) => void; cache?: FilterCache } = {}): LanguageModelV4 {
  /** Returns a coded step, or the sentence whose filters are worth remembering, or neither. */
  async function decide({ prompt }: LanguageModelV4CallOptions) {
    const { turns, results } = readPrompt(prompt);
    const now = { ...(await load()), turns };
    if (codeCanAnswer(now, results.length)) return { step: nextStep(now, results) };

    // Only an opening message means the same thing every time. Later ones lean on the chat and the cart.
    const { said, calls } = turns.at(-1)!;
    if (!cache || turns.length > 1 || calls.length || results.length || now.cart.items.length) return {};
    const input = await cache.get(said);
    // This id has no code prefix: the search counts as the AI's, because the AI chose the filters.
    return input
      ? { step: { type: "tool-call" as const, toolCallId: `remembered-${generateId()}`, toolName: "search_restaurants", input: JSON.stringify(input) } }
      : { sentence: said };
  }

  return {
    specificationVersion: "v4",
    provider: "twiggy",
    modelId: "code-first",
    supportedUrls: {},
    async doGenerate(options) {
      const { step } = await decide(options);
      if (!step) return ai.doGenerate(options);
      onUse(RULES);
      return asResult(step);
    },
    async doStream(options) {
      const { step, sentence } = await decide(options);
      if (step) {
        onUse(RULES);
        return { stream: asStream(step) };
      }
      const answer = await ai.doStream(options);
      return cache && sentence ? { ...answer, stream: answer.stream.pipeThrough(remember(cache, sentence)) } : answer;
    },
  };
}

/** Saves the filters when the AI's first step was one search and nothing else. */
function remember(cache: FilterCache, sentence: string) {
  const calls: { toolName: string; input: string }[] = [];
  return new TransformStream<LanguageModelV4StreamPart, LanguageModelV4StreamPart>({
    transform(part, controller) {
      if (part.type === "tool-call") calls.push(part);
      controller.enqueue(part);
    },
    async flush() {
      const [only] = calls;
      if (calls.length !== 1 || only!.toolName !== "search_restaurants") return;
      try {
        await cache.set(sentence, JSON.parse(only!.input));
      } catch (error) {
        console.warn("Could not remember the filters", error);
      }
    },
  });
}
