import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { getDb } from "@/db";
import { CITIES, resolveCity } from "@/commerce/geo";
import { normaliseAllergens } from "@/commerce/guardrails";
import { DIETS, TwiggyError, USER_COLUMNS, type User } from "@/commerce/types";
import { hashPassword, verifyPassword } from "./passwords";

const city = z.string().transform((value, ctx) => {
  const match = resolveCity(value);
  if (!match) {
    ctx.addIssue({ code: "custom", message: `City must be one of: ${Object.keys(CITIES).join(", ")}` });
    return z.NEVER;
  }
  return match;
});

export const profileSchema = z.object({
  diet: z.preprocess(
    (v) => (typeof v === "string" ? v.trim().toLowerCase().replace(/^non[\s-_]?veg(etarian)?$/, "nonveg").replace(/^vegetarian$/, "veg") : v),
    z.enum(DIETS),
  ),
  allergens: z.array(z.string().max(40)).max(20).nullish().transform((list) => normaliseAllergens(list ?? [])),
  city,
  budget: z.number().int().positive().max(100_000).nullish().transform((v) => v ?? null),
});
export type ProfileInput = z.output<typeof profileSchema>;

export const signupSchema = profileSchema.extend({
  email: z.email().max(200).transform((v) => v.toLowerCase()),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
  name: z.string().trim().min(1).max(80),
  address: z.string().trim().min(3).max(200),
});

async function insertUser(fields: ProfileInput & { email: string; name: string; address: string; kind: User["kind"]; passwordHash: string | null }) {
  const db = await getDb();
  const { lat, lng } = CITIES[fields.city]!;
  const [user] = await db.query<User>(
    `INSERT INTO users AS u (email, password_hash, name, kind, address, city, lat, lng, diet, allergens, budget)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT (email) DO NOTHING RETURNING ${USER_COLUMNS}`,
    [fields.email, fields.passwordHash, fields.name, fields.kind, fields.address, fields.city, lat, lng, fields.diet, fields.allergens, fields.budget],
  );
  if (!user) throw new TwiggyError("EMAIL_TAKEN", "An account with this email already exists.");
  return user;
}

export async function signUp(input: z.output<typeof signupSchema>): Promise<User> {
  return insertUser({ ...input, kind: "member", passwordHash: await hashPassword(input.password) });
}

/** An account without a login of its own. It lives as long as the browser's session. */
export async function signUpGuest(profile: ProfileInput & { name: string; address: string }): Promise<User> {
  return insertUser({ ...profile, kind: "member", passwordHash: null, email: `guest-${randomBytes(8).toString("hex")}@guest.example` });
}

/** A fresh, isolated user for the organisers' automated tests. It has no password. */
export async function createEvalUser(profile: ProfileInput): Promise<User> {
  const id = randomBytes(8).toString("hex");
  return insertUser({
    ...profile, email: `eval-${id}@eval.invalid`, name: "Eval User", kind: "eval", passwordHash: null,
    address: `Test address, ${profile.city}`,
  });
}

// Verified when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = `${"00".repeat(16)}:${"00".repeat(64)}`;

export async function logIn(email: string, password: string): Promise<User> {
  const db = await getDb();
  const [row] = await db.query<User & { password_hash: string | null }>(
    `SELECT ${USER_COLUMNS}, u.password_hash FROM users u WHERE u.email = $1`, [email.trim().toLowerCase()],
  );
  const valid = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
  if (!row?.password_hash || !valid) throw new TwiggyError("BAD_LOGIN", "Wrong email or password.");
  const { password_hash: _, ...user } = row;
  return user;
}

export async function updateProfile(user: User, profile: ProfileInput & { address: string }): Promise<User> {
  const db = await getDb();
  const { lat, lng } = CITIES[profile.city]!;
  const [updated] = await db.query<User>(
    `UPDATE users AS u SET diet = $2, allergens = $3, city = $4, budget = $5, address = $6, lat = $7, lng = $8
     WHERE u.id = $1 RETURNING ${USER_COLUMNS}`,
    [user.id, profile.diet, profile.allergens, profile.city, profile.budget, profile.address, lat, lng],
  );
  return updated!;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
type TokenKind = "session" | "mcp";

export async function issueToken(userId: string, kind: TokenKind, days: number): Promise<string> {
  const token = `${kind === "mcp" ? "twg" : "ses"}_${randomBytes(32).toString("base64url")}`;
  const db = await getDb();
  await db.query(
    "INSERT INTO auth_tokens (token_hash, user_id, kind, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))",
    [sha256(token), userId, kind, days],
  );
  return token;
}

export async function userForToken(token: string, kind: TokenKind): Promise<User | null> {
  const db = await getDb();
  const [user] = await db.query<User>(
    `SELECT ${USER_COLUMNS} FROM auth_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.kind = $2 AND t.expires_at > now()`,
    [sha256(token), kind],
  );
  return user ?? null;
}

export async function revokeToken(token: string): Promise<void> {
  const db = await getDb();
  await db.query("DELETE FROM auth_tokens WHERE token_hash = $1", [sha256(token)]);
}

/** Returns false once `key` has been used more than `max` times this minute. */
export async function withinRateLimit(key: string, max: number): Promise<boolean> {
  const db = await getDb();
  const [row] = await db.query<{ hits: number }>(
    `INSERT INTO rate_limits (key, window_start, hits) VALUES ($1, date_trunc('minute', now()), 1)
     ON CONFLICT (key, window_start) DO UPDATE SET hits = rate_limits.hits + 1 RETURNING hits`,
    [key],
  );
  if (Math.random() < 0.01) await deleteExpired();
  return row!.hits <= max;
}

/** There is no background job, so about one request in a hundred tidies up. */
export async function deleteExpired(): Promise<void> {
  const db = await getDb();
  await db.query("DELETE FROM rate_limits WHERE window_start < now() - interval '1 hour'");
  await db.query("DELETE FROM auth_tokens WHERE expires_at < now()");
  // Test users are out of reach once their 7-day tokens expire. Their carts and orders go with them.
  await db.query("DELETE FROM users u WHERE kind = 'eval' AND created_at < now() - interval '8 days' AND NOT EXISTS (SELECT 1 FROM auth_tokens t WHERE t.user_id = u.id)");
  await db.query("DELETE FROM groups g WHERE created_at < now() - interval '2 days' AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.group_id = g.id)");
  await db.query("DELETE FROM filter_cache WHERE created_at < now() - interval '7 days'");
  await db.query("DELETE FROM ai_calls WHERE at < now() - interval '60 days'");
}
