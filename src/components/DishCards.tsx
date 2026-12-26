import type { ReactNode } from "react";
import type { Offer } from "@/agent/options";
import { DishPhoto } from "./DishPhoto";

const VEG_LABEL: Record<string, string> = { veg: "Vegetarian", egg: "Contains egg", nonveg: "Non-vegetarian" };

/** Dishes with photos. The chat and the menu each bring their own button. */
export function DishCards({ offers, action }: { offers: Offer[]; action: (offer: Offer, index: number) => ReactNode }) {
  return (
    <ul className="dish-cards">
      {offers.map((offer, i) => (
        <li key={offer.dish_id}>
          <span className="arch"><DishPhoto dish={offer.name} /></span>
          <div>
            <h3><span className={`veg-mark ${offer.veg_type}`} role="img" aria-label={VEG_LABEL[offer.veg_type]} />{offer.name}</h3>
            <p className="row"><span>{offer.restaurant.name}</span><b>₹{offer.price}</b></p>
            <p className="row"><span>{offer.eta_minutes} min</span><span>★ {offer.rating}</span></p>
            {action(offer, i)}
          </div>
        </li>
      ))}
    </ul>
  );
}
