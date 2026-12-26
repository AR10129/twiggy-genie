"use client";

import { useState } from "react";
import Link from "next/link";
import { DishPhoto } from "./DishPhoto";
import { api, errorText, type CartView, type Profile } from "./api";

const DIET_LABEL = { veg: "Vegetarian", jain: "Jain", eggetarian: "Eggetarian", nonveg: "Non-vegetarian" };

interface Props {
  cart: CartView | null;
  user: Profile;
  onCart: (cart: CartView) => void;
  onEditProfile: () => void;
}

export function CartPanel({ cart, user, onCart, onEditProfile }: Props) {
  const [error, setError] = useState("");

  async function setQuantity(dish_id: string, quantity: number) {
    try {
      onCart((await api<{ cart: CartView }>("/api/cart", "POST", { dish_id, quantity, mode: "set" })).cart);
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <aside className="side">
      <section className="ticket" aria-live="polite">
        <h2>Your cart</h2>
        {cart?.items.length ? (
          <>
            <p className="muted">{cart.restaurant?.name}, about {cart.eta_minutes} min</p>
            <ul>
              {cart.items.map((item) => (
                <li key={item.dish_id}>
                  <DishPhoto dish={item.name} />
                  <span className="dish">{item.name}</span>
                  <span className="stepper">
                    <button aria-label={`One less ${item.name}`} onClick={() => setQuantity(item.dish_id, item.quantity - 1)}>−</button>
                    {item.quantity}
                    <button aria-label={`One more ${item.name}`} onClick={() => setQuantity(item.dish_id, item.quantity + 1)}>+</button>
                  </span>
                  <span className="price">₹{item.line_total}</span>
                </li>
              ))}
            </ul>
            <p className="total"><span>Total</span><span>₹{cart.total}</span></p>
            {cart.max_total !== null && <p className="muted">Limit for this order: ₹{cart.max_total}</p>}
          </>
        ) : (
          <p className="muted">Nothing here yet. Tell Genie what you feel like.</p>
        )}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
      <section className="rules">
        <h2>Always checked</h2>
        <dl>
          <dt>Diet</dt><dd>{DIET_LABEL[user.diet]}</dd>
          <dt>Allergies</dt><dd>{user.allergens.map((a) => a.replace("_", " ")).join(", ") || "None"}</dd>
          <dt>Budget</dt><dd>{user.budget ? `₹${user.budget}` : "Not set"}</dd>
          <dt>Deliver to</dt><dd>{user.address}, {user.city}</dd>
        </dl>
        <button className="link" onClick={onEditProfile}>Edit profile</button>
        <Link className="link" href="/credits">Photo credits</Link>
      </section>
    </aside>
  );
}
