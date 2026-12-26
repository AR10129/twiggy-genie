import type { DishMatch, RestaurantMatch } from "@/commerce/catalogue";

// Used by the chat page too, so this file must not import server code (types are fine).

export type Offer = DishMatch & { restaurant: { id: string; name: string }; cuisine: string };

export const baseName = (name: string) => name.replace(/ \(.*\)$/, "");

export const offersFrom = (restaurants: RestaurantMatch[] = []): Offer[] =>
  restaurants.flatMap((r) => r.matching_dishes.map((dish) => ({ ...dish, restaurant: { id: r.restaurant_id, name: r.name }, cuisine: r.cuisine })));

/** Up to `count` different dishes, each from a different cuisine. `offers` are already ranked best first. */
export function varied(offers: Offer[], count: number, chosen: Offer[] = []): Offer[] {
  const picked: Offer[] = [];
  for (const offer of offers) {
    const taken = [...chosen, ...picked];
    if (picked.length < count && !taken.some((o) => o.cuisine === offer.cuisine || baseName(o.name) === baseName(offer.name))) picked.push(offer);
  }
  return picked;
}

/** The other dishes to show next to the one that was picked. A dessert is no substitute for a meal. */
export function otherOptions(offers: Offer[], chosenId: unknown): Offer[] {
  const chosen = offers.find((o) => o.dish_id === chosenId);
  if (!chosen || chosen.cuisine === "Desserts") return [];
  return varied(offers.filter((o) => o.cuisine !== "Desserts"), 2, [chosen]);
}

/** What an option button sends. Code recognises exactly this text, so tapping a button needs no AI. */
export const swapText = (offer: Offer) => `Swap it for ${offer.name} from ${offer.restaurant.name}`;
