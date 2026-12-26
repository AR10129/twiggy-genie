"use client";

import { useEffect, useState } from "react";
import type { SearchResult } from "@/commerce/catalogue";
import { offersFrom } from "@/agent/options";
import { addToCart } from "./addToCart";
import { api, errorText, type CartState } from "./api";
import { DishCards } from "./DishCards";

const CUISINES = ["Biryani", "North Indian", "South Indian", "Street Food", "Chinese", "Seafood", "Healthy", "Desserts"];
const FILTERS = [["max_price", "200", "Under ₹200"], ["min_spice", "3", "Spicy"], ["max_eta_minutes", "35", "Within 35 min"]] as const;

/** Every dish this user can order, from the same search Genie uses. Unsafe dishes never reach the page. */
export function MenuView({ slip, onSlip }: { slip: CartState | null; onSlip: (slip: CartState) => void }) {
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  const [cuisine, setCuisine] = useState("");
  const [on, setOn] = useState<string[]>([]);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const wait = setTimeout(() => setQuery(typed.trim()), 300);
    return () => clearTimeout(wait);
  }, [typed]);

  useEffect(() => {
    let current = true;
    const params = new URLSearchParams({ limit: "20", ...(query && { query }), ...(cuisine && { cuisine }) });
    for (const [name, value] of FILTERS) if (on.includes(name)) params.set(name, value);
    api<SearchResult>(`/api/restaurants?${params}`).then(
      (next) => { if (current) { setResult(next); setError(""); } },
      (e) => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [query, cuisine, on]);

  async function add(dish_id: string) {
    try {
      const next = await addToCart(dish_id);
      if (next) onSlip(next);
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }

  const offers = offersFrom(result?.restaurants);
  const hidden = result?.hidden_unsafe.count ?? 0;
  const inCart = new Map(slip?.cart.items.map((item) => [item.dish_id, item.quantity]));

  return (
    <section className="page" aria-label="Menu">
      <h1>What’s cooking</h1>
      <p className="voice">Only dishes you can eat, near you, open now.</p>
      <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} maxLength={120} aria-label="Search dishes" placeholder="Search a dish or a restaurant" />
      <div className="chips">
        {CUISINES.map((name) => <button key={name} aria-pressed={cuisine === name} onClick={() => setCuisine(cuisine === name ? "" : name)}>{name}</button>)}
      </div>
      <div className="chips">
        {FILTERS.map(([name, , label]) => <button key={name} aria-pressed={on.includes(name)} onClick={() => setOn(on.includes(name) ? on.filter((n) => n !== name) : [...on, name])}>{label}</button>)}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <p className="muted" role="status">
        {!result ? "Loading the menu…" : offers.length ? `${offers.length} dishes.` : "Nothing fits. Try fewer filters."}
        {hidden > 0 && ` ${hidden} more left out because they don’t fit your diet or allergies.`}
      </p>
      <DishCards offers={offers} action={(offer) => <button className="ghost" aria-label={`Add ${offer.name} from ${offer.restaurant.name}`} onClick={() => add(offer.dish_id)}>{inCart.has(offer.dish_id) ? `Add one more (${inCart.get(offer.dish_id)})` : "Add"}</button>} />
    </section>
  );
}
