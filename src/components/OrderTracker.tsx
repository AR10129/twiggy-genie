"use client";

import { useEffect, useState } from "react";
import { DishPhoto } from "./DishPhoto";
import { api, errorText, type OrderView } from "./api";

const STEPS = [["PLACED", "Placed"], ["ACCEPTED", "Accepted"], ["PREPARING", "Preparing"], ["OUT_FOR_DELIVERY", "On the way"], ["DELIVERED", "Delivered"]] as const;

/** Live order card inside the chat. The server pushes changes over SSE. */
export function OrderTracker({ initial }: { initial: OrderView }) {
  const [order, setOrder] = useState(initial);
  const [error, setError] = useState("");
  const done = order.status === "DELIVERED" || order.status === "CANCELLED";

  useEffect(() => {
    if (done) return;
    const events = new EventSource(`/api/orders/${order.order_id}/events`);
    events.onmessage = (event) => setOrder(JSON.parse(event.data));
    return () => events.close();
  }, [order.order_id, done]);

  async function cancel() {
    try {
      setOrder((await api<{ order: OrderView }>(`/api/orders/${order.order_id}/cancel`, "POST")).order);
    } catch (e) {
      setError(errorText(e));
    }
  }

  const current = STEPS.findIndex(([status]) => status === order.status);
  return (
    <div className="tracker" aria-live="polite">
      <div className="tracker-head">
        {order.items.slice(0, 3).map((item) => <DishPhoto key={item.dish_id} dish={item.name} />)}
        <p><b>{order.restaurant}</b> · ₹{order.total}<br /><span className="muted">{order.items.map((item) => `${item.quantity} × ${item.name}`).join(", ")}</span></p>
      </div>
      {order.status === "CANCELLED" ? <p>This order was cancelled.</p> : (
        <>
          <ol>{STEPS.map(([status, label], i) => <li key={status} className={i <= current ? "on" : ""} aria-current={i === current ? "step" : undefined}>{label}</li>)}</ol>
          <p className="muted">{order.status === "DELIVERED" ? "Enjoy your meal!" : `About ${order.minutes_left} min left`}</p>
        </>
      )}
      {["PLACED", "ACCEPTED", "PREPARING"].includes(order.status) && <button className="link" onClick={cancel}>Cancel order</button>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
