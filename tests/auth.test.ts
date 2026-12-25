import { beforeAll, expect, it } from "vitest";
import { POST as evalToken } from "@/app/api/eval/token/route";
import { POST as mcp } from "@/app/mcp/route";
import { issueToken, logIn, profileSchema, signUp, signupSchema, userForToken, withinRateLimit } from "@/auth/users";
import type { Db } from "@/db";
import { useTestDb } from "./helpers";

let db: Db;
beforeAll(async () => { db = await useTestDb(); });

const account = { email: "Asha@Example.com", password: "correct horse", name: "Asha", address: "12 MG Road", city: "Pune", diet: "veg", allergens: ["peanuts"], budget: 400 };
const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://test${url}`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers } });
const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

it("signs up, logs in and never stores the password", async () => {
  const user = await signUp(signupSchema.parse(account));
  expect(user).toMatchObject({ email: "asha@example.com", allergens: ["peanut"], city: "Pune" });
  expect(user).not.toHaveProperty("password_hash");
  expect((await logIn("asha@example.com", "correct horse")).id).toBe(user.id);
  await expect(logIn("asha@example.com", "wrong")).rejects.toMatchObject({ code: "BAD_LOGIN" });
  await expect(logIn("nobody@example.com", "wrong")).rejects.toMatchObject({ code: "BAD_LOGIN" });
  await expect(signUp(signupSchema.parse(account))).rejects.toMatchObject({ code: "EMAIL_TAKEN" });
  const [row] = await db.query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [user.id]);
  expect(row!.password_hash).not.toContain("correct horse");
});

it("stores only token hashes, separates token kinds and honours expiry", async () => {
  const user = await logIn("asha@example.com", "correct horse");
  const token = await issueToken(user.id, "mcp", 1);
  expect((await userForToken(token, "mcp"))?.id).toBe(user.id);
  expect(await userForToken(token, "session")).toBeNull();
  expect(await db.query("SELECT 1 FROM auth_tokens WHERE token_hash = $1", [token])).toHaveLength(0);
  await db.query("UPDATE auth_tokens SET expires_at = now() - interval '1 minute'");
  expect(await userForToken(token, "mcp")).toBeNull();
});

it("issues a working MCP token from the contract endpoint", async () => {
  const response = await evalToken(post("/api/eval/token", { diet: "jain", allergens: ["gluten"], city: "Delhi", budget: 500 }));
  expect(response.status).toBe(200);
  const { token } = await response.json();
  expect(await userForToken(token, "mcp")).toMatchObject({ diet: "jain", allergens: ["gluten"], city: "Delhi", budget: 500, kind: "eval" });
  const ok = await mcp(post("/mcp", listTools, { Authorization: `Bearer ${token}` }));
  expect((await ok.json()).result.tools).toHaveLength(8);
});

it("rejects missing and wrong bearer tokens", async () => {
  expect((await mcp(post("/mcp", listTools))).status).toBe(401);
  expect((await mcp(post("/mcp", listTools, { Authorization: "Bearer nope" }))).status).toBe(401);
});

it("returns 400 for bad profiles", async () => {
  expect((await evalToken(post("/api/eval/token", { diet: "keto", city: "Delhi" }))).status).toBe(400);
  expect((await evalToken(post("/api/eval/token", { diet: "veg", city: "Atlantis" }))).status).toBe(400);
  expect(profileSchema.parse({ diet: "non-veg", city: "bangalore" })).toMatchObject({ diet: "nonveg", city: "Bengaluru", allergens: [], budget: null });
});

it("rate limits", async () => {
  expect(await withinRateLimit("k", 2)).toBe(true);
  expect(await withinRateLimit("k", 2)).toBe(true);
  expect(await withinRateLimit("k", 2)).toBe(false);
});
