import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createEvalUser, profileSchema } from "@/auth/users";
import { getDb, migrateAndSeed, openPglite } from "@/db";
import { createTwiggyServer } from "@/mcp/server";
import type { User } from "@/commerce/types";

/** Points the app at a throwaway in-memory Postgres holding the real dataset. */
export async function useTestDb() {
  const ready = openPglite().then(async (db) => (await migrateAndSeed(db), db));
  (globalThis as { twiggyDb?: unknown }).twiggyDb = ready;
  await ready;
  return getDb();
}

export const makeUser = (profile: Record<string, unknown> = {}) =>
  createEvalUser(profileSchema.parse({ diet: "nonveg", allergens: [], city: "Bengaluru", ...profile }));

export interface ToolReply {
  ok: boolean;
  message: string;
  error_code?: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  [key: string]: any;
}

/** Talks to the server through the real MCP client and protocol, including schema validation. */
export async function connect(user: User) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createTwiggyServer(user).connect(serverSide);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(clientSide);
  await client.listTools(); // caches output schemas so the client validates every reply
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })).structuredContent as ToolReply;
  return { client, call };
}
