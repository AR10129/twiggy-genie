import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import { convertToModelMessages, dynamicTool, isStepCount, jsonSchema, streamText, type ToolSet, type UIMessage } from "ai";
import { viewCart } from "@/commerce/cart";
import { usualOrders } from "@/commerce/orders";
import type { User } from "@/commerce/types";
import { createTwiggyServer } from "@/mcp/server";
import { isExplicitYes } from "./consent";
import { replyLanguage } from "./language";
import { systemPrompt } from "./prompt";

export interface GenieMetadata {
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
  models?: string[];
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

const blocked = (message: string) => ({ ok: false, error_code: "USER_CONSENT_REQUIRED", message });

/**
 * Wraps the MCP tools for the model and adds the one rule only a chat client can enforce: a human said yes.
 * place_order runs only if the latest user message is an explicit yes and the confirmation was issued in
 * an earlier turn, so the model can never preview and order in the same breath.
 */
export async function genieTools(client: Client, userSaidYes: boolean): Promise<ToolSet> {
  const issuedThisTurn = new Set<unknown>();
  const { tools } = await client.listTools();

  return Object.fromEntries(tools.map((definition) => [
    definition.name,
    dynamicTool({
      description: definition.description,
      inputSchema: jsonSchema(definition.inputSchema as Parameters<typeof jsonSchema>[0]),
      execute: async (input) => {
        const args = (input ?? {}) as Record<string, unknown>;
        if (definition.name === "place_order") {
          if (issuedThisTurn.has(args.confirmation_id)) {
            return blocked("Not ordered. The user has not seen this confirmation yet. Show it and wait for their reply.");
          }
          if (!userSaidYes) return blocked("Not ordered. The user's last message is not a clear yes. Ask them to confirm.");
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

export async function runGenie(user: User, messages: GenieMessage[], model: LanguageModelV4, abortSignal?: AbortSignal) {
  const [client, cart, usuals] = await Promise.all([connectToTwiggy(user), viewCart(user), usualOrders(user)]);
  return streamText({
    model,
    instructions: systemPrompt({ user, cart, usuals, now: new Date(), language: replyLanguage(messages.filter((m) => m.role === "user").map(textOf)) }),
    messages: await convertToModelMessages(messages),
    tools: await genieTools(client, isExplicitYes(textOf(messages.at(-1)))),
    stopWhen: isStepCount(12),
    temperature: 0.2,
    maxRetries: 2,
    abortSignal,
    onEnd: () => void client.close(),
  });
}
