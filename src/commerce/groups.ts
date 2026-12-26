import { createHash, randomBytes } from "node:crypto";
import type { Offer } from "@/agent/options";
import { getDb, type Queryable } from "@/db";
import {
  assertCartIsOrderable, assertDishIsSafe, assertRestaurantCanDeliver, checkCart, clearCart, hashCart, loadCart, summarise,
  type CartCheck, type CartLine, type LoadedCart,
} from "./cart";
import { findRestaurant, getMenu } from "./catalogue";
import { dishViolations, secondConfirmationReasons, unlabelled } from "./guardrails";
import { TwiggyError, USER_COLUMNS, type Dish, type User } from "./types";

/**
 * One order, several people. Whoever has the link can join, and each person's dishes are checked against
 * their own diet and allergies. Only the host can order, through the same confirmation as any other order.
 */

const OPEN_HOURS = 24;
const MAX_PEOPLE = 20;
const MAX_OF_ONE_DISH = 20;

/** A user, plus the limits that apply to their share of this order only. */
type Member = User & { member_id: string; avoid_allergens: string[]; max_total: number | null; dishes: (Dish & { quantity: number })[] };

/** Everyone's dishes added up into one cart, delivered to the host. */
export interface LoadedGroup extends LoadedCart {
  id: string;
  host: User;
  members: Member[];
  /** Ordered, or older than a day. Nothing can change any more. */
  closed: boolean;
}

const allergensOf = (member: Member) => [...new Set([...member.allergens, ...member.avoid_allergens])];

/** Why the host must say yes twice. A friend's unlabelled allergy counts too, without saying whose or what it is. */
export function groupReasons({ host, members, view }: LoadedGroup): string[] {
  const eating = members.filter((member) => member.dishes.length);
  const mine = eating.filter((member) => member.id === host.id).flatMap(allergensOf);
  const friendsAtRisk = eating.some((member) => member.id !== host.id && unlabelled(allergensOf(member)).length);
  return [
    ...(friendsAtRisk ? ["Someone in this group has an allergy that menus do not label, so Twiggy cannot check their dishes for it. They should ask the restaurant."] : []),
    ...secondConfirmationReasons(view.total, host.budget, mine),
  ];
}

/** Changes and checkout pass `lock`, so a friend cannot add a dish while the host is ordering. */
export async function loadGroup(q: Queryable, id: string, lock = false): Promise<LoadedGroup> {
  const [row] = await q.query<{ host_id: string; restaurant_id: string }>(
    `SELECT host_id, restaurant_id FROM groups WHERE id = $1 ${lock ? "FOR UPDATE" : ""}`, [id]);
  if (!row) throw new TwiggyError("GROUP_NOT_FOUND", "This group order does not exist. Check the link.");
  // Read after the lock is held, or an order placed while waiting for it would be missed.
  const [state] = await q.query<{ closed: boolean }>(
    `SELECT created_at < now() - make_interval(hours => $2) OR EXISTS (SELECT 1 FROM orders WHERE group_id = $1) AS closed
     FROM groups WHERE id = $1`, [id, OPEN_HOURS]);
  const people = await q.query<Omit<Member, "dishes">>(
    `SELECT ${USER_COLUMNS}, m.id AS member_id, m.avoid_allergens, m.max_total
     FROM group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = $1 ORDER BY m.joined_at, m.id`, [id]);
  const dishes = await q.query<Dish & { quantity: number; member_id: string }>(
    `SELECT d.*, i.quantity, i.member_id FROM group_items i JOIN group_members m ON m.id = i.member_id
     JOIN dishes d ON d.id = i.dish_id WHERE m.group_id = $1 ORDER BY d.id`, [id]);
  const members = people.map((person) => ({ ...person, dishes: dishes.filter((dish) => dish.member_id === person.member_id) }));
  const host = members.find((member) => member.id === row.host_id)!;

  const merged = new Map<string, Dish & { quantity: number }>();
  for (const dish of dishes) merged.set(dish.id, { ...dish, quantity: dish.quantity + (merged.get(dish.id)?.quantity ?? 0) });
  return { ...summarise(host, await findRestaurant(row.restaurant_id, q), [...merged.values()]), id, host, members, closed: state!.closed };
}

function assertOpen(group: LoadedGroup): void {
  if (group.closed) throw new TwiggyError("GROUP_CLOSED", "This group order is closed. Dishes can no longer be changed.");
}

function memberOf(group: LoadedGroup, user: User): Member {
  const member = group.members.find((m) => m.id === user.id);
  if (!member) throw new TwiggyError("GROUP_NOT_JOINED", "Join this group order first.");
  return member;
}

/** Re-checks everyone's dishes against their profile as it is now, not as it was when they added them. */
export function assertGroupIsOrderable(user: User, group: LoadedGroup): asserts group is LoadedGroup & { restaurant: NonNullable<LoadedCart["restaurant"]> } {
  if (group.host.id !== user.id) throw new TwiggyError("GROUP_NOT_HOST", "Only the person who started this group can order.");
  assertOpen(group);
  if (!group.dishes.length) throw new TwiggyError("CART_EMPTY", "Nobody has added a dish yet.");
  assertRestaurantCanDeliver(group.host, group.restaurant!);
  for (const member of group.members) {
    // The host learns that something is wrong, not what a friend is allergic to.
    const unsafe = member.dishes.find((dish) => dishViolations(dish, member.diet, allergensOf(member)).length);
    if (unsafe) throw new TwiggyError("GROUP_DISH_UNSAFE", `${nameOf(member)}'s ${unsafe.name} does not fit their diet or allergies any more. It has to go before you can order.`);
    assertShareWithinLimit(member, member.dishes);
  }
}

const totalOf = (dishes: Member["dishes"]) => dishes.reduce((sum, dish) => sum + dish.price * dish.quantity, 0);

function assertShareWithinLimit(member: Member, dishes: Member["dishes"]): void {
  if (member.max_total === null || totalOf(dishes) <= member.max_total) return;
  throw new TwiggyError("OVER_MAX_TOTAL", `This makes ${member.name}'s share ₹${totalOf(dishes)}, above the ₹${member.max_total} limit set for it.`);
}

/** Covers who eats what as well as the total, so swapping dishes between friends also needs a new yes. */
export const hashGroup = (group: LoadedGroup): string => createHash("sha256").update(JSON.stringify([
  group.id, hashCart(group.host, group.view),
  group.members.map((m) => [m.member_id, m.diet, allergensOf(m), m.dishes.map((d) => [d.id, d.quantity])]),
])).digest("hex");

/** Moves the user's cart into a new group order. The id is the secret in the link. */
export async function startGroup(user: User): Promise<string> {
  const db = await getDb();
  return db.tx(async (q) => {
    await q.query("SELECT 1 FROM carts WHERE user_id = $1 FOR UPDATE", [user.id]);
    const cart = await loadCart(q, user);
    assertCartIsOrderable(user, cart);
    const id = randomBytes(12).toString("base64url");
    await q.query("INSERT INTO groups (id, host_id, restaurant_id) VALUES ($1, $2, $3)", [id, user.id, cart.restaurant.id]);
    const [member] = await q.query<{ id: string }>(
      "INSERT INTO group_members (group_id, user_id, avoid_allergens, max_total) VALUES ($1, $2, $3, $4) RETURNING id",
      [id, user.id, cart.view.avoid_allergens, cart.view.max_total]);
    await q.query("INSERT INTO group_items (member_id, dish_id, quantity) SELECT $1, dish_id, least(quantity, $3) FROM cart_items WHERE user_id = $2",
      [member!.id, user.id, MAX_OF_ONE_DISH]);
    await clearCart(q, user.id);
    return id;
  });
}

export async function joinGroup(user: User, id: string): Promise<void> {
  const db = await getDb();
  await db.tx(async (q) => {
    const group = await loadGroup(q, id, true);
    if (group.members.some((member) => member.id === user.id)) return;
    assertOpen(group);
    if (group.members.length >= MAX_PEOPLE) throw new TwiggyError("GROUP_FULL", `A group order has room for ${MAX_PEOPLE} people.`);
    await q.query("INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)", [id, user.id]);
  });
}

/** Sets how many of a dish this person wants. 0 removes it. If a rule fails, nothing changes. */
export async function setGroupDish(user: User, id: string, dishId: string, quantity: number): Promise<void> {
  if (quantity > MAX_OF_ONE_DISH) throw new TwiggyError("INVALID_QUANTITY", `At most ${MAX_OF_ONE_DISH} of one dish per person.`);
  const db = await getDb();
  await db.tx(async (q) => {
    const group = await loadGroup(q, id, true);
    const member = memberOf(group, user);
    assertOpen(group);
    if (quantity === 0) {
      await q.query("DELETE FROM group_items WHERE member_id = $1 AND dish_id = $2", [member.member_id, dishId]);
      return;
    }
    const [dish] = await q.query<Dish>("SELECT * FROM dishes WHERE id = $1 AND restaurant_id = $2", [dishId, group.restaurant!.id]);
    if (!dish) throw new TwiggyError("DISH_NOT_FOUND", `${group.restaurant!.name} has no such dish.`);
    assertDishIsSafe(dish, member, allergensOf(member));
    assertShareWithinLimit(member, [...member.dishes.filter((d) => d.id !== dishId), { ...dish, quantity }]);
    await q.query(
      `INSERT INTO group_items (member_id, dish_id, quantity) VALUES ($1, $2, $3)
       ON CONFLICT (member_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`, [member.member_id, dishId, quantity]);
  });
}

/** The host can remove anyone else, for example a friend who left a dish that blocks the order. */
export async function removeMember(user: User, id: string, memberId: string): Promise<void> {
  const db = await getDb();
  await db.tx(async (q) => {
    const group = await loadGroup(q, id, true);
    if (group.host.id !== user.id) throw new TwiggyError("GROUP_NOT_HOST", "Only the person who started this group can remove people.");
    assertOpen(group);
    const member = group.members.find((m) => m.member_id === memberId);
    if (!member || member.id === user.id) throw new TwiggyError("GROUP_NOT_JOINED", "That person is not in this group.");
    await q.query("DELETE FROM group_members WHERE id = $1", [memberId]);
  });
}

export interface GroupInvite {
  joined: false;
  host: string;
  restaurant: string;
  city: string;
  closed: boolean;
}
export interface GroupPerson {
  member_id: string;
  name: string;
  is_you: boolean;
  is_host: boolean;
  items: CartLine[];
  total: number;
  /** False when a dish stopped fitting them. Friends see that, never the reason. */
  safe: boolean;
}
export interface GroupView {
  joined: true;
  host: string;
  is_host: boolean;
  restaurant: string;
  closed: boolean;
  people: GroupPerson[];
  /** Your own rules, for your eyes only. */
  checks: CartCheck[];
  total: number;
  eta_minutes: number;
  /** Shown to the host only. */
  delivery_address?: string;
}

/** One-click guests never gave a name. */
const nameOf = (user: User) => (user.name === "Guest" ? "Your friend" : user.name);

/** What this person may see. Diets, allergies and the address stay with the people they belong to. */
export async function viewGroup(user: User | null, id: string): Promise<GroupInvite | GroupView> {
  const group = await loadGroup(await getDb(), id);
  const { host, restaurant, closed } = group;
  const me = group.members.find((member) => member.id === user?.id);
  if (!me) return { joined: false, host: nameOf(host), restaurant: restaurant!.name, city: restaurant!.city, closed };

  const share = (member: Member) => summarise(host, restaurant, member.dishes, member).view;
  return {
    joined: true, host: nameOf(host), is_host: me.id === host.id, restaurant: restaurant!.name, closed,
    people: group.members.map((member) => ({
      member_id: member.member_id, name: nameOf(member), is_you: member === me, is_host: member.id === host.id,
      items: share(member).items, total: totalOf(member.dishes),
      safe: member.dishes.every((dish) => !dishViolations(dish, member.diet, allergensOf(member)).length),
    })),
    // The host pays for everyone, so only their budget counts, against the whole total.
    checks: [
      ...checkCart({ ...me, budget: null }, { view: share(me), dishes: me.dishes }),
      ...(me.id === host.id && host.budget !== null
        ? [{ label: `Budget ₹${host.budget}`, status: group.view.total > host.budget ? "ask" as const : "ok" as const }] : []),
    ],
    total: group.view.total, eta_minutes: group.prepMinutes + group.travelMinutes,
    ...(me.id === host.id ? { delivery_address: `${host.address}, ${host.city}` } : {}),
  };
}

/** The restaurant's dishes this person can eat, best first. */
export async function groupMenu(user: User, id: string): Promise<{ offers: Offer[]; hidden: number }> {
  const group = await loadGroup(await getDb(), id);
  const member = memberOf(group, user);
  const { restaurant, dishes } = await getMenu({ ...member, allergens: allergensOf(member) }, group.restaurant!.id);
  const offers = dishes.filter((dish) => dish.allowed).sort((a, b) => b.rating - a.rating || a.price - b.price).map((dish) => ({
    dish_id: dish.id, name: dish.name, price: dish.price, veg_type: dish.veg_type, spice_level: dish.spice_level,
    allergens: dish.allergens, rating: dish.rating, eta_minutes: dish.prep_minutes + group.travelMinutes,
    restaurant: { id: restaurant.id, name: restaurant.name }, cuisine: restaurant.cuisine,
  }));
  return { offers, hidden: dishes.length - offers.length };
}

/** Group orders this user can still change, so a closed tab is not a lost order. */
export async function openGroups(user: User): Promise<{ id: string; host: string; restaurant: string }[]> {
  const db = await getDb();
  return db.query(
    `SELECT g.id, h.name AS host, r.name AS restaurant FROM group_members m JOIN groups g ON g.id = m.group_id
     JOIN users h ON h.id = g.host_id JOIN restaurants r ON r.id = g.restaurant_id
     WHERE m.user_id = $1 AND g.created_at >= now() - make_interval(hours => $2) AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.group_id = g.id)
     ORDER BY g.created_at DESC LIMIT 5`, [user.id, OPEN_HOURS]);
}
