"use client";

import { useState } from "react";
import Link from "next/link";
import { api, errorText, type CartState, type Profile } from "./api";
import type { ChatState } from "./Chat";
import { DishPhoto } from "./DishPhoto";

const STATUS = { ok: "OK", ask: "Ask twice", no: "Stop" };

interface Props {
  slip: CartState | null;
  user: Profile;
  chatState: ChatState;
  onSlip: (slip: CartState) => void;
  /** Checkout goes through the chat, so an order always gets its preview and a clear yes. */
  onAsk: (message: string) => void;
  onEditProfile: () => void;
}

/** The order slip Genie fills in. The checks come from the server's guardrails. */
export function CartPanel({ slip, user, chatState, onSlip, onAsk, onEditProfile }: Props) {
  const [error, setError] = useState("");
  const { cart, checks } = slip ?? {};

  async function setQuantity(dish_id: string, quantity: number) {
    try {
      onSlip(await api<CartState>("/api/cart", "POST", { dish_id, quantity, mode: "set" }));
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <aside className="side">
      <section className="slip" aria-live="polite">
        <h2>Your order</h2>
        {cart?.items.length ? (
          <>
            <DishPhoto dish={cart.items[0]!.name} className="only-phone" />
            <p className="row"><span>{cart.restaurant?.name}</span><span>{cart.eta_minutes} min</span></p>
            <hr />
            <ul>
              {cart.items.map((item) => (
                <li key={item.dish_id}>
                  <h3 className="dish-name">{item.name}</h3>
                  <div className="row">
                    <span className="stepper">
                      <button aria-label={`One less ${item.name}`} onClick={() => setQuantity(item.dish_id, item.quantity - 1)}>−</button>
                      {item.quantity}
                      <button aria-label={`One more ${item.name}`} onClick={() => setQuantity(item.dish_id, item.quantity + 1)}>+</button>
                    </span>
                    <span>₹{item.line_total}</span>
                  </div>
                </li>
              ))}
            </ul>
            <hr />
            {checks?.map(({ label, status }) => <p key={label} className="row"><span>{label}</span><span className={`mark ${status}`}>{STATUS[status]}</span></p>)}
            {checks?.length ? <hr /> : null}
            <p className="total"><span>Total</span><span>₹{cart.total}</span></p>
            {error && <p className="error" role="alert">{error}</p>}
            {chatState === "waiting"
              ? <button className="primary" onClick={() => onAsk("Yes, place the order")}>Yes, place it</button>
              : <button className="primary" disabled={chatState === "busy"} onClick={() => onAsk("Place the order")}>Review and order</button>}
          </>
        ) : (
          <>
            <hr />
            <p className="voice">Nothing written down yet.</p>
            <p>Tell Genie what you feel like, or add a dish from the menu.</p>
          </>
        )}
      </section>
      <section className="deliver">
        <p>To {user.address}, {user.city}</p>
        <p><button className="link" onClick={onEditProfile}>Change address, diet or allergies</button></p>
        <p><Link className="link" href="/credits">Photo credits</Link></p>
      </section>
    </aside>
  );
}
