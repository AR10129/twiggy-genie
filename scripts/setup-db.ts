import { migrateAndSeed, openPostgres } from "@/db";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("Set DATABASE_URL first (see .env.example). Local development without it needs no setup.");
const db = await openPostgres(url);
await migrateAndSeed(db);
const [count] = await db.query<{ restaurants: number; dishes: number }>(
  "SELECT (SELECT count(*)::int FROM restaurants) AS restaurants, (SELECT count(*)::int FROM dishes) AS dishes",
);
console.log("Database ready:", count);
process.exit(0);
