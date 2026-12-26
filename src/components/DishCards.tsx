import { swapText, type Offer } from "@/agent/options";
import { DishPhoto } from "./DishPhoto";

const VEG_LABEL: Record<string, string> = { veg: "Vegetarian", egg: "Contains egg", nonveg: "Non-vegetarian" };
const POSITIONS = ["first", "second", "third"];

interface Props {
  offers: Offer[];
  /** The dish Genie put in the cart, if it chose one. */
  pickedId?: string;
  /** Left out on older messages, whose options no longer apply. */
  onChoose?: (message: string) => void;
}

/** The dishes a reply names, with photos. A tap sends a sentence that code understands without AI. */
export function DishCards({ offers, pickedId, onChoose }: Props) {
  return (
    <ul className="dish-cards">
      {offers.map((offer, i) => {
        const picked = offer.dish_id === pickedId;
        const message = pickedId ? swapText(offer) : POSITIONS[i] && `The ${POSITIONS[i]} one`;
        return (
          <li key={offer.dish_id} className={picked ? "picked" : undefined}>
            <DishPhoto dish={offer.name} />
            <div>
              <b><span className={`veg-mark ${offer.veg_type}`} role="img" aria-label={VEG_LABEL[offer.veg_type]} />{offer.name}</b>
              <span className="muted">{offer.restaurant.name}</span>
              <span className="facts"><b>₹{offer.price}</b><span>★ {offer.rating}</span><span>{offer.eta_minutes} min</span></span>
              {picked ? <span className="tag">Genie’s pick</span>
                : onChoose && message && <button className="ghost" aria-label={`Choose ${offer.name}`} onClick={() => onChoose(message)}>Choose this</button>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
