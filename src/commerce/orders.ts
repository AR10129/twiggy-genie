import { randomBytes } from "node:crypto";
import { getDb, type Queryable } from "@/db";
import { assertCartIsOrderable, clearCart, hashCart, loadCart, type CartView } from "./cart";
import { secondConfirmationReasons } from "./guardrails";
import { canCancel, minutesLeft, statusAt, timeline, type OrderStatus, type OrderTiming } from "./lifecycle";
import { TwiggyError, type User } from "./types";

const CONFIRMATION_MINUTES = 10;
const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString("base64url")}`;

export interface Preview {
  confirmation_id: string;
  expires_at: string;
  cart: CartView;
  delivery_address: string;
  needs_second_confirmation: boolean;
  reasons: string[];
}

async function issueConfirmation(q: Queryable, user: User, cartHash: string, stage: 1 | 2, needsSecond: boolean) {
  const id = newId("conf");
  const [row] = await q.query<{ expires_at: Date }>(
    `INSERT INTO confirmations (id, user_id, cart_hash, stage, needs_second, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(mins => $6)) RETURNING expires_at`,
    [id, user.id, cartHash, stage, needsSecond, CONFIRMATION_MINUTES],
  );
  return { id, expires_at: row!.expires_at.toISOString() };
}

export async function previewOrder(user: User): Promise<Preview> {
  const db = await getDb();
  return db.tx(async (q) => {
    const cart = await loadCart(q, user);
    assertCartIsOrderable(user, cart);
    const reasons = secondConfirmationReasons(cart.view.total, user.budget, [...new Set([...user.allergens, ...cart.view.avoid_allergens])]);
    const confirmation = await issueConfirmation(q, user, hashCart(user, cart.view), 1, reasons.length > 0);
    return {
      confirmation_id: confirmation.id, expires_at: confirmation.expires_at, cart: cart.view,
      delivery_address: user.address, needs_second_confirmation: reasons.length > 0, reasons,
    };
  });
}

export interface OrderView {
  order_id: string;
  restaurant: string;
  items: { dish_id: string; name: string; quantity: number; unit_price: number }[];
  total: number;
  status: OrderStatus;
  minutes_left: number;
  delivery_address: string;
  placed_at: string;
  timeline: { status: string; at: string }[];
}

export type PlaceResult =
  | { placed: true; order: OrderView }
  | { placed: false; second_confirmation_id: string; expires_at: string; reasons: string[] };

interface ConfirmationRow {
  cart_hash: string;
  stage: 1 | 2;
  needs_second: boolean;
  expired: boolean;
  used_at: Date | null;
}

/**
 * The only code path that creates an order. The confirmation must exist, belong to this user,
 * be unused and unexpired, and match the cart exactly as it is right now.
 */
export async function placeOrder(user: User, confirmationId: string): Promise<PlaceResult> {
  const db = await getDb();
  return db.tx(async (q) => {
    // Lock the cart first, then the confirmation. Double-clicks queue here and the second one fails.
    await q.query("SELECT 1 FROM carts WHERE user_id = $1 FOR UPDATE", [user.id]);
    const [confirmation] = await q.query<ConfirmationRow>(
      `SELECT cart_hash, stage, needs_second, used_at, expires_at <= now() AS expired
       FROM confirmations WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [confirmationId, user.id],
    );
    if (!confirmation) {
      throw new TwiggyError("CONFIRMATION_INVALID", "Unknown confirmation id. Call preview_order and show it to the user first.");
    }
    if (confirmation.used_at) {
      // A client that lost the first answer and retries must learn that the order exists, not order again.
      const [order] = await q.query<{ id: string }>("SELECT id FROM orders WHERE confirmation_id = $1", [confirmationId]);
      if (order) throw new TwiggyError("CONFIRMATION_USED", `This confirmation id already placed order ${order.id}. Nothing was ordered twice. Use track_order to see it.`, { order_id: order.id });
      throw new TwiggyError("CONFIRMATION_USED", "This confirmation id was already used. Call preview_order for a new one.");
    }
    if (confirmation.expired) {
      throw new TwiggyError("CONFIRMATION_EXPIRED", "This confirmation id has expired. Call preview_order again.");
    }

    const cart = await loadCart(q, user);
    assertCartIsOrderable(user, cart);
    if (hashCart(user, cart.view) !== confirmation.cart_hash) {
      throw new TwiggyError("CART_CHANGED", "The cart changed after the preview. Call preview_order again.");
    }

    await q.query("UPDATE confirmations SET used_at = now() WHERE id = $1", [confirmationId]);

    if (confirmation.needs_second && confirmation.stage === 1) {
      const second = await issueConfirmation(q, user, confirmation.cart_hash, 2, true);
      return {
        placed: false, second_confirmation_id: second.id, expires_at: second.expires_at,
        reasons: secondConfirmationReasons(cart.view.total, user.budget, [...new Set([...user.allergens, ...cart.view.avoid_allergens])]),
      };
    }

    const orderId = newId("ord");
    await q.query(
      `INSERT INTO orders (id, user_id, restaurant_id, confirmation_id, total, prep_minutes, travel_minutes, address)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [orderId, user.id, cart.restaurant.id, confirmationId, cart.view.total, cart.prepMinutes, cart.travelMinutes, user.address],
    );
    await q.query(
      `INSERT INTO order_items (order_id, dish_id, name, unit_price, quantity)
       SELECT $1, d.id, d.name, d.price, c.quantity FROM cart_items c JOIN dishes d ON d.id = c.dish_id WHERE c.user_id = $2`,
      [orderId, user.id],
    );
    await clearCart(q, user.id);
    return { placed: true, order: await loadOrder(q, user, orderId) };
  });
}

type OrderItem = OrderView["items"][number];
type OrderRow = OrderTiming & { id: string; restaurant: string; total: number; address: string };

async function loadOrder(q: Queryable, user: User, orderId: string, lock = false): Promise<OrderView> {
  const [row] = await q.query<OrderRow>(
    `SELECT o.*, r.name AS restaurant FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.id = $1 AND o.user_id = $2 ${lock ? "FOR UPDATE OF o" : ""}`,
    [orderId, user.id],
  );
  // Same answer for "does not exist" and "belongs to someone else", so ids cannot be probed.
  if (!row) throw new TwiggyError("ORDER_NOT_FOUND", `No order with id ${orderId}.`);
  const items = await q.query<OrderItem>(
    "SELECT dish_id, name, quantity, unit_price FROM order_items WHERE order_id = $1 ORDER BY dish_id", [orderId],
  );
  return toView(row, items);
}

function toView(row: OrderRow, items: OrderItem[]): OrderView {
  const status = statusAt(row);
  return {
    order_id: row.id, restaurant: row.restaurant, items, total: row.total, status,
    minutes_left: status === "CANCELLED" ? 0 : minutesLeft(row), delivery_address: row.address,
    placed_at: row.placed_at.toISOString(),
    timeline: timeline(row).map((step) => ({ status: step.status, at: step.at.toISOString() })),
  };
}

/** The user's latest orders, newest first. */
export async function listOrders(user: User): Promise<OrderView[]> {
  const db = await getDb();
  const rows = await db.query<OrderRow>(
    `SELECT o.*, r.name AS restaurant FROM orders o JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 ORDER BY o.placed_at DESC LIMIT 20`,
    [user.id],
  );
  const items = await db.query<OrderItem & { order_id: string }>(
    "SELECT order_id, dish_id, name, quantity, unit_price FROM order_items WHERE order_id = ANY($1) ORDER BY dish_id",
    [rows.map((row) => row.id)],
  );
  return rows.map((row) => toView(row, items.filter((item) => item.order_id === row.id).map(({ order_id: _, ...item }) => item)));
}

/** Without an id, tracks the user's most recent order. */
export async function trackOrder(user: User, orderId?: string): Promise<OrderView> {
  const db = await getDb();
  if (orderId) return loadOrder(db, user, orderId);
  const [latest] = await db.query<{ id: string }>(
    "SELECT id FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 1", [user.id],
  );
  if (!latest) throw new TwiggyError("NO_ORDERS", "This user has not placed any orders yet.");
  return loadOrder(db, user, latest.id);
}

export async function cancelOrder(user: User, orderId: string): Promise<OrderView> {
  const db = await getDb();
  return db.tx(async (q) => {
    const order = await loadOrder(q, user, orderId, true);
    if (!canCancel(order.status)) {
      throw new TwiggyError("CANNOT_CANCEL", `The order is ${order.status} and can no longer be cancelled.`, { status: order.status });
    }
    await q.query("UPDATE orders SET cancelled_at = now() WHERE id = $1", [orderId]);
    return loadOrder(q, user, orderId);
  });
}

/** Preference memory: what this user orders most, for "your usual?". */
export async function usualOrders(user: User) {
  const db = await getDb();
  return db.query<{ dish_id: string; dish: string; restaurant: string; times: number }>(
    `SELECT i.dish_id, i.name AS dish, r.name AS restaurant, count(*)::int AS times
     FROM orders o JOIN order_items i ON i.order_id = o.id JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1 AND o.cancelled_at IS NULL
     GROUP BY i.dish_id, i.name, r.name ORDER BY times DESC, max(o.placed_at) DESC LIMIT 3`,
    [user.id],
  );
}
