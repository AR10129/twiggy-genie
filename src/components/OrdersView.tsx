"use client";

import { useEffect, useState } from "react";
import { api, errorText, type CartState, type OrderView } from "./api";
import { OrderTracker } from "./OrderTracker";

const DAY = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const isActive = (order: OrderView) => order.status !== "DELIVERED" && order.status !== "CANCELLED";

interface Props {
  slip: CartState | null;
  onSlip: (slip: CartState) => void;
  onReordered: () => void;
}

export function OrdersView({ slip, onSlip, onReordered }: Props) {
  const [orders, setOrders] = useState<OrderView[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ orders: OrderView[] }>("/api/orders").then((r) => setOrders(r.orders), (e) => setError(errorText(e)));
  }, []);

  /** Fills the cart again at today's prices. Every dish passes the same checks as the first time. */
  async function orderAgain(order: OrderView) {
    if (slip?.cart.items.length && !window.confirm("This replaces what is in your cart. Go on?")) return;
    setBusy(true);
    setError("");
    try {
      for (const [i, item] of order.items.entries()) {
        onSlip(await api<CartState>("/api/cart", "POST", { dish_id: item.dish_id, quantity: item.quantity, replace_cart: i === 0 }));
      }
      onReordered();
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  }

  const active = orders?.filter(isActive) ?? [];
  const past = orders?.filter((order) => !isActive(order)) ?? [];
  return (
    <section className="page" aria-label="Orders">
      <h1>Your orders</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {!orders && !error && <p className="muted" role="status">Loading your orders…</p>}
      {orders?.length === 0 && <p className="voice">No slips yet. Ask Genie for something.</p>}
      {active.map((order) => <OrderTracker key={order.order_id} initial={order} />)}
      <ul className="past">
        {past.map((order) => (
          <li key={order.order_id} className="slip">
            <h2 className="dish-name">{order.items.map((item) => item.name).join(", ")}</h2>
            <p className="row"><span>{order.restaurant}</span></p>
            <p className="row"><span>{DAY.format(new Date(order.placed_at))}</span><span>{order.status === "DELIVERED" ? "Delivered" : "Cancelled"}</span></p>
            <hr />
            {order.items.map((item) => <p key={item.dish_id} className="row"><span>{item.quantity} × {item.name}</span><span>₹{item.unit_price * item.quantity}</span></p>)}
            <hr />
            <p className="total"><span>Total</span><span>₹{order.total}</span></p>
            {order.is_group ? <p>Group order</p> : <button className="ghost" disabled={busy} onClick={() => orderAgain(order)}>Order again</button>}
          </li>
        ))}
      </ul>
    </section>
  );
}
