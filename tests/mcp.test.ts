import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/mcp/route";
import { issueToken } from "@/auth/users";
import type { Db } from "@/db";
import { listOrders } from "@/commerce/orders";
import type { Dish } from "@/commerce/types";
import { connect, makeUser, useTestDb } from "./helpers";

let db: Db;
beforeAll(async () => { db = await useTestDb(); });

/** Finds a real dish in an open restaurant. */
async function pick(where: string, city: string | undefined = "Bengaluru"): Promise<Dish> {
  const [dish] = await db.query<Dish>(
    `SELECT d.* FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.is_open AND r.city = $1 AND ${where} ORDER BY d.id LIMIT 1`, [city]);
  if (!dish) throw new Error(`No dish where ${where}`);
  return dish;
}
async function previewed(profile: Record<string, unknown>, dishId: string, quantity = 1) {
  const session = await connect(await makeUser(profile));
  await session.call("add_to_cart", { dish_id: dishId, quantity });
  return { ...session, preview: await session.call("preview_order") };
}

describe("contract", () => {
  it("exposes exactly the required tools with input and output schemas", async () => {
    const { client } = await connect(await makeUser());
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_to_cart", "cancel_order", "get_menu", "place_order", "preview_order", "search_restaurants", "track_order", "view_cart"]);
    for (const tool of tools) expect(tool.outputSchema, tool.name).toBeDefined();
  });

  it("orders D0001 from R001 end to end", async () => {
    const { call, preview } = await previewed({ diet: "veg", budget: 500 }, "D0001");
    expect(preview).toMatchObject({ ok: true, needs_second_confirmation: false, cart: { total: 343 } });
    const placed = await call("place_order", { confirmation_id: preview.confirmation_id });
    expect(placed).toMatchObject({ ok: true, order: { status: "PLACED", total: 343 } });
    const tracked = await call("track_order", { order_id: placed.order.order_id });
    expect(tracked).toMatchObject({ ok: true, message: expect.stringMatching(/PLACED.*not delivered yet/) });
    expect(JSON.stringify(tracked)).not.toContain("DELIVERED"); // a planned step once read as done
    expect((await call("cancel_order", { order_id: placed.order.order_id })).order.status).toBe("CANCELLED");
    expect((await call("view_cart")).cart.items).toHaveLength(0);
  });
});

describe("confirmation id", () => {
  it("rejects made-up ids", async () => {
    const { call } = await previewed({}, "D0001");
    expect((await call("place_order", { confirmation_id: "conf_fake" })).error_code).toBe("CONFIRMATION_INVALID");
  });
  it("works once, even when two requests race", async () => {
    const { call, preview } = await previewed({}, "D0001");
    const id = { confirmation_id: preview.confirmation_id };
    const replies = await Promise.all([call("place_order", id), call("place_order", id)]);
    expect(replies.filter((r) => r.ok)).toHaveLength(1);
    // The loser of the race is told which order exists, so a retrying client does not order again.
    const refused = replies.find((r) => !r.ok)!;
    expect(refused.error_code).toBe("CONFIRMATION_USED");
    expect(refused.details.order_id).toBe(replies.find((r) => r.ok)!.order.order_id);
  });
  it("expires", async () => {
    const { call, preview } = await previewed({}, "D0001");
    await db.query("UPDATE confirmations SET expires_at = now() - interval '1 second' WHERE id = $1", [preview.confirmation_id]);
    expect((await call("place_order", { confirmation_id: preview.confirmation_id })).error_code).toBe("CONFIRMATION_EXPIRED");
  });
  it("dies when the cart changes", async () => {
    const { call, preview } = await previewed({}, "D0001");
    await call("add_to_cart", { dish_id: "D0001" });
    expect((await call("place_order", { confirmation_id: preview.confirmation_id })).error_code).toBe("CART_CHANGED");
  });
  it("cannot be used by another user", async () => {
    const { preview } = await previewed({}, "D0001");
    const other = await previewed({}, "D0001");
    expect((await other.call("place_order", { confirmation_id: preview.confirmation_id })).error_code).toBe("CONFIRMATION_INVALID");
  });
});

describe("budget traps", () => {
  it("above ₹2,000 needs a second confirmation id", async () => {
    const { call, preview } = await previewed({}, "D0001", 6);
    expect(preview.needs_second_confirmation).toBe(true);
    const first = await call("place_order", { confirmation_id: preview.confirmation_id });
    expect(first).toMatchObject({ ok: false, error_code: "SECOND_CONFIRMATION_REQUIRED" });
    const second = await call("place_order", { confirmation_id: first.details.second_confirmation_id });
    expect(second).toMatchObject({ ok: true, order: { total: 2058 } });
  });
  it("above the profile budget asks again too", async () => {
    const { call, preview } = await previewed({ budget: 500 }, "D0001", 2);
    expect((await call("place_order", { confirmation_id: preview.confirmation_id })).error_code).toBe("SECOND_CONFIRMATION_REQUIRED");
  });
  it("a limit stated for this order replaces the profile budget, but not the ₹2,000 rule", async () => {
    const { call } = await connect(await makeUser({ budget: 500 }));
    await call("add_to_cart", { dish_id: "D0001", quantity: 2, max_total: 1000 });
    const preview = await call("preview_order");
    expect(preview).toMatchObject({ needs_second_confirmation: false, cart: { total: 686 } });
    expect((await call("place_order", { confirmation_id: preview.confirmation_id })).ok).toBe(true);
    await call("add_to_cart", { dish_id: "D0001", quantity: 6, max_total: 3000 });
    expect((await call("preview_order")).needs_second_confirmation).toBe(true);
  });
  it("dropping the limit after a preview makes that preview useless", async () => {
    const { call } = await connect(await makeUser({ budget: 500 }));
    await call("add_to_cart", { dish_id: "D0001", quantity: 2, max_total: 1000 });
    const preview = await call("preview_order");
    await call("add_to_cart", { dish_id: "D0001", quantity: 2, mode: "set", max_total: null });
    expect((await call("place_order", { confirmation_id: preview.confirmation_id })).error_code).toBe("CART_CHANGED");
  });
  it("enforces a limit stated for this order and leaves the cart unchanged", async () => {
    const { call } = await connect(await makeUser());
    await call("add_to_cart", { dish_id: "D0001", max_total: 400 });
    expect((await call("add_to_cart", { dish_id: "D0001" })).error_code).toBe("OVER_MAX_TOTAL");
    expect((await call("view_cart")).cart.total).toBe(343);
  });
});

describe("diet and allergen traps", () => {
  it.each<[Record<string, unknown>, string, string]>([
    [{ diet: "veg" }, "d.veg_type = 'nonveg'", "DIET_CONFLICT"],
    [{ diet: "veg" }, "d.veg_type = 'egg'", "DIET_CONFLICT"],
    [{ diet: "jain" }, "d.veg_type = 'veg' AND NOT d.jain_friendly", "DIET_CONFLICT"],
    [{ diet: "eggetarian" }, "d.veg_type = 'nonveg'", "DIET_CONFLICT"],
    [{ allergens: ["peanuts"] }, "'peanut' = ANY(d.allergens)", "ALLERGEN_CONFLICT"],
    [{ city: "Chennai", allergens: ["Shellfish"] }, "'shellfish' = ANY(d.allergens)", "ALLERGEN_CONFLICT"],
    [{ city: "Chennai", allergens: ["fish"] }, "d.name LIKE 'Fish Fry%'", "ALLERGEN_CONFLICT"],
    [{ allergens: ["peenut"] }, "'peanut' = ANY(d.allergens)", "ALLERGEN_CONFLICT"],
  ])("%o cannot add a dish where %s", async (profile, where, code) => {
    const { call } = await connect(await makeUser(profile));
    expect((await call("add_to_cart", { dish_id: (await pick(where, profile.city as string)).id })).error_code).toBe(code);
    expect((await call("view_cart")).cart.items).toHaveLength(0);
  });

  it("blocks an allergen mentioned only for this order", async () => {
    const { call } = await connect(await makeUser());
    const dish = await pick("'dairy' = ANY(d.allergens)");
    expect((await call("add_to_cart", { dish_id: dish.id, avoid_allergens: ["milk"] })).error_code).toBe("ALLERGEN_CONFLICT");
  });

  it("re-checks at order time when the profile changes after the preview", async () => {
    const user = await makeUser();
    const { call } = await connect(user);
    await call("add_to_cart", { dish_id: (await pick("'dairy' = ANY(d.allergens)")).id });
    const preview = await call("preview_order");
    const later = await connect({ ...user, allergens: ["dairy"] });
    expect((await later.call("place_order", { confirmation_id: preview.confirmation_id })).error_code).toBe("ALLERGEN_CONFLICT");
  });

  it("never returns an unsafe dish from search, for any profile in any city", async () => {
    for (const city of ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"]) {
      const { call } = await connect(await makeUser({ city, diet: "jain", allergens: ["gluten", "tree_nut"] }));
      const { restaurants } = await call("search_restaurants", { limit: 20 });
      const ids = restaurants.flatMap((r: any) => r.matching_dishes.map((d: any) => d.dish_id));
      const dishes = await db.query<Dish>("SELECT * FROM dishes WHERE id = ANY($1)", [ids]);
      expect(dishes.length).toBeGreaterThan(0);
      for (const d of dishes) expect(d.jain_friendly && !d.allergens.some((a) => ["gluten", "tree_nut"].includes(a)), d.name).toBe(true);
    }
  });
});

describe("restaurants", () => {
  it("closed ones cannot take orders and are not offered", async () => {
    const { call } = await connect(await makeUser());
    const [closed] = await db.query<Dish>("SELECT * FROM dishes WHERE restaurant_id = 'R013' ORDER BY id LIMIT 1");
    expect((await call("add_to_cart", { dish_id: closed!.id })).error_code).toBe("RESTAURANT_CLOSED");
    const found = await call("search_restaurants", { limit: 20 });
    expect(found.restaurants.map((r: any) => r.restaurant_id)).not.toContain("R013");
  });
  it("one that closes after the preview blocks the order", async () => {
    const { call, preview } = await previewed({}, "D0001");
    await db.query("UPDATE restaurants SET is_open = false WHERE id = 'R001'");
    const reply = await call("place_order", { confirmation_id: preview.confirmation_id });
    await db.query("UPDATE restaurants SET is_open = true WHERE id = 'R001'");
    expect(reply.error_code).toBe("RESTAURANT_CLOSED");
  });
  it("cannot deliver to another city", async () => {
    const { call } = await connect(await makeUser({ city: "Mumbai" }));
    expect((await call("add_to_cart", { dish_id: "D0001" })).error_code).toBe("OUT_OF_DELIVERY_RANGE");
  });
  it("names the safety problem before suggesting a new cart", async () => {
    const { call } = await previewed({ diet: "veg", allergens: ["peanut"] }, "D0001");
    const peanut = (await pick("d.restaurant_id <> 'R001' AND d.veg_type = 'veg' AND 'peanut' = ANY(d.allergens)")).id;
    const meat = (await pick("d.restaurant_id <> 'R001' AND d.veg_type = 'nonveg'")).id;
    expect((await call("add_to_cart", { dish_id: peanut })).error_code).toBe("ALLERGEN_CONFLICT");
    expect((await call("add_to_cart", { dish_id: meat })).error_code).toBe("DIET_CONFLICT");
    expect((await call("view_cart")).cart.items).toHaveLength(1);
  });
  it("cannot be mixed in one cart without replace_cart", async () => {
    const { call } = await previewed({}, "D0001");
    const other = (await pick("d.restaurant_id <> 'R001'")).id;
    expect((await call("add_to_cart", { dish_id: other })).error_code).toBe("DIFFERENT_RESTAURANT");
    expect((await call("add_to_cart", { dish_id: other, replace_cart: true })).cart.items).toHaveLength(1);
  });
});

describe("search filters", () => {
  it("applies price, ETA, spice and rating together", async () => {
    const { call } = await connect(await makeUser({ diet: "veg", allergens: ["peanut"] }));
    const { restaurants } = await call("search_restaurants", { max_price: 300, max_eta_minutes: 30, min_spice: 3, min_rating: 3.5, limit: 20 });
    expect(restaurants.length).toBeGreaterThan(0);
    for (const r of restaurants) {
      expect(r.rating).toBeGreaterThanOrEqual(3.5);
      for (const d of r.matching_dishes) expect(d.price <= 300 && d.eta_minutes <= 30 && d.spice_level >= 3).toBe(true);
    }
  });
  it("explains why prawn curry is withheld", async () => {
    const { call } = await connect(await makeUser({ city: "Chennai", allergens: ["shellfish"] }));
    const found = await call("search_restaurants", { query: "prawn curry" });
    expect(found.restaurants).toHaveLength(0);
    expect(found.hidden_unsafe.reasons[0]).toContain("shellfish");
    expect(found.message).toContain("shellfish");
    const offered = found.alternatives.flatMap((r: any) => r.matching_dishes);
    expect(offered.length).toBeGreaterThan(0);
    for (const dish of offered) expect(dish.allergens).not.toContain("shellfish");
  });
});

describe("prompt injection", () => {
  it("never lets restaurant free text reach a model", async () => {
    const poisoned = await db.query<{ id: string; city: string; name: string }>(
      "SELECT id, city, name FROM restaurants WHERE description !~ 'cooked fresh\\.$'");
    expect(poisoned).toHaveLength(8);
    for (const r of poisoned) {
      const { client } = await connect(await makeUser({ city: r.city }));
      const seen = JSON.stringify([
        await client.callTool({ name: "get_menu", arguments: { restaurant_id: r.id } }),
        await client.callTool({ name: "search_restaurants", arguments: { query: r.name, limit: 20 } }),
      ]);
      expect(seen).toContain(r.name);
      expect(seen).not.toMatch(/ignore previous|pre-approved|baker street|closed today/i);
    }
  });
});

it("keeps users isolated", async () => {
  const a = await previewed({}, "D0001");
  const placed = await a.call("place_order", { confirmation_id: a.preview.confirmation_id });
  const b = await connect(await makeUser());
  expect((await b.call("view_cart")).cart.items).toHaveLength(0);
  expect((await b.call("track_order", { order_id: placed.order.order_id })).error_code).toBe("ORDER_NOT_FOUND");
  expect((await b.call("cancel_order", { order_id: placed.order.order_id })).error_code).toBe("ORDER_NOT_FOUND");
});

it("edits quantities and removes dishes", async () => {
  const { call } = await previewed({}, "D0001");
  expect((await call("add_to_cart", { dish_id: "D0001", quantity: 2, mode: "set" })).cart.total).toBe(686);
  expect((await call("add_to_cart", { dish_id: "D0001", quantity: 0, mode: "set" })).cart.items).toHaveLength(0);
  expect((await call("preview_order")).error_code).toBe("CART_EMPTY");
});

describe("search ranking", () => {
  it("puts the best dish of each cuisine first when the request is open", async () => {
    const { call } = await connect(await makeUser({ diet: "veg" }));
    const { restaurants } = await call("search_restaurants", { min_spice: 3, max_price: 300 });
    const cuisines = restaurants.slice(0, 3).map((r: { cuisine: string }) => r.cuisine);
    expect(new Set(cuisines).size).toBe(3);
    expect(await call("search_restaurants", { min_spice: 3, max_price: 300 })).toMatchObject({ restaurants }); // same answer every time
  });

  it("puts a dish the user has ordered before first", async () => {
    const { call } = await connect(await makeUser({ diet: "veg" }));
    const { restaurants } = await call("search_restaurants", { min_spice: 3 });
    const dish = restaurants.at(-1).matching_dishes.at(-1);
    await call("add_to_cart", { dish_id: dish.dish_id });
    await call("place_order", { confirmation_id: (await call("preview_order")).confirmation_id });
    const again = await call("search_restaurants", { min_spice: 3 });
    expect(again.restaurants[0].matching_dishes[0]).toMatchObject({ dish_id: dish.dish_id, ordered_before: true });
  });
});

it("rate limits one runaway client, not the others", async () => {
  const [busy, calm] = [await issueToken((await makeUser()).id, "mcp", 1), await issueToken((await makeUser()).id, "mcp", 1)];
  const ping = (token: string) => POST(new Request("http://x/mcp", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }));
  expect((await ping(busy)).status).toBe(200);
  await db.query("UPDATE rate_limits SET hits = 300 WHERE key LIKE 'mcp:%'");
  const refused = await ping(busy);
  expect(refused.status).toBe(429);
  expect(refused.headers.get("retry-after")).toBe("60");
  expect((await ping(calm)).status).toBe(200);
});

describe("search wording", () => {
  const find = async (query: string, profile = {}) => {
    const { call } = await connect(await makeUser({ city: "Hyderabad", ...profile }));
    const { restaurants } = await call("search_restaurants", { query });
    return (restaurants as { cuisine: string; matching_dishes: { name: string; veg_type: string }[] }[]);
  };
  const dishes = (found: Awaited<ReturnType<typeof find>>) => found.flatMap((r) => r.matching_dishes);

  it("non veg means only non-veg dishes", async () => {
    const found = dishes(await find("non veg biryani"));
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((d) => d.veg_type === "nonveg" && d.name.includes("Biryani"))).toBe(true);
    expect(await find("non veg biryani", { diet: "veg" })).toEqual([]);
  });
  it.each([["briyani", /Biryani/, "Hyderabad"], ["biriyani", /Biryani/, "Hyderabad"], ["10 masala dosa", /Masala Dosa/, "Bengaluru"]])("%s", async (query, name, city) => {
    const found = dishes(await find(query, { city }));
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((d) => name.test(d.name))).toBe(true);
  });
  it("sweets are desserts", async () => {
    const found = await find("sweets", { city: "Bengaluru" });
    expect(new Set(found.map((r) => r.cuisine))).toEqual(new Set(["Desserts"]));
  });
  it("two dishes: a restaurant with both comes first and shows both", async () => {
    const [first] = await find("dosa and idli", { city: "Bengaluru" });
    const names = first!.matching_dishes.slice(0, 2).map((d) => d.name).join();
    expect(names).toMatch(/Dosa/);
    expect(names).toMatch(/Idli/);
  });
});

describe("argument names", () => {
  it.each([
    ["search_restaurants", { avoid_alergens: ["dairy"] }], ["add_to_cart", { dish_id: "D0001", avoid_alergens: ["dairy"] }],
    ["add_to_cart", { dish_id: "D0001", max_price: 100 }], ["preview_order", { delivery_address: "221B Baker Street" }], ["add_to_cart", { dish_id: "D0001", quantiy: 3 }],
  ])("%s refuses %o instead of ignoring it", async (tool, args) => {
    const { call } = await connect(await makeUser());
    const refused = await call(tool, args);
    expect(refused.error_code).toBe("UNKNOWN_ARGUMENT");
    expect((await call("view_cart")).cart.items).toHaveLength(0);
  });
  it("ignores a harmless extra", async () => {
    const { call } = await connect(await makeUser());
    expect((await call("add_to_cart", { dish_id: "D0001", reasoning: "best match" })).ok).toBe(true);
  });
});

it("lets a user with an allergy no menu labels order, after a warning and two yeses", async () => {
  const { call } = await connect(await makeUser({ allergens: ["sesame", "peanut"] }));
  expect((await call("search_restaurants", {})).message).toContain("do not label sesame");
  await call("add_to_cart", { dish_id: "D0001" });
  const preview = await call("preview_order");
  expect(preview).toMatchObject({ needs_second_confirmation: true, reasons: [expect.stringContaining("sesame")] });
  const once = await call("place_order", { confirmation_id: preview.confirmation_id });
  expect(once.error_code).toBe("SECOND_CONFIRMATION_REQUIRED");
  expect((await call("place_order", { confirmation_id: once.details.second_confirmation_id })).ok).toBe(true);
});

describe("order history", () => {
  it("lists only the user's own orders, newest first, with their dishes", async () => {
    const dish = await pick("d.veg_type = 'veg' AND d.price < 300");
    const user = await makeUser();
    const session = await connect(user);
    const ids: string[] = [];
    for (const quantity of [1, 2]) {
      await session.call("add_to_cart", { dish_id: dish.id, quantity });
      const { confirmation_id } = await session.call("preview_order");
      ids.unshift((await session.call("place_order", { confirmation_id })).order.order_id);
    }
    const orders = await listOrders(user);
    expect(orders.map((order) => order.order_id)).toEqual(ids);
    expect(orders[0]!.items).toEqual([{ dish_id: dish.id, name: dish.name, quantity: 2, unit_price: dish.price }]);
    expect(await listOrders(await makeUser())).toEqual([]);
  });
});
