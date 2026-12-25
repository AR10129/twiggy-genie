import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4Content, LanguageModelV4GenerateResult } from "@ai-sdk/provider";
import { generateId } from "ai";
import { BACKUP } from "./name";
import { planReply, type PastCall, type Situation, type ToolOutput } from "./plan";

const PREFIX = "backup-";

/**
 * Dresses the rule-based planner as a language model, last in the fallback list. It therefore runs through
 * the same tool loop, consent gate and trace as a real model, and nothing can fail after it.
 */
export function backupModel(load: () => Promise<Omit<Situation, "turns">>): LanguageModelV4 {
  async function answer({ prompt }: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> {
    const { turns, results } = readPrompt(prompt);
    const plan = planReply({ ...(await load()), turns });
    // The plan is deterministic, so replaying the results so far brings it to the next step.
    let step = plan.next();
    for (const output of results) if (!step.done) step = plan.next(output);

    const content: LanguageModelV4Content = step.done
      ? { type: "text", text: step.value }
      : { type: "tool-call", toolCallId: PREFIX + generateId(), toolName: step.value.tool, input: JSON.stringify(step.value.input) };
    return {
      content: [content],
      finishReason: { unified: step.done ? "stop" : "tool-calls", raw: undefined },
      usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
      warnings: [],
    };
  }

  return {
    specificationVersion: "v4",
    provider: "twiggy",
    modelId: BACKUP,
    supportedUrls: {},
    doGenerate: answer,
    async doStream(options) {
      const { content, finishReason, usage } = await answer(options);
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            for (const part of content) {
              if (part.type === "text") {
                controller.enqueue({ type: "text-start", id: "1" });
                controller.enqueue({ type: "text-delta", id: "1", delta: part.text });
                controller.enqueue({ type: "text-end", id: "1" });
              } else if (part.type === "tool-call") controller.enqueue(part);
            }
            controller.enqueue({ type: "finish", finishReason, usage });
            controller.close();
          },
        }),
      };
    },
  };
}

/** Splits the prompt into user turns. This turn's own calls are kept apart: they are results to replay. */
function readPrompt(prompt: LanguageModelV4CallOptions["prompt"]) {
  const turns: Situation["turns"] = [];
  const inputs = new Map<string, Record<string, unknown>>();
  let results: ToolOutput[] = [];
  let own: PastCall[] = [];

  for (const message of prompt) {
    if (message.role === "user") {
      turns.at(-1)?.calls.push(...own);
      [results, own] = [[], []];
      turns.push({ said: message.content.map((part) => (part.type === "text" ? part.text : "")).join(" "), calls: [] });
    } else if (message.role !== "system") {
      for (const part of message.content) {
        const turn = turns.at(-1);
        if (part.type === "text" && turn) turn.reply = `${turn.reply ?? ""}${part.text}`;
        if (part.type === "tool-call") inputs.set(part.toolCallId, part.input as Record<string, unknown>);
        if (part.type !== "tool-result") continue;
        const output = (part.output.type === "json" ? part.output.value : { ok: false, message: "That did not work. Please try again." }) as ToolOutput;
        const past = { tool: part.toolName, input: inputs.get(part.toolCallId) ?? {}, output };
        if (part.toolCallId.startsWith(PREFIX)) {
          results.push(output);
          own.push(past);
        } else turns.at(-1)?.calls.push(past);
      }
    }
  }
  return { turns, results };
}
