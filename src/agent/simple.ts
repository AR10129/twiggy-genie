import type { Situation } from "./backup/plan";
import { wordsOf } from "@/commerce/words";
import { understand } from "./backup/understand";
import { isExplicitYes } from "./consent";
import { offersFrom, offersNamed, swapText } from "./options";

/**
 * Decides which steps need no AI. Every rule here is strict: a pattern must match the whole message, and
 * anything unusual goes to the model. Guessing wrong here would be worse than one more model call.
 */

const POLITE = String.raw`(?:\s*(?:please|pls|plz|now|genie|bhai|yaar))*\W*$`;
const whole = (pattern: string) => new RegExp(String.raw`^\W*(?:(?:ok|okay|please|actually|hey|genie)\W+)*(?:${pattern})${POLITE}`, "i");

const GREETING = whole("hi|hello|namaste|hi there|hello there");
const VAGUE = whole(String.raw`(?:(?:get me|give me|i want|i need|order|order me)\s+)?(?:something|anything|some food|food)(?:\s+(?:nice|good|great|tasty|yummy|delicious))*(?:\s+to eat)?`);
const NO = whole("no|nope|nah|nahi|nahin|not now|wait|stop|ruko|no thanks|no thank you");
const QUANTITY = whole(String.raw`(?:make|change|set)\s+(?:it|that|this|them)\s+(?:to\s+)?(?:[1-9]\d?|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s+plates?)?|(?:ise |isko |isse )?(?:[1-9]\d?|ek|do|teen|char|paanch)(?:\s+plates?)?\s+kar\s?(?:do|dijiye)`);
const ONE_MORE = whole("(?:add )?one more|ek aur");
const TRACK = whole(String.raw`(?:track|track my|track the|where is|where's|where is my|where's my|where is the|status of|status of my|what is the status of my)\s+(?:order|food)|order status|track it|mera order kahan hai|order kahan hai`);
const CANCEL = whole("cancel(?: (?:it|this|that|my order|the order|this order|order))?|order cancel kar ?do");
const CART = whole("(?:show|view|see)(?: me)? (?:my|the) cart|what(?:'s| is) in (?:my|the) cart|(?:clear|empty) (?:my|the) cart");
const USUAL = whole("(?:(?:get me|give me|i want|order|repeat|i'll have|same as)\\s+)?(?:my|the)? ?(?:usual|last order)(?: order)?");
const MOMENT = whole([
  String.raw`what (?:should|can|do) (?:i|we) (?:eat|have|order)(?: (?:right now|today|tonight|for this weather|in this weather))?`,
  String.raw`(?:what(?:'s| is) good|what (?:suits|goes with|fits)|(?:suggest|recommend|show me|give me|get me) (?:something|anything|food)|something|food)(?: good)? (?:for|in|with)? ?(?:this|the|today's) (?:weather|rain|heat|cold)(?: today)?`,
  "surprise me",
  String.raw`(?:aaj |abhi )?kya (?:khaun|khau|khayein|khaye|khaya jaye)(?: aaj| abhi)?`,
  String.raw`(?:is )?mausam (?:ke hisaab se|mein|ke liye) (?:kuch|kya)(?: (?:khaun|khayein|acha|accha))?(?: (?:batao|dikhao|do|chahiye|suggest karo))?`,
].join("|"));
const POSITION = whole("(?:(?:i'll|i will) (?:take|have) )?(?:the )?(first|second|third|1st|2nd|3rd|pehla|doosra|dusra|teesra)(?: (?:one|option|wala))?");

/** Only about where an order is. "Where is it? If it is late, cancel it" still needs the AI. */
export const asksWhereOrderIs = (message: string) =>
  /\b(where|track|status|reached|arriv\w*|how long|when|kahan|kidhar|kab|kitni der)\b/i.test(message) && !/\b(cancel|change|add|order (?:a|an|another|me))\b/i.test(message);

/** The user leaves the choice to the hour and the weather. */
export const asksWhatSuitsNow = (message: string) => MOMENT.test(message);

/** Worth telling the AI about the weather. Other messages do not need it, and it would only distract. */
export const mentionsWeather = (message: string) => /\b(weather|mausam|rain\w*|baarish|barish|garmi|thand\w*|sardi)\b/i.test(message);

/** "The third one" -> 2. */
export function positionIn(message: string): number | null {
  const word = message.match(POSITION)?.[1]?.toLowerCase();
  if (!word) return null;
  return /^(first|1st|pehla)$/.test(word) ? 0 : /^(third|3rd|teesra)$/.test(word) ? 2 : 1;
}

/** The user wants to look, not to order: "show me", "what's good?". */
export const isBrowsing = (message: string) =>
  /\b(show me|what(?:'s| is) (?:good|nice|best|available)|what (?:do you have|can i (?:get|eat|have|order))|options|suggest(?:ions?)?|recommend(?:ations?)?|ideas|dikhao)\b/i.test(message) &&
  !/\b(order (?!under|below)|get me|i want|add|swap|replace|instead|cart|mangwa\w*)\b/i.test(message.replace(/\bcan i order\b/i, ""));

export const pendingConfirmation = (now: Situation): string | undefined => {
  const last = now.turns.at(-2)?.calls.at(-1)?.output;
  return last?.confirmation_id ?? last?.details?.second_confirmation_id;
};

export const searchedOffers = (calls: Situation["turns"][number]["calls"] = []) =>
  calls.filter((c) => c.tool === "search_restaurants").flatMap(({ output }) => offersFrom(output.alternatives?.length ? output.alternatives : output.restaurants));

export const offersShown = (turn: Situation["turns"][number] | undefined) => offersNamed(turn?.reply ?? "", searchedOffers(turn?.calls));

/** The option whose button was pressed. */
export const tappedOffer = (now: Situation) => {
  const said = now.turns.at(-1)!.said.trim().toLowerCase();
  return now.turns.slice(0, -1).toReversed().flatMap((turn) => searchedOffers(turn.calls)).find((offer) => swapText(offer).toLowerCase() === said);
};

/**
 * "The same order but under 1000", when the cart already costs less: only the limit changes.
 * Left to the AI, it once doubled the quantity to use up the money.
 */
function onlySetsLimit({ turns, cart, vocabulary }: Situation): boolean {
  const { said } = turns.at(-1)!;
  const { maxPrice, hasClue: _, unknown, ...rest } = understand(said, vocabulary);
  const asksMore = Object.values(rest).some((value) => (Array.isArray(value) ? value.length : value !== undefined && value !== false));
  return cart.items.length > 0 && maxPrice !== undefined && cart.total <= maxPrice && !asksMore && !said.includes("?")
    && unknown.every((word) => ["same", "keep", "limit"].includes(word)) && /\b(same|it|this|that|order|limit|budget)\b/i.test(said)
    && !/\b(more|another|other|else|different|instead|change|swap|cheaper|many|each|per|fill|up to)\b/i.test(said);
}

/** Messages with exactly one meaning, given what is in the cart and what Genie last said. */
function isSimple(now: Situation): boolean {
  const { said } = now.turns.at(-1)!;
  const before = now.turns.at(-2);
  const { items, restaurant } = now.cart;
  if (isExplicitYes(said, items.map((item) => item.name))) return Boolean(pendingConfirmation(now));
  if (tappedOffer(now)) return items.length > 0;
  if (asksWhatSuitsNow(said)) return Boolean(now.moment);
  const position = positionIn(said);
  if (position !== null) return before?.calls.at(-1)?.tool === "search_restaurants" && Boolean(offersShown(before)[position]);
  if (TRACK.test(said)) return true;
  if (CART.test(said)) return true;
  if (CANCEL.test(said)) return !items.length; // with a cart, "cancel" could mean the cart or an earlier order
  if (NO.test(said)) return items.length > 0 && Boolean(pendingConfirmation(now));
  if (ONE_MORE.test(said)) return items.length === 1;
  if (QUANTITY.test(said)) return items.length === 1 || (!items.length && !before);
  if (USUAL.test(said)) return now.usuals.length > 0 && (!items.length || restaurant?.name === now.usuals[0]!.restaurant);
  if (onlySetsLimit(now)) return true;
  return (GREETING.test(said) || VAGUE.test(said)) && !before && !items.length;
}

/**
 * The AI understood the request and changed the cart. Code can take over when what is left is mechanical:
 * the preview and its wording. It checks that the cart really covers what was asked, so "a dosa and a
 * lassi" goes back to the AI after the dosa.
 */
function isMechanical(now: Situation, previewed: boolean): boolean {
  const { said, calls } = now.turns.at(-1)!;
  if (calls.some((c) => !c.output.ok)) return false;
  const last = calls.at(-1)!;
  const searches = calls.filter((c) => c.tool === "search_restaurants").length;
  const wish = understand(said, now.vocabulary);
  // Something in the message needs an answer in words.
  const plain = !wish.unknown.length && !wish.uncheckable.length && searches <= 1 && (!said.includes("?") || /^\W*(can|could|may|will)\b/i.test(said));

  // What happened to an order is a fact, so code words it.
  if (last.tool === "cancel_order") return true;
  if (last.tool === "track_order") return asksWhereOrderIs(said);
  if (last.tool === "search_restaurants") return searches === 1 && isBrowsing(said) && Boolean(last.output.restaurants?.length);
  if (last.tool === "preview_order") return plain && calls.some((c) => c.tool === "add_to_cart");
  if (last.tool !== "add_to_cart") return false;
  if (previewed) return plain;

  if (last.input.quantity === 0 || /\b(swap|replace|change|switch|remove|instead)\b/i.test(said)) return false;
  // "A masala dosa and a pizza": the AI still has to say something about the pizza.
  if (wish.unknown.length && /\b(and|aur|with|plus|also)\b|[,&+]/i.test(said)) return false;
  const inCart = ((last.output.cart?.items ?? []) as { name: string }[]).flatMap((item) => wordsOf(item.name));
  return inCart.length > 0 && wish.dishWords.every((word) => inCart.includes(word));
}

/** `ownResults` counts the steps code has already taken since the AI last acted. */
export function codeCanAnswer(now: Situation, ownResults: number): boolean {
  if (now.language === "Hindi") return false; // the rules write only English and Hinglish
  return now.turns.at(-1)!.calls.length ? isMechanical(now, ownResults > 0) : isSimple(now);
}
