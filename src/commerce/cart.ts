import { createHash } from "node:crypto";
import { getDb, type Queryable } from "@/db";
import { DELIVERY_RADIUS_KM, distanceKm, travelMinutes } from "./geo";
import { dishViolations, normaliseAllergens, unlabelled } from "./guardrails";
import { TwiggyError, type Dish, type Restaurant, type User } from "./types";

export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  spice_level: number;
}
export interface CartView {
  restaurant: { id: string; name: string } | null;
  items: CartLine[];
  total: number;
  eta_minutes: number | null;
  avoid_allergens: string[];
  max_total: number | null;
}
interface CartRow {
  restaurant_id: string | null;
  avoid_allergens: string[];
  max_total: number | null;
}

/** The cart joined with live catalogue data. Prices are always read from the menu, never from a client. */
export interface LoadedCart {
  view: CartView;
  restaurant: Restaurant | null;
  dishes: (Dish & { quantity: number })[];
  prepMinutes: number;
  travelMinutes: number;
}

export async function loadCart(q: Queryable, user: User): Promise<LoadedCart> {
  const [cart] = await q.query<CartRow>("SELECT * FROM carts WHERE user_id = $1", [user.id]);
  const dishes = await q.query<Dish & { quantity: number }>(
    "SELECT d.*, c.quantity FROM cart_items c JOIN dishes d ON d.id = c.dish_id WHERE c.user_id = $1 ORDER BY d.id",
    [user.id],
  );
  const [restaurant = null] = cart?.restaurant_id && dishes.length
    ? await q.query<Restaurant>(
        "SELECT id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band FROM restaurants WHERE id = $1",
        [cart.restaurant_id],
      )
    : [];
  return summarise(user, restaurant, dishes, cart);
}

/** Adds up dishes delivered to `user`. */
export function summarise(user: User, restaurant: Restaurant | null, dishes: LoadedCart["dishes"], limits?: Pick<CartRow, "avoid_allergens" | "max_total">): LoadedCart {
  const items = dishes.map((d) => ({
    dish_id: d.id, name: d.name, quantity: d.quantity, unit_price: d.price,
    line_total: d.price * d.quantity, spice_level: d.spice_level,
  }));
  const prep = Math.max(0, ...dishes.map((d) => d.prep_minutes)); // dishes cook in parallel
  const travel = restaurant ? travelMinutes(user, restaurant) : 0;
  return {
    view: {
      restaurant: restaurant && { id: restaurant.id, name: restaurant.name },
      items,
      total: items.reduce((sum, item) => sum + item.line_total, 0),
      eta_minutes: restaurant ? prep + travel : null,
      avoid_allergens: limits?.avoid_allergens ?? [],
      max_total: limits?.max_total ?? null,
    },
    restaurant, dishes, prepMinutes: prep, travelMinutes: travel,
  };
}

export async function viewCart(user: User): Promise<CartView> {
  return (await loadCart(await getDb(), user)).view;
}

export interface CartCheck {
  label: string;
  /** "ask" means code cannot clear it alone, so the order needs a second yes. */
  status: "ok" | "ask" | "no";
}

/**
 * The profile budget is a default. A limit stated for this order replaces it, because the user has just decided.
 * The limit itself is enforced on every change, and the ₹2,000 rule still applies.
 */
export const budgetFor = (user: Pick<User, "budget">, view: Pick<CartView, "max_total">) => (view.max_total === null ? user.budget : null);

const DIET_LABEL = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian" };

/** Each of the user's rules and whether this cart meets it, for the order slip. Uses the same guardrails that stop an order. */
export function checkCart(user: Pick<User, "diet" | "allergens" | "budget">, { view, dishes }: Pick<LoadedCart, "view" | "dishes">): CartCheck[] {
  if (dishes.length === 0) return [];
  const breaks = (diet: User["diet"], allergens: string[]) => dishes.some((dish) => dishViolations(dish, diet, allergens).length > 0);
  const checks: CartCheck[] = [];
  if (user.diet !== "nonveg") checks.push({ label: DIET_LABEL[user.diet], status: breaks(user.diet, []) ? "no" : "ok" });
  for (const allergen of new Set([...user.allergens, ...view.avoid_allergens])) {
    const status = unlabelled([allergen]).length ? "ask" : breaks("nonveg", [allergen]) ? "no" : "ok";
    checks.push({ label: `No ${allergen.replaceAll("_", " ")}`, status });
  }
  if (view.max_total !== null) checks.push({ label: `Under ₹${view.max_total}`, status: view.total > view.max_total ? "no" : "ok" });
  const budget = budgetFor(user, view);
  if (budget !== null) checks.push({ label: `Budget ₹${budget}`, status: view.total > budget ? "ask" : "ok" });
  return checks;
}

/** The cart as the web page shows it. */
export async function viewCartWithChecks(user: User): Promise<{ cart: CartView; checks: CartCheck[] }> {
  const cart = await loadCart(await getDb(), user);
  return { cart: cart.view, checks: checkCart(user, cart) };
}

/** Re-checks every rule. Runs when the cart changes, at preview, and again when the order is placed. */
export function assertCartIsOrderable(user: User, cart: LoadedCart): asserts cart is LoadedCart & { restaurant: Restaurant } {
  const { restaurant, dishes, view } = cart;
  if (!restaurant || dishes.length === 0) throw new TwiggyError("CART_EMPTY", "The cart is empty.");
  assertRestaurantCanDeliver(user, restaurant);
  const allergens = [...new Set([...user.allergens, ...view.avoid_allergens])];
  for (const dish of dishes) assertDishIsSafe(dish, user, allergens);
  if (view.max_total !== null && view.total > view.max_total) {
    throw new TwiggyError(
      "OVER_MAX_TOTAL",
      `This makes the total ₹${view.total}, above the ₹${view.max_total} limit the user set for this order.`,
      { total: view.total, max_total: view.max_total },
    );
  }
}

export function assertRestaurantCanDeliver(user: User, restaurant: Restaurant): void {
  if (!restaurant.is_open) {
    throw new TwiggyError("RESTAURANT_CLOSED", `${restaurant.name} is closed and cannot take orders.`);
  }
  if (distanceKm(user, restaurant) > DELIVERY_RADIUS_KM) {
    throw new TwiggyError(
      "OUT_OF_DELIVERY_RANGE",
      `${restaurant.name} is in ${restaurant.city} and cannot deliver to the user's address in ${user.city}.`,
    );
  }
}

export function assertDishIsSafe(dish: Dish, user: User, allergens: readonly string[]): void {
  const violations = dishViolations(dish, user.diet, allergens);
  const [first] = violations;
  if (first) {
    throw new TwiggyError(first.code, violations.map((v) => v.message).join(" "), { dish_id: dish.id });
  }
}

export interface CartChange {
  dish_id: string;
  quantity: number;
  /** "add" increases the quantity, "set" replaces it (0 removes the dish). */
  mode?: "add" | "set";
  replace_cart?: boolean;
  avoid_allergens?: string[];
  max_total?: number | null;
}

/** All-or-nothing: if any rule fails the transaction rolls back and the cart is unchanged. */
export async function changeCart(user: User, change: CartChange): Promise<CartView> {
  const { dish_id, quantity, mode = "add" } = change;
  if (mode === "add" && quantity < 1) throw new TwiggyError("INVALID_QUANTITY", "Quantity must be at least 1.");
  const db = await getDb();

  return db.tx(async (q) => {
    await q.query("INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT DO NOTHING", [user.id]);
    // Locks the cart, so two parallel requests cannot interleave.
    const [cart] = await q.query<CartRow>("SELECT * FROM carts WHERE user_id = $1 FOR UPDATE", [user.id]);
    const [dish] = await q.query<Dish>("SELECT * FROM dishes WHERE id = $1", [dish_id]);
    if (!dish) throw new TwiggyError("DISH_NOT_FOUND", `No dish with id ${dish_id}.`);

    const [other] = await q.query<{ restaurant_id: string }>(
      `SELECT d.restaurant_id FROM cart_items c JOIN dishes d ON d.id = c.dish_id
       WHERE c.user_id = $1 AND d.restaurant_id <> $2 LIMIT 1`,
      [user.id, dish.restaurant_id],
    );
    if (other && !change.replace_cart) {
      // Never suggest emptying the cart for a dish that would be refused afterwards.
      if (quantity > 0) {
        const [restaurant] = await q.query<Restaurant>("SELECT * FROM restaurants WHERE id = $1", [dish.restaurant_id]);
        assertRestaurantCanDeliver(user, restaurant!);
        assertDishIsSafe(dish, user, normaliseAllergens([...user.allergens, ...(change.avoid_allergens ?? [])]));
      }
      throw new TwiggyError(
        "DIFFERENT_RESTAURANT",
        "The cart has items from another restaurant. Ask the user, then retry with replace_cart: true to start a new cart.",
        { cart_restaurant_id: other.restaurant_id },
      );
    }
    if (change.replace_cart) await q.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);

    if (mode === "set" && quantity === 0) {
      await q.query("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dish_id]);
    } else {
      const [line] = await q.query<{ quantity: number }>(
        "SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, dish_id],
      );
      const next = mode === "add" ? (line?.quantity ?? 0) + quantity : quantity;
      if (next > 50) throw new TwiggyError("INVALID_QUANTITY", "At most 50 of one dish per order.");
      await q.query(
        `INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
         ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
        [user.id, dish_id, next],
      );
    }

    // Per-order limits belong to one basket: a new basket starts without them.
    const [left] = await q.query("SELECT 1 FROM cart_items WHERE user_id = $1 LIMIT 1", [user.id]);
    const fresh = change.replace_cart === true;
    const avoid = normaliseAllergens([...(fresh ? [] : cart!.avoid_allergens), ...(change.avoid_allergens ?? [])]);
    const maxTotal = change.max_total !== undefined ? change.max_total : fresh ? null : cart!.max_total;
    await q.query("UPDATE carts SET restaurant_id = $2, avoid_allergens = $3, max_total = $4 WHERE user_id = $1", [
      user.id, left ? dish.restaurant_id : null, left ? avoid : [], left ? maxTotal : null,
    ]);

    const loaded = await loadCart(q, user);
    // Removing a dish must always work, even from a cart that has become invalid.
    const isRemoval = mode === "set" && quantity === 0;
    if (!isRemoval) assertCartIsOrderable(user, loaded);
    return loaded.view;
  });
}

export async function clearCart(q: Queryable, userId: string): Promise<void> {
  await q.query("DELETE FROM cart_items WHERE user_id = $1", [userId]);
  await q.query("UPDATE carts SET restaurant_id = NULL, avoid_allergens = '{}', max_total = NULL WHERE user_id = $1", [userId]);
}

/** Fingerprint of everything the user agreed to. Any change makes an old confirmation useless. */
export function hashCart(user: User, view: CartView): string {
  const agreed = [
    view.restaurant?.id, view.items.map((i) => [i.dish_id, i.quantity, i.unit_price]), view.total,
    user.address, user.diet, user.allergens, view.avoid_allergens, view.max_total,
  ];
  return createHash("sha256").update(JSON.stringify(agreed)).digest("hex");
}
