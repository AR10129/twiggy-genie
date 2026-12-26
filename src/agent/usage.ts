import { createHash } from "node:crypto";
import type { LanguageModelV4, LanguageModelV4StreamPart, LanguageModelV4Usage } from "@ai-sdk/provider";
import { getDb } from "@/db";
import type { FilterCache } from "./code-first";
import { costOf } from "./prices";

const DAILY_USD = Number(process.env.AI_DAILY_USD || 2);
const DAILY_USD_PER_USER = Number(process.env.AI_DAILY_USD_PER_USER || 0.25);

/** False once today's money is spent. Genie then runs on code alone until midnight UTC. */
export async function withinAiBudget(userId: string, limits = { all: DAILY_USD, user: DAILY_USD_PER_USER }): Promise<boolean> {
  const db = await getDb();
  const [spent] = await db.query<{ everyone: number; user: number }>(
    `SELECT coalesce(sum(cost_usd), 0)::float8 AS everyone, coalesce(sum(cost_usd) FILTER (WHERE user_id = $1), 0)::float8 AS user
     FROM ai_calls WHERE at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
    [userId],
  );
  if (spent!.everyone >= limits.all) console.warn(`Daily AI budget of $${limits.all} is used up`);
  return spent!.everyone < limits.all && spent!.user < limits.user;
}

/** Records every call to a model, including failed ones: which model, how long, how many tokens, what it cost. */
export function metered(model: LanguageModelV4, userId: string): LanguageModelV4 {
  async function log(started: number, usage: LanguageModelV4Usage | null, error?: unknown) {
    const input = usage?.inputTokens.total ?? 0;
    const output = usage?.outputTokens.total ?? 0;
    try {
      const db = await getDb();
      await db.query(
        "INSERT INTO ai_calls (user_id, model, ms, input_tokens, cached_tokens, output_tokens, cost_usd, error) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        [userId, model.modelId, Date.now() - started, input, usage?.inputTokens.cacheRead ?? 0, output, costOf(model.modelId, input, output),
          error === undefined ? null : (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200)],
      );
    } catch (failure) {
      console.error("Could not log an AI call", failure); // never break a reply over bookkeeping
    }
  }

  return {
    ...model,
    specificationVersion: "v4", provider: model.provider, modelId: model.modelId, supportedUrls: model.supportedUrls,
    async doGenerate(options) {
      const started = Date.now();
      try {
        const result = await model.doGenerate(options);
        await log(started, result.usage);
        return result;
      } catch (error) {
        await log(started, null, error);
        throw error;
      }
    },
    async doStream(options) {
      const started = Date.now();
      let logged = false;
      const once = async (usage: LanguageModelV4Usage | null, error?: unknown) => {
        if (logged) return;
        logged = true;
        await log(started, usage, error);
      };
      try {
        const result = await model.doStream(options);
        const reader = result.stream.getReader();
        const stream = new ReadableStream<LanguageModelV4StreamPart>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                await once(null, "ended early");
                return controller.close();
              }
              if (value.type === "finish") await once(value.usage);
              if (value.type === "error") await once(null, value.error);
              controller.enqueue(value);
            } catch (error) {
              await once(null, error);
              controller.error(error);
            }
          },
          async cancel(reason) {
            await once(null, reason ?? "cancelled");
            await reader.cancel(reason);
          },
        });
        return { ...result, stream };
      } catch (error) {
        await once(null, error);
        throw error;
      }
    },
  };
}

/**
 * The cache key hashes everything the AI saw (`context` is the prompt), so another diet, city, budget or
 * a new prompt never reuses an old answer. Sentences are stored only as hashes.
 */
export function filterCache(context: string): FilterCache {
  const key = (sentence: string) => createHash("sha256").update(JSON.stringify([context, sentence.toLowerCase().trim().replace(/\s+/g, " ")])).digest("hex");
  return {
    async get(sentence) {
      const db = await getDb();
      const [row] = await db.query<{ filters: Record<string, unknown> }>("SELECT filters FROM filter_cache WHERE key = $1 AND created_at > now() - interval '7 days'", [key(sentence)]);
      return row?.filters ?? null;
    },
    async set(sentence, filters) {
      const db = await getDb();
      await db.query("INSERT INTO filter_cache (key, filters) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET filters = EXCLUDED.filters, created_at = now()", [key(sentence), JSON.stringify(filters)]);
    },
  };
}
