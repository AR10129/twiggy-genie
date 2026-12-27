import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { convertToModelMessages, dynamicTool, isStepCount, jsonSchema, streamText, type ToolSet, type UIMessage } from "ai";
import { viewCart } from "@/commerce/cart";
import { currentMoment } from "@/commerce/moment";
import { usualOrders } from "@/commerce/orders";
import type { User } from "@/commerce/types";
import { getDb } from "@/db";
import { createTwiggyServer } from "@/mcp/server";
import { backupModel } from "./backup/model";
import { understand, type Vocabulary } from "./backup/understand";
import { codeFirst } from "./code-first";
import { isExplicitYes } from "./consent";
import { replyLanguage } from "./language";
import { configuredModels, withFallback } from "./model";
import { systemPrompt } from "./prompt";
import { asksWhatSuitsNow, mentionsWeather } from "./simple";
import { filterCache, metered, withinAiBudget } from "./usage";

export interface GenieMetadata {
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
  models?: string[];
  /** Calls that reached a real AI model. */
  aiCalls?: number;
}
export type GenieMessage = UIMessage<GenieMetadata>;

export const textOf = (message: UIMessage | undefined) =>
  message?.parts.map((part) => (part.type === "text" ? part.text : "")).join(" ").trim() ?? "";

/** Genie is an ordinary MCP client. It gets the same tools, schemas and refusals as Claude or Cursor. */
async function connectToTwiggy(user: User): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createTwiggyServer(user).connect(serverSide);
  const client = new Client({ name: "genie", version: "1.0.0" });
  await client.connect(clientSide);
  return client;
}

/** "under 1,000" and "1k" are both 1000. */
const typedNumbers = (text: string) =>
  new Set([...text.replace(/(\d),(?=\d)/g, "$1").matchAll(/(\d+(?:\.\d+)?)\s?(k\b)?/gi)].map(([, number, k]) => Number(number) * (k ? 1000 : 1)));

const blocked = (message: string) => ({ ok: false, error_code: "USER_CONSENT_REQUIRED", message });

/**
 * Wraps the MCP tools for the model and adds the one rule only a chat client can enforce: a human said yes.
 * place_order runs only if the latest user message is an explicit yes and the confirmation was issued in
 * an earlier turn, so the model can never preview and order in the same breath.
 *
 * A limit above the profile budget saves the user a second yes, so it counts only if the user typed that number.
 *
 * It also reads limits and allergens straight from the user's words, so they hold even if the model forgets them.
 */
export async function genieTools(client: Client, userSaidYes: boolean, said = "", budget: number | null = null, allSaid = said): Promise<ToolSet> {
  const issuedThisTurn = new Set<unknown>();
  const { tools } = await client.listTools();
  const stated = understand(said, { dishes: [], restaurants: [] });
  const perDish = /\b(each|per)\b/i.test(said);

  return Object.fromEntries(tools.map((definition) => [
    definition.name,
    dynamicTool({
      description: definition.description,
      inputSchema: jsonSchema(definition.inputSchema as Parameters<typeof jsonSchema>[0]),
      execute: async (input) => {
        const args = { ...(input as Record<string, unknown> | undefined) };
        if (definition.name === "place_order") {
          if (issuedThisTurn.has(args.confirmation_id)) {
            return blocked("Not ordered. The user has not seen this confirmation yet. Show it and wait for their reply.");
          }
          if (!userSaidYes) return blocked("Not ordered. The user's last message is not a clear yes. Ask them to confirm.");
        }
        if (typeof args.max_total === "number" && budget !== null && args.max_total > budget && !typedNumbers(allSaid).has(args.max_total)) delete args.max_total;
        if (definition.name === "add_to_cart" && args.quantity !== 0) {
          if (stated.maxPrice && !perDish) args.max_total ??= stated.maxPrice;
          if (stated.avoid.length) args.avoid_allergens = [...new Set([...((args.avoid_allergens as string[] | undefined) ?? []), ...stated.avoid])];
        }
        const result = await client.callTool({ name: definition.name, arguments: args });
        const output = (result.structuredContent ?? { ok: false, message: "Invalid tool arguments.", content: result.content }) as Record<string, unknown>;
        issuedThisTurn.add(output.confirmation_id);
        issuedThisTurn.add((output.details as Record<string, unknown> | undefined)?.second_confirmation_id);
        return output;
      },
    }),
  ]));
}

async function menuVocabulary(): Promise<Vocabulary> {
  const db = await getDb();
  const [dishes, restaurants] = await Promise.all([
    db.query<{ name: string }>("SELECT DISTINCT split_part(name, ' (', 1) AS name FROM dishes"),
    db.query<{ name: string }>("SELECT name FROM restaurants"),
  ]);
  return { dishes: dishes.map((row) => row.name), restaurants: restaurants.map((row) => row.name) };
}

/** `onUse` reports who really answered each step: a model, the "rules", or the "backup". */
export async function runGenie(user: User, messages: GenieMessage[], onUse?: (modelId: string) => void) {
  const said = textOf(messages.at(-1));
  const [client, cart, usuals, canSpend, moment] = await Promise.all([
    connectToTwiggy(user), viewCart(user), usualOrders(user), withinAiBudget(user.id),
    asksWhatSuitsNow(said) || mentionsWeather(said) ? currentMoment(user.city) : undefined,
  ]);
  const language = replyLanguage(messages.filter((m) => m.role === "user").map(textOf));
  let vocabulary: Promise<Vocabulary> | undefined;
  const situation = async () => ({ cart, usuals, language, moment, allergens: user.allergens, vocabulary: await (vocabulary ??= menuVocabulary()) });

  const models = canSpend ? configuredModels().map((model) => metered(model, user.id)) : [];
  const answers = withFallback([...models, backupModel(situation)], onUse);
  // The time and name do not change what a sentence asks for. Test users skip the cache, so evals always measure the AI.
  const cache = user.kind === "member" ? filterCache(systemPrompt({ user: { ...user, name: "" }, cart, usuals, moment, now: new Date(0), language })) : undefined;
  return streamText({
    // With no AI there is nothing to save, and answering everything as "backup" keeps the chat honest about it.
    model: models.length ? codeFirst(situation, answers, { onUse, cache }) : answers,
    instructions: systemPrompt({ user, cart, usuals, moment, now: new Date(), language }),
    messages: await convertToModelMessages(messages),
    tools: await genieTools(client, isExplicitYes(said, cart.items.map((item) => item.name)), said, user.budget, messages.filter((m) => m.role === "user").map(textOf).join("\n")),
    stopWhen: isStepCount(12),
    temperature: 0.2,
    maxRetries: 0, // withFallback handles failures
    onEnd: () => void client.close(),
  });
}
