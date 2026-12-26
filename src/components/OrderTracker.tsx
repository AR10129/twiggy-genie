"use client";

import { useEffect, useState } from "react";
import { DishPhoto } from "./DishPhoto";
import { api, errorText, type OrderView } from "./api";

const STEPS = [["PLACED", "Placed"], ["ACCEPTED", "Accepted"], ["PREPARING", "Preparing"], ["OUT_FOR_DELIVERY", "On the way"], ["DELIVERED", "Delivered"]] as const;

const HEADLINE = { PLACED: "Likh liya.", ACCEPTED: "Likh liya.", PREPARING: "Ban raha hai.", OUT_FOR_DELIVERY: "Aa raha hai.", DELIVERED: "Aa gaya!", CANCELLED: "Cancelled." };

/** Live order card. The server pushes changes over SSE. Friends in a group order get `readOnly`: their page brings the updates. */
export function OrderTracker({ initial, readOnly = false }: { initial: OrderView; readOnly?: boolean }) {
  const [latest, setOrder] = useState(initial);
  const order = readOnly ? initial : latest;
  const [error, setError] = useState("");
  const done = order.status === "DELIVERED" || order.status === "CANCELLED";

  useEffect(() => {
    if (done || readOnly) return;
    const events = new EventSource(`/api/orders/${order.order_id}/events`);
    events.onmessage = (event) => setOrder(JSON.parse(event.data));
    return () => events.close();
  }, [order.order_id, done, readOnly]);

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
        <h2>{HEADLINE[order.status]}</h2>
        <p className="voice">{order.status === "CANCELLED" ? "This order is off." : order.status === "DELIVERED" ? "Enjoy your meal." : `About ${order.minutes_left} min left.`}</p>
      </div>
      <DishPhoto dish={order.items[0]!.name} />
      <div className="slip">
        <h3 className="dish-name">{order.items.map((item) => `${item.quantity} × ${item.name}`).join(", ")}</h3>
        <p className="row"><span>{order.restaurant}</span><span>₹{order.total}</span></p>
        {order.status !== "CANCELLED" && (
          <>
            <hr />
            <ol>{STEPS.map(([status, label], i) => {
              const finished = i < current || order.status === "DELIVERED";
              return <li key={status} className="row" aria-current={i === current ? "step" : undefined}><span>{label}</span><span className={finished ? "mark ok" : undefined}>{finished ? "Done" : i === current ? "Now" : "Next"}</span></li>;
            })}</ol>
          </>
        )}
        {!readOnly && ["PLACED", "ACCEPTED", "PREPARING"].includes(order.status) && <button className="link" onClick={cancel}>Cancel order</button>}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </div>
  );
}
