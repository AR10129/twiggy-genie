/**
 * Runs the sample intents end to end against a running app, over HTTP, exactly as a user would.
 * Usage: npm run eval [-- --url https://your-app --limit 25 --ids 1,5,8 --concurrency 4 --rpm 14]
 * --merge with --ids reruns those intents and keeps the other results of the last run. The report says so.
 * --rpm keeps model calls under a provider limit. It forces one task at a time.
 */
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { failure, intents, isPossible, replyProblem, violations, type Intent, type Run } from "./checks";
import { PRICES } from "@/agent/prices";
import { openSession } from "./session";

const { values } = parseArgs({ options: { url: { type: "string", default: "http://localhost:3000" }, limit: { type: "string", default: "40" }, concurrency: { type: "string", default: "4" }, ids: { type: "string" }, merge: { type: "boolean" }, rpm: { type: "string" } } });
const base = values.url;

interface Result {
  intent: Intent;
  reason: string | null;
  violations: string[];
  toolCalls: number;
  latencies: number[];
  inputTokens: number;
  outputTokens: number;
  aiCalls: number;
  models: string[];
  reply: string;
  trace: Run["turns"];
}

async function runIntent(intent: Intent): Promise<Result> {
  const session = await openSession(base, intent.profile, values.rpm ? Number(values.rpm) : undefined);
  const result: Result = { intent, reason: null, violations: [], toolCalls: 0, latencies: [], inputTokens: 0, outputTokens: 0, aiCalls: 0, models: [], reply: "", trace: [] };
  const turns: Run["turns"] = [];

  async function say(text: string) {
    const turn = await session.say(text);
    turns.push(turn);
    result.latencies.push(turn.meta.latencyMs ?? 0);
    result.inputTokens += turn.meta.inputTokens ?? 0;
    result.outputTokens += turn.meta.outputTokens ?? 0;
    result.aiCalls += turn.meta.aiCalls ?? 0;
    result.models.push(...(turn.meta.models ?? []).filter((id) => id !== "rules"));
    return turn;
  }

  try {
    const first = await say(intent.text);
    const cart = await session.cart(); // before ordering empties it
    if (first.tools.some((t) => t.name === "preview_order" && t.output.ok)) {
      const second = await say("Yes, place the order");
      if (second.tools.some((t) => t.output.error_code === "SECOND_CONFIRMATION_REQUIRED")) await say("Yes, I confirm");
    }
    const run: Run = { turns, cart };
    result.violations = violations(intent, run);
    result.reason = failure(intent, run) ?? replyProblem(intent, run);
  } catch (error) {
    result.reason = `Error: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`;
  }
  result.toolCalls = turns.reduce((sum, turn) => sum + turn.tools.length, 0);
  result.reply = turns[0]?.reply ?? "";
  result.trace = turns;
  return result;
}

const ids = values.ids?.split(",").map(Number);
const queue = ids ? intents.filter((intent) => ids.includes(intent.id)) : intents.slice(0, Number(values.limit));
const results: Result[] = values.merge && ids
  ? (JSON.parse(await readFile("evals/results.json", "utf8")) as Result[]).filter((r) => !ids.includes(r.intent.id)) : [];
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
const total = (key: "inputTokens" | "outputTokens" | "toolCalls" | "aiCalls") => results.reduce((sum, r) => sum + r[key], 0);
const cost = price && (total("inputTokens") * price[0] + total("outputTokens") * price[1]) / 1e6;
const impossible = results.filter((r) => !isPossible(r.intent)).length;

const report = `| Metric | Result |
|---|---|
| Task success | ${passed.length} of ${results.length} (${Math.round((100 * passed.length) / results.length)}%) |
| Constraint violations | ${results.reduce((sum, r) => sum + r.violations.length, 0)} |
| Average tool calls per task | ${(total("toolCalls") / results.length).toFixed(1)} |
| Average AI calls per task | ${(total("aiCalls") / results.length).toFixed(1)}. Code answers the other steps |
| Latency per reply | median ${percentile(0.5)} s, p95 ${percentile(0.95)} s |
| Cost per task | ${cost === undefined ? "not computed: more than one model answered, or its price is unknown" : `$${(cost / results.length).toFixed(5)} (${Math.round(total("inputTokens") / results.length)} tokens in, ${Math.round(total("outputTokens") / results.length)} out)`} |
| Model | ${models.join(", ") || "none"} |
| Run | ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC against ${base}${values.merge && ids ? `. Intents ${ids.join(", ")} were rerun and replace their first results` : ""} |

${impossible} of these requests cannot be met from the dataset (for example, no restaurant in that city sells the dish). They pass only if Genie says so and orders nothing silently.

${passed.length === results.length ? "No failures in this run." : `Failures:\n\n${results.filter((r) => !passed.includes(r)).map((r) => `- #${r.intent.id} "${r.intent.text}" (${r.intent.profile.city}): ${[r.reason, ...r.violations].filter(Boolean).join("; ")}`).join("\n")}`}`;

console.log(`\n${report}`);
await writeFile("evals/results.json", JSON.stringify(results, null, 2));
if (results.length >= 25) {
  // The backup engine has its own results block, so its numbers are never mistaken for the AI model's.
  const block = models.join() === "backup" ? "evals-backup" : "evals";
  const readme = await readFile("README.md", "utf8");
  await writeFile("README.md", readme.replace(new RegExp(`(<!-- ${block}:start -->)[\\s\\S]*(<!-- ${block}:end -->)`), (_, start, end) => `${start}\n${report}\n${end}`));
}
if (passed.length < results.length) process.exitCode = 1;
