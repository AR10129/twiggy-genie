import { readFile } from "node:fs/promises";
import path from "node:path";
import { hashPassword } from "@/auth/passwords";
import { CITIES } from "@/commerce/geo";
import type { Queryable } from "./index";

const read = async (file: string) => JSON.parse(await readFile(path.join(process.cwd(), "data", file), "utf8"));

/** Loads the organisers' dataset unchanged. Safe to run repeatedly. */
export async function seedCatalogue(db: Queryable): Promise<void> {
  // jsonb_to_recordset inserts every row in one statement instead of 3,000 round trips.
  await db.query(
    `INSERT INTO restaurants
     SELECT id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
     FROM jsonb_to_recordset($1::jsonb) AS r(id text, name text, city text, cuisine text, description text,
       lat float8, lng float8, rating float8, open_hours text, is_open boolean, price_band int)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(await read("restaurants.json"))],
  );
  await db.query(
    `INSERT INTO dishes
     SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level,
            ARRAY(SELECT jsonb_array_elements_text(allergens)), price, prep_minutes, rating
     FROM jsonb_to_recordset($1::jsonb) AS d(id text, restaurant_id text, name text, veg_type text,
       jain_friendly boolean, spice_level int, allergens jsonb, price int, prep_minutes int, rating float8)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(await read("dishes.json"))],
  );
}

/** Public test login, documented in the README. It holds only sample data. */
export const TEST_LOGIN = { email: "test@twiggy.example", password: "genie-test-login" };

export async function seedTestLogin(db: Queryable): Promise<void> {
  const { lat, lng } = CITIES.Bengaluru!;
  await db.query(
    `INSERT INTO users (email, password_hash, name, address, city, lat, lng, diet, allergens, budget)
     VALUES ($1, $2, 'Test User', '100 Feet Road, Indiranagar', 'Bengaluru', $3, $4, 'veg', '{peanut}', 600)
     ON CONFLICT (email) DO NOTHING`,
    [TEST_LOGIN.email, await hashPassword(TEST_LOGIN.password), lat, lng],
  );
}
