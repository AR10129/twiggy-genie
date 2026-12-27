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

/** The dishes a reply names, in the order it names them, so "the second one" means what the user saw. */
export function offersNamed(reply: string, offers: Offer[]): Offer[] {
  let rest = reply;
  const found: { at: number; offer: Offer }[] = [];
  // Longest names first, and each match is blanked out: "Mysore Masala Dosa" does not also name "Masala Dosa".
  for (const offer of offers.toSorted((a, b) => b.name.length - a.name.length)) {
    if (!reply.includes(offer.restaurant.name) || found.some((f) => f.offer.name === offer.name)) continue;
    const at = rest.search(new RegExp(`${offer.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?! \\()`));
    if (at < 0) continue;
    found.push({ at, offer });
    rest = rest.replaceAll(offer.name, " ".repeat(offer.name.length));
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.offer);
}

/** Tool messages speak about "the user". Shown to that user, they say "you". */
/** Tools end some messages with a note to the AI, such as "Ask the user to confirm." People should not see it. */
const NOTE_TO_AI = /^(Ask|Call|Show|Offer|Tell|Use)\b/;

export const toYou = (message: string) => message.split(/(?<=[.!?])\s+/).filter((sentence) => !NOTE_TO_AI.test(sentence)).join(" ")
  .replace(/this user has/gi, "You have").replace(/the user is/gi, "you are").replace(/\bThe user's/g, "Your").replace(/the user's/gi, "your").replace(/\bThe user\b/g, "You").replace(/the user/gi, "you");

/** What an option button sends. Code recognises exactly this text, so tapping a button needs no AI. */
export const swapText = (offer: Offer) => `Swap it for ${offer.name} from ${offer.restaurant.name}`;
