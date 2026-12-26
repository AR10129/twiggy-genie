import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4GenerateResult, LanguageModelV4StreamPart, LanguageModelV4Text, LanguageModelV4ToolCall } from "@ai-sdk/provider";
import { generateId } from "ai";
import { streamFrom } from "../stream";
import { BACKUP } from "./name";
import { planReply, type PastCall, type Situation, type ToolOutput } from "./plan";

const PREFIX = "code-";

export type LoadSituation = () => Promise<Omit<Situation, "turns">>;
type Step = LanguageModelV4Text | LanguageModelV4ToolCall;

/** The plan is deterministic, so replaying the results so far brings it to the next step. */
export function nextStep(now: Situation, results: ToolOutput[]): Step {
  const plan = planReply(now);
  let step = plan.next();
  for (const output of results) if (!step.done) step = plan.next(output);
  return step.done
    ? { type: "text", text: step.value }
    : { type: "tool-call", toolCallId: PREFIX + generateId(), toolName: step.value.tool, input: JSON.stringify(step.value.input) };
}

/** Dresses a coded step as a model's answer. It costs no tokens. */
export const asResult = (step: Step): LanguageModelV4GenerateResult => ({
  content: [step],
  finishReason: { unified: step.type === "text" ? "stop" : "tool-calls", raw: undefined },
  usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
  warnings: [],
});

export function asStream(step: Step): ReadableStream<LanguageModelV4StreamPart> {
  const { finishReason, usage } = asResult(step);
  const body: LanguageModelV4StreamPart[] = step.type === "text"
    ? [{ type: "text-start", id: "1" }, { type: "text-delta", id: "1", delta: step.text }, { type: "text-end", id: "1" }]
    : [step];
  return streamFrom<LanguageModelV4StreamPart>([{ type: "stream-start", warnings: [] }, ...body, { type: "finish", finishReason, usage }]);
}

/**
 * Dresses the coded answers as a language model, last in the fallback list. They therefore run through
 * the same tool loop, consent gate and trace as a real model, and nothing can fail after them.
 */
export function backupModel(load: LoadSituation): LanguageModelV4 {
  async function answer({ prompt }: LanguageModelV4CallOptions): Promise<Step> {
    const { turns, results } = readPrompt(prompt);
    return nextStep({ ...(await load()), turns }, results);
  }
  return {
    specificationVersion: "v4",
    provider: "twiggy",
    modelId: BACKUP,
    supportedUrls: {},
    doGenerate: async (options) => asResult(await answer(options)),
    doStream: async (options) => ({ stream: asStream(await answer(options)) }),
  };
}

/** Splits the prompt into user turns. `results` holds what code's own steps returned since the AI last acted: they are replayed. */
export function readPrompt(prompt: LanguageModelV4CallOptions["prompt"]) {
  const turns: Situation["turns"] = [];
  const inputs = new Map<string, Record<string, unknown>>();
  let own: PastCall[] = [];
  const settle = () => {
    turns.at(-1)?.calls.push(...own);
    own = [];
  };

  for (const message of prompt) {
    if (message.role === "user") {
      settle();
      turns.push({ said: message.content.map((part) => (part.type === "text" ? part.text : "")).join(" "), calls: [] });
    } else if (message.role !== "system") {
      for (const part of message.content) {
        const turn = turns.at(-1);
        if (part.type === "text" && turn) turn.reply = `${turn.reply ?? ""}${part.text}`;
        if (part.type === "tool-call") inputs.set(part.toolCallId, part.input as Record<string, unknown>);
        if (part.type !== "tool-result") continue;
        const output = (part.output.type === "json" ? part.output.value : { ok: false, message: "That did not work. Please try again." }) as ToolOutput;
        const past = { tool: part.toolName, input: inputs.get(part.toolCallId) ?? {}, output };
        if (part.toolCallId.startsWith(PREFIX)) own.push(past);
        else {
          settle();
          turn?.calls.push(past);
        }
      }
    }
  }
  return { turns, results: own.map((past) => past.output) };
}
