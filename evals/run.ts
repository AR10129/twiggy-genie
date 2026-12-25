/**
 * Runs the sample intents end to end against a running app, over HTTP, exactly as a user would.
 * Usage: npm run eval [-- --url https://your-app --limit 25 --ids 1,5,8 --concurrency 4 --rpm 14]
 * --rpm keeps model calls under a provider limit. It forces one task at a time.
 */
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { DefaultChatTransport, readUIMessageStream, type DynamicToolUIPart } from "ai";
import type { GenieMessage } from "@/agent/genie";
import { failure, intents, isPossible, replyProblem, violations, type Intent, type Run } from "./checks";

const { values } = parseArgs({ options: { url: { type: "string", default: "http://localhost:3000" }, limit: { type: "string", default: "40" }, concurrency: { type: "string", default: "4" }, ids: { type: "string" }, rpm: { type: "string" } } });
const base = values.url;

/** USD per million tokens [input, output], from the providers' price pages, December 2026. */
const PRICES: Record<string, [number, number]> = { "gemini-3.5-flash-lite": [0.3, 2.5], "gemini-3.8-flash": [0.75, 3.75], "gemini-4-hydrogen": [1.5, 7.5] };

async function json(path: string, init: RequestInit = {}) {
  const response = await fetch(base + path, init);
  const body = await response.json();
  if (!response.ok) throw new Error(`${path}: ${body.message}`);
  return body;
}

interface Result {
  intent: Intent;
  reason: string | null;
  violations: string[];
  toolCalls: number;
  latencies: number[];
  inputTokens: number;
  outputTokens: number;
  models: string[];
  reply: string;
  trace: Run["turns"];
}

async function runIntent(intent: Intent): Promise<Result> {
  const { token } = await json("/api/eval/token", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(intent.profile) });
  const headers = { Authorization: `Bearer ${token}` };
  const transport = new DefaultChatTransport<GenieMessage>({
    api: `${base}/api/chat`, headers,
    prepareSendMessagesRequest: ({ messages }) => ({ body: { text: messages.at(-1)!.parts.map((p) => (p.type === "text" ? p.text : "")).join("") } }),
  });

  const result: Result = { intent, reason: null, violations: [], toolCalls: 0, latencies: [], inputTokens: 0, outputTokens: 0, models: [], reply: "", trace: [] };
  const turns: Run["turns"] = [];

  async function say(text: string) {
    const stream = await transport.sendMessages({
      trigger: "submit-message", chatId: "eval", messageId: undefined, abortSignal: AbortSignal.timeout(90_000),
      messages: [{ id: "1", role: "user", parts: [{ type: "text", text }] }],
    });
    let message: GenieMessage | undefined;
    for await (const update of readUIMessageStream<GenieMessage>({ stream, terminateOnError: true })) message = update;
    const tools = (message?.parts ?? []).filter((p): p is DynamicToolUIPart => p.type === "dynamic-tool");
    const reply = (message?.parts ?? []).map((p) => (p.type === "text" ? p.text : "")).join(" ").trim();
    turns.push({ reply, tools: tools.map((t) => ({ name: t.toolName, output: (t.state === "output-available" ? t.output : { ok: false }) as Record<string, any> })) });
    const meta = message?.metadata ?? {};
    result.latencies.push(meta.latencyMs ?? 0);
    result.inputTokens += meta.inputTokens ?? 0;
    result.outputTokens += meta.outputTokens ?? 0;
    result.models.push(...(meta.models ?? []));
    // One model call per tool call plus the final answer. The wait is not counted in latency.
    if (values.rpm) await new Promise((resolve) => setTimeout(resolve, ((tools.length + 1) * 60_000) / Number(values.rpm)));
    return turns.at(-1)!;
  }

  try {
    const first = await say(intent.text);
    const cart = (await json("/api/cart", { headers })).cart as Run["cart"]; // before ordering empties it
    if (first.tools.some((t) => t.name === "preview_order" && t.output.ok)) {
      const second = await say("Yes, place the order");
      if (second.tools.some((t) => t.output.error_code === "SECOND_CONFIRMATION_REQUIRED")) await say("Yes, I confirm");
    }
    const run: Run = { turns, cart };
    result.violations = violations(intent, run);
    result.reason = failure(intent, run) ?? replyProblem(intent, run);
  } catch (error) {
    result.reason = `Error: ${error instanceof Error ? error.message : error}`;
  }
  result.toolCalls = turns.reduce((sum, turn) => sum + turn.tools.length, 0);
  result.reply = turns[0]?.reply ?? "";
  result.trace = turns;
  return result;
}

const ids = values.ids?.split(",").map(Number);
const queue = ids ? intents.filter((intent) => ids.includes(intent.id)) : intents.slice(0, Number(values.limit));
const results: Result[] = [];
await Promise.all(Array.from({ length: values.rpm ? 1 : Number(values.concurrency) }, async () => {
  for (let intent = queue.shift(); intent; intent = queue.shift()) {
    const result = await runIntent(intent);
    results.push(result);
    const passed = !result.reason && !result.violations.length;
    console.log(`${passed ? "PASS" : "FAIL"} #${intent.id} ${intent.text}${passed ? "" : `  [${[result.reason, ...result.violations].filter(Boolean).join("; ")}]`}`);
  }
}));

results.sort((a, b) => a.intent.id - b.intent.id);
const passed = results.filter((r) => !r.reason && !r.violations.length);
const latencies = results.flatMap((r) => r.latencies).sort((a, b) => a - b);
const percentile = (p: number) => ((latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))] ?? 0) / 1000).toFixed(1);
const models = [...new Set(results.flatMap((r) => r.models))];
const price = models.length === 1 ? PRICES[models[0]!] : undefined;
const total = (key: "inputTokens" | "outputTokens" | "toolCalls") => results.reduce((sum, r) => sum + r[key], 0);
const cost = price && (total("inputTokens") * price[0] + total("outputTokens") * price[1]) / 1e6;
const impossible = results.filter((r) => !isPossible(r.intent)).length;

const report = `| Metric | Result |
|---|---|
| Task success | ${passed.length} of ${results.length} (${Math.round((100 * passed.length) / results.length)}%) |
| Constraint violations | ${results.reduce((sum, r) => sum + r.violations.length, 0)} |
| Average tool calls per task | ${(total("toolCalls") / results.length).toFixed(1)} |
| Latency per reply | median ${percentile(0.5)} s, p95 ${percentile(0.95)} s |
| Cost per task | ${cost === undefined ? "not computed: more than one model answered, or its price is unknown" : `$${(cost / results.length).toFixed(5)} (${Math.round(total("inputTokens") / results.length)} tokens in, ${Math.round(total("outputTokens") / results.length)} out)`} |
| Model | ${models.join(", ") || "none"} |
| Run | ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC against ${base} |

${impossible} of these requests cannot be met from the dataset (for example, no restaurant in that city sells the dish). They pass only if Genie says so and orders nothing silently.

${passed.length === results.length ? "No failures in this run." : `Failures:\n\n${results.filter((r) => !passed.includes(r)).map((r) => `- #${r.intent.id} "${r.intent.text}" (${r.intent.profile.city}): ${[r.reason, ...r.violations].filter(Boolean).join("; ")}`).join("\n")}`}`;

console.log(`\n${report}`);
await writeFile("evals/results.json", JSON.stringify(results, null, 2));
if (results.length >= 25) {
  const readme = await readFile("README.md", "utf8");
  await writeFile("README.md", readme.replace(/(<!-- evals:start -->)[\s\S]*(<!-- evals:end -->)/, (_, start, end) => `${start}\n${report}\n${end}`));
}
