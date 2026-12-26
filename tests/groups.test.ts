import { beforeAll, describe, expect, it } from "vitest";
import { changeCart, viewCart } from "@/commerce/cart";
import { groupMenu, joinGroup, openGroups, removeMember, setGroupDish, startGroup, viewGroup, type GroupView } from "@/commerce/groups";
import { groupOrder, listOrders, placeOrder, previewOrder, usualOrders } from "@/commerce/orders";
import type { Dish, User } from "@/commerce/types";
import type { Db } from "@/db";
import { makeUser, useTestDb } from "./helpers";

let db: Db;
let menu: Dish[];
beforeAll(async () => {
  db = await useTestDb();
  menu = await db.query<Dish>("SELECT * FROM dishes WHERE restaurant_id = 'R001' ORDER BY id");
});

const D = "D0001"; // vegetarian, ₹343, from R001
const refused = (code: string) => expect.objectContaining({ code });
const rename = async (user: User, name: string) => (await db.query("UPDATE users SET name = $2 WHERE id = $1", [user.id, name]), { ...user, name });
const seen = async (user: User, id: string) => (await viewGroup(user, id)) as GroupView;

async function group(hostProfile = {}, friendProfile = {}) {
  const host = await rename(await makeUser(hostProfile), "Hari");
  const friend = await rename(await makeUser(friendProfile), "Asha");
  await changeCart(host, { dish_id: D, quantity: 1 });
  const id = await startGroup(host);
  await joinGroup(friend, id);
  return { host, friend, id };
}
/** A dish at R001 that one person may eat and the other may not. */
const withAllergen = () => {
  const dish = menu.find((d) => d.allergens.length > 0)!;
  return { dish, allergen: dish.allergens[0]! };
};

describe("starting and joining", () => {
  it("moves the cart into the group", async () => {
    const { host, id } = await group();
    expect((await viewCart(host)).items).toHaveLength(0);
    expect(await seen(host, id)).toMatchObject({ is_host: true, total: 343, closed: false });
    expect((await openGroups(host)).map((g) => g.id)).toEqual([id]);
  });
  it("needs a dish in the cart", async () => {
    await expect(startGroup(await makeUser())).rejects.toEqual(refused("CART_EMPTY"));
  });
  it("shows a visitor only who invites them and where from", async () => {
    const { id } = await group();
    const invite = await viewGroup(null, id);
    expect(invite).toEqual({ joined: false, host: "Hari", restaurant: expect.any(String), city: "Bengaluru", closed: false });
    await expect(viewGroup(null, "nope")).rejects.toEqual(refused("GROUP_NOT_FOUND"));
  });
  it("never shows friends each other's allergies or the host's address", async () => {
    const { host, friend, id } = await group({ allergens: ["soy"] }, { diet: "jain", allergens: ["peanut"] });
    expect(JSON.stringify(await seen(friend, id))).not.toMatch(/soy|address/i);
    expect(JSON.stringify(await seen(host, id))).not.toMatch(/peanut|jain/i);
    expect((await seen(host, id)).delivery_address).toBeTruthy();
  });
});

describe("each person's own rules", () => {
  it("refuses a friend's allergen that the host may eat", async () => {
    const { dish, allergen } = withAllergen();
    const { host, friend, id } = await group({}, { allergens: [allergen] });
    await setGroupDish(host, id, dish.id, 1);
    await expect(setGroupDish(friend, id, dish.id, 1)).rejects.toEqual(refused("ALLERGEN_CONFLICT"));
    expect((await groupMenu(friend, id)).offers.map((o) => o.dish_id)).not.toContain(dish.id);
    expect((await groupMenu(host, id)).offers.map((o) => o.dish_id)).toContain(dish.id);
  });
  it("carries the host's limits over from their cart", async () => {
    const { dish, allergen } = withAllergen();
    const host = await makeUser();
    const safe = menu.find((d) => !d.allergens.includes(allergen))!;
    await changeCart(host, { dish_id: safe.id, quantity: 1, avoid_allergens: [allergen], max_total: safe.price });
    const id = await startGroup(host);
    await expect(setGroupDish(host, id, dish.id, 1)).rejects.toEqual(refused("ALLERGEN_CONFLICT"));
    await expect(setGroupDish(host, id, safe.id, 2)).rejects.toEqual(refused("OVER_MAX_TOTAL"));
  });
  it("blocks the order when a friend's profile changes after they added a dish", async () => {
    const { dish, allergen } = withAllergen();
    const { host, friend, id } = await group();
    await setGroupDish(friend, id, dish.id, 1);
    await db.query("UPDATE users SET allergens = $2 WHERE id = $1", [friend.id, [allergen]]);
    await expect(previewOrder(host, id)).rejects.toEqual(refused("GROUP_DISH_UNSAFE"));
    await expect(previewOrder(host, id)).rejects.not.toThrow(new RegExp(`contains ${allergen}`));
    const asha = (await seen(host, id)).people.find((p) => !p.is_host)!;
    expect(asha.safe).toBe(false);
    await removeMember(host, id, asha.member_id);
    expect((await previewOrder(host, id)).cart.total).toBe(343);
  });
  it("warns about an allergen the menu does not label", async () => {
    const { host, friend, id } = await group({}, { allergens: ["sesame"] });
    expect((await previewOrder(host, id)).needs_second_confirmation).toBe(false); // Asha eats nothing yet
    await setGroupDish(friend, id, D, 1);
    const { needs_second_confirmation, reasons } = await previewOrder(host, id);
    expect(needs_second_confirmation).toBe(true);
    expect(reasons.join()).not.toMatch(/sesame|Asha/); // the host learns there is a risk, not whose
  });
  it("refuses strangers and dishes from another restaurant", async () => {
    const { friend, id } = await group();
    const [other] = await db.query<Dish>("SELECT * FROM dishes WHERE restaurant_id = 'R002' LIMIT 1");
    await expect(setGroupDish(friend, id, other!.id, 1)).rejects.toEqual(refused("DISH_NOT_FOUND"));
    const stranger = await makeUser();
    await expect(setGroupDish(stranger, id, D, 1)).rejects.toEqual(refused("GROUP_NOT_JOINED"));
    await expect(groupMenu(stranger, id)).rejects.toEqual(refused("GROUP_NOT_JOINED"));
  });
});

describe("ordering", () => {
  it("adds everyone up into one order, once", async () => {
    const { host, friend, id } = await group();
    await setGroupDish(friend, id, D, 2);
    const preview = await previewOrder(host, id);
    expect(preview.cart).toMatchObject({ total: 1029, items: [{ dish_id: D, quantity: 3 }] });
    const results = await Promise.allSettled([placeOrder(host, preview.confirmation_id), placeOrder(host, preview.confirmation_id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const order = await groupOrder(id);
    expect(order).toMatchObject({ total: 1029, status: "PLACED" });
    expect(order).not.toHaveProperty("delivery_address");
    await expect(setGroupDish(friend, id, D, 1)).rejects.toEqual(refused("GROUP_CLOSED"));
    await expect(previewOrder(host, id)).rejects.toEqual(refused("GROUP_CLOSED"));
    expect(await openGroups(friend)).toEqual([]);
    expect(await listOrders(host)).toMatchObject([{ is_group: true }]);
    expect(await usualOrders(host)).toEqual([]);
  });
  it("is only for the host", async () => {
    const { host, friend, id } = await group();
    await expect(previewOrder(friend, id)).rejects.toEqual(refused("GROUP_NOT_HOST"));
    await expect(removeMember(friend, id, (await seen(host, id)).people[0]!.member_id)).rejects.toEqual(refused("GROUP_NOT_HOST"));
    await expect(placeOrder(friend, (await previewOrder(host, id)).confirmation_id)).rejects.toEqual(refused("CONFIRMATION_INVALID"));
  });
  it("needs a new yes when a friend changes something after the preview", async () => {
    const { host, friend, id } = await group();
    const preview = await previewOrder(host, id);
    await setGroupDish(friend, id, D, 1);
    await expect(placeOrder(host, preview.confirmation_id)).rejects.toEqual(refused("CART_CHANGED"));
  });
  it("needs a new yes even when friends swap dishes and the total stays the same", async () => {
    const { host, friend, id } = await group();
    const preview = await previewOrder(host, id);
    await setGroupDish(friend, id, D, 1);
    await setGroupDish(host, id, D, 0);
    expect((await seen(host, id)).total).toBe(preview.cart.total);
    await expect(placeOrder(host, preview.confirmation_id)).rejects.toEqual(refused("CART_CHANGED"));
  });
  it("holds the host's budget against the whole total", async () => {
    const { host, friend, id } = await group({ budget: 600 }, { budget: 100 });
    await setGroupDish(friend, id, D, 1);
    expect((await seen(host, id)).checks).toContainEqual({ label: "Budget ₹600", status: "ask" });
    expect((await seen(friend, id)).checks).toEqual([]);
  });
  it("asks twice above ₹2,000", async () => {
    const { host, friend, id } = await group();
    await setGroupDish(friend, id, D, 5);
    const first = await placeOrder(host, (await previewOrder(host, id)).confirmation_id);
    expect(first.placed).toBe(false);
    expect((await placeOrder(host, (first as { second_confirmation_id: string }).second_confirmation_id)).placed).toBe(true);
  });
  it("leaves the host's own cart alone", async () => {
    const { host, id } = await group();
    await changeCart(host, { dish_id: D, quantity: 1 });
    await placeOrder(host, (await previewOrder(host, id)).confirmation_id);
    expect((await viewCart(host)).items).toHaveLength(1);
  });
  it("closes after a day", async () => {
    const { host, friend, id } = await group();
    await db.query("UPDATE groups SET created_at = now() - interval '25 hours' WHERE id = $1", [id]);
    await expect(joinGroup(await makeUser(), id)).rejects.toEqual(refused("GROUP_CLOSED"));
    await expect(setGroupDish(friend, id, D, 1)).rejects.toEqual(refused("GROUP_CLOSED"));
    await expect(previewOrder(host, id)).rejects.toEqual(refused("GROUP_CLOSED"));
  });
});
