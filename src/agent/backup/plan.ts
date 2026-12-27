import type { CartLine, CartView } from "@/commerce/cart";
import type { RestaurantMatch } from "@/commerce/catalogue";
import { unlabelled } from "@/commerce/guardrails";
import type { Moment } from "@/commerce/moment";
import { stem, wordsOf } from "@/commerce/words";
import { isExplicitYes } from "../consent";
import type { ReplyLanguage } from "../language";
import { baseName, offersFrom, otherOptions, varied, toYou, type Offer } from "../options";
import { asksWhatSuitsNow, asksWhereOrderIs, isBrowsing, offersShown, pendingConfirmation, positionIn, searchedOffers, tappedOffer } from "../simple";
import { understand, type Vocabulary, type Wish } from "./understand";

export interface ToolRequest {
  tool: string;
  input: Record<string, unknown>;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ToolOutput = { ok: boolean; message: string; error_code?: string } & Record<string, any>;
export interface PastCall extends ToolRequest {
  output: ToolOutput;
}
export interface Situation {
  /** The conversation so far: what the user said and the tools that ran in answer to it. The last entry is now. */
  turns: { said: string; calls: PastCall[]; reply?: string }[];
  /** The cart when this turn began. */
  cart: CartView;
  usuals: { dish_id: string; dish: string; restaurant: string }[];
  allergens: string[];
  language: ReplyLanguage;
  vocabulary: Vocabulary;
  /** What suits the hour and the weather. Loaded only when the message asks for it. */
  moment?: Moment;
}
/** Yields one tool call at a time, receives its output, and returns what to say. */
type Plan = Generator<ToolRequest, string, ToolOutput>;

const call = (tool: string, input: Record<string, unknown> = {}): ToolRequest => ({ tool, input });
const hasWords = (name: string, words: string[]) => words.length > 0 && words.every((word) => wordsOf(name).includes(word));

/**
 * Genie's coded answers. They handle the steps that need no AI (see simple.ts), and every step when no AI model
 * is available. Code understands less than a model, but it uses the same tools, so every safety rule still applies.
 * It changes the cart only when the message is clear, and otherwise asks.
 */
export function* planReply(now: Situation): Plan {
  const { cart, usuals, vocabulary } = now;
  const hinglish = now.language !== "English";
  const t = (english: string, hindi: string) => (hinglish ? hindi : english);
  const { said, calls } = now.turns.at(-1)!;
  const before = now.turns.at(-2);
  const lastCall = before?.calls.at(-1);
  const text = said.toLowerCase();
  const line = cart.items.at(-1);

  // The AI has acted in this turn: finish what it started, never repeat it.
  // An order stopped for want of a clear yes changed nothing, so read the message afresh.
  const done = calls.findLast((c) => ["add_to_cart", "preview_order", "place_order"].includes(c.tool) && c.output.error_code !== "USER_CONSENT_REQUIRED");
  if (done?.tool === "place_order") return afterPlacing(done.output);
  const last = calls.at(-1);
  if (last?.tool === "cancel_order" && last.output.ok) return cancelledText(last.output);
  if (last?.tool === "track_order" && last.output.ok && asksWhereOrderIs(said)) return statusText(last.output);
  if (done?.output.ok) {
    const { intro, others } = whatWasPicked();
    return done.tool === "preview_order" ? [intro, describe(done.output, others)].filter(Boolean).join("\n\n") : yield* preview(intro, others);
  }
  const browsed = calls.findLast((c) => c.tool === "search_restaurants");
  if (!done && browsed?.output.restaurants?.length && isBrowsing(said)) return showOptions(browsed.output);

  if (isExplicitYes(said, cart.items.map((item) => item.name))) {
    const id = pendingConfirmation(now);
    if (id) {
      const placed = yield call("place_order", { confirmation_id: id });
      if (placed.ok || placed.error_code === "SECOND_CONFIRMATION_REQUIRED") return afterPlacing(placed);
      return yield* preview(toYou(placed.message.replace(/ Call preview_order.*/, "")));
    }
    if (before && lastCall?.tool === "search_restaurants") {
      // Only a yes to what Genie last asked counts, so check that it did ask.
      const reply = before.reply ?? "";
      const [offer] = offersShown(before);
      if (/Shall I replace it with|se badal doon/.test(reply)) return yield* orderFrom(before.said, { replace: true });
      if (offer && reply.includes("?")) return yield* add(offer, understand(before.said, vocabulary), "", cart.items.length > 0);
    }
    if (line) return yield* preview("");
    return ask("");
  }
  if (/[\u0900-\u097F]/.test(said)) return "अभी कृपया English या Hinglish में लिखें, जैसे “kuch teekha 300 ke andar”.";

  if (/\b(track|status|where('s| is)|kahan|kidhar|how long|kitni der|kab tak|kab aayega)\b/.test(text)) return yield* track();
  if (/\bcancel\b/.test(text)) return yield* cancel();
  if (/\b(what('s| is) in|show|view|see)\b.*\bcart\b/.test(text)) return line ? yield* preview("") : t("Your cart is empty.", "Aapka cart khaali hai.");
  if (/\b(clear|empty)\b.*\bcart\b/.test(text)) return yield* emptyCart();
  if (/^\W*(no|nope|nah|nahi|nahin|not now|wait|stop|ruko|mat karo)\b[\s\w]{0,12}\W*$/.test(text)) {
    return line ? t("Nothing is ordered. What should I change?", "Kuch order nahi hua. Kya badalna hai?") : ask("");
  }
  if (/^\W*(thanks?|thank you|shukriya|dhanyavaad)\b/.test(text)) return t("You're welcome!", "Aapka swagat hai!");

  const wish = understand(said, vocabulary);

  if (now.moment && asksWhatSuitsNow(said)) {
    const found = yield call("search_restaurants", { query: now.moment.query, limit: 20 });
    if (found.restaurants?.length) return `${t(now.moment.english, now.moment.hinglish)}\n\n${showOptions(found)}`;
    return unavailable(found, wish);
  }

  if (/\b(usual|same as last|last order|hamesha)\b/.test(text)) {
    const [usual] = usuals;
    if (!usual) return ask(t("You have no past orders yet.", "Aapka koi purana order nahi hai."));
    const added = yield call("add_to_cart", { dish_id: usual.dish_id, quantity: wish.quantity ?? 1, mode: "set", ...(cart.restaurant?.name === usual.restaurant ? {} : { replace_cart: true }) });
    return added.ok ? yield* preview(t(`Your usual: **${usual.dish}** from ${usual.restaurant}.`, `Aapka usual: **${usual.dish}**, ${usual.restaurant} se.`)) : toYou(added.message);
  }

  if (line && /^\W*(is|does|has|kya)\s+(it|this|that|yeh|ye)\b/.test(text)) {
    return t(`${line.name} has spice level ${line.spice_level} of 5. Dishes with your allergens are always kept out of the cart.`,
      `${line.name} ka spice level ${line.spice_level}/5 hai. Aapki allergy wali dishes cart mein kabhi nahi aati.`);
  }

  const tapped = tappedOffer(now);
  if (tapped && line) {
    // A new basket starts without limits, so carry over what the user already asked for.
    return yield* add(tapped, { ...wish, quantity: line.quantity, avoid: cart.avoid_allergens, maxPrice: cart.max_total ?? undefined }, "", true, "user");
  }
  const position = positionIn(said);
  const picked = position !== null && lastCall?.tool === "search_restaurants" && offersShown(before)[position];
  if (picked) {
    const asked = understand(before!.said, vocabulary);
    return yield* add(picked, asked, "", cart.items.length > 0, "user");
  }

  const inCart = cart.items.findLast((item) => hasWords(item.name, wish.dishWords));
  const hasNewFood = Boolean((wish.dishWords.length && !inCart) || wish.cuisine || wish.restaurant);

  if (line) {
    const removed = cart.items.findLast((item) => hasWords(item.name, wish.dishWords) || wish.without.some((w) => wordsOf(item.name).includes(w)));
    if (/\b(remove|delete|drop|hatao|hata)\b/.test(text) && removed) return yield* setQuantity(removed, 0);

    const wantsChange = /\b(swap|replace|change|switch|instead|something else|another|different|other option|kuch aur|badal\w*|cheaper|sasta|milder|spicier|(less|more|kam|zyada) (spicy|teekha))\b/.test(text);
    if (/\b(one more|ek aur|another one)\b/.test(text) && !hasNewFood) return yield* setQuantity(inCart ?? line, (inCart ?? line).quantity + 1);
    if (wish.quantity && !hasNewFood && /\bmore\b/.test(text)) return yield* setQuantity(inCart ?? line, (inCart ?? line).quantity + wish.quantity);
    if (wish.quantity && !hasNewFood) return yield* setQuantity(inCart ?? line, wish.quantity, wish.maxPrice);
    if (wantsChange) return yield* swap();
    if (wish.maxPrice && !hasNewFood && !wish.dishWords.length && cart.total <= wish.maxPrice) return yield* setQuantity(line, line.quantity, wish.maxPrice);
  } else if (/\b(make (it|that)|swap|replace|remove|change (it|that))\b/.test(text) && !hasNewFood) {
    return ask(t("Your cart is empty, so there is nothing to change yet.", "Aapka cart abhi khaali hai."));
  }

  const cannotPromise = wish.uncheckable.length ? t(`Menus do not list ${wish.uncheckable.join(" or ")}, so I cannot rule it out.`, `Menu mein ${wish.uncheckable.join(" ya ")} ki jaankari nahi hoti, isliye main pakka nahi keh sakta.`) : "";
  if (!wish.hasClue) {
    if (cannotPromise) return line ? cannotPromise : ask(cannotPromise);
    const missing = wish.unknown.join(" ");
    return ask(missing && wish.unknown.length <= 2 && !/^\W*(hi|hello|hey|namaste)\b/.test(text)
      ? t(`I could not find "${missing}" on any menu.`, `"${missing}" kisi menu mein nahi mila.`) : "");
  }

  return yield* orderFrom(said, { note: cannotPromise });

  // ---- Ordering ----

  /** "3 vada pav and 2 dabeli": two dishes rarely share one search result, so take the first and say so. */
  function* orderFrom(message: string, options: { replace?: boolean; note?: string }): Plan {
    const all = understand(message, vocabulary);
    const [first, ...later] = message.split(/\s*(?:,|&|\band\b|\baur\b|\bplus\b)\s*/i).map((part) => understand(part, vocabulary))
      .filter((part) => part.dishWords.length && part.dishWords.every((word) => all.dishWords.includes(word)));
    if (!first || !later.length) return yield* order(all, options);
    const note = t("I can add one dish at a time right now, so I started with the first.", "Abhi ek baar mein ek hi dish add ho sakti hai, isliye pehli se shuru kiya.");
    return yield* order({ ...all, dishWords: first.dishWords, quantity: first.quantity }, { ...options, note });
  }

  function* order(wanted: Wish, { replace = false, note = "" }: { replace?: boolean; note?: string }): Plan {
    const quantity = wanted.quantity ?? 1;
    const filters = {
      query: [wanted.jain ? "jain" : "", wanted.nonVeg ? "non veg" : "", ...(wanted.dishWords.length ? wanted.dishWords : [wanted.restaurant ?? ""])].join(" ").trim() || undefined,
      cuisine: wanted.cuisine, veg_only: wanted.veg, max_price: wanted.maxPrice && Math.max(1, Math.floor(wanted.maxPrice / quantity)),
      max_eta_minutes: wanted.maxEta, min_spice: wanted.minSpice, max_spice: wanted.maxSpice,
      exclude_allergens: wanted.avoid.length ? wanted.avoid : undefined, sort: wanted.sort, limit: 20,
    };
    let found = yield call("search_restaurants", filters);
    let choices = choicesIn(found.restaurants, wanted);

    // Only taste and time may be relaxed, and the user is told. Price, diet and allergies never are.
    if (!choices.length && !found.hidden_unsafe?.count && (wanted.maxEta || wanted.minSpice || wanted.maxSpice !== undefined)) {
      const { max_eta_minutes, min_spice, max_spice, ...strict } = filters;
      const relaxed = max_eta_minutes ? { ...strict, min_spice, max_spice } : strict;
      found = yield call("search_restaurants", relaxed);
      choices = choicesIn(found.restaurants, wanted);
      if (choices.length) {
        note = max_eta_minutes ? t(`Nothing arrives within ${max_eta_minutes} minutes, so this is the closest.`, `${max_eta_minutes} minute mein kuch nahi mila, yeh sabse kareeb hai.`)
          : t("Nothing matches that spice level, so this is the closest.", "Us spice level ka kuch nahi mila, yeh sabse kareeb hai.");
      }
    }
    if (!choices.length) return unavailable(found, wanted);
    // "a pizza under 200": something was named that no menu has, so offer instead of adding.
    if (wanted.unknown.length && wanted.unknown.length <= 2 && !wanted.dishWords.length && !wanted.cuisine && !wanted.restaurant) {
      const missing = wanted.unknown.join(" ");
      return `${t(`I could not find "${missing}" on any menu.`, `"${missing}" kisi menu mein nahi mila.`)} ${offerText(found)}`;
    }

    if (isBrowsing(said) && !replace) return [note, showOptions(found)].filter(Boolean).join(" ");

    const adding = /\b(add|also|aur|bhi|plus|extra)\b/.test(text);
    const choice = (adding && choices.find((c) => c.restaurant.id === cart.restaurant?.id)) || choices[0]!;
    if (cart.restaurant && cart.restaurant.id !== choice.restaurant.id && !replace) {
      const old = cart.items.map((item) => item.name).join(", ");
      const price = quantity > 1 ? `${quantity} × ₹${choice.price} = ₹${quantity * choice.price}` : `₹${choice.price}`;
      return t(
        `Your cart has ${old} from ${cart.restaurant.name}, and an order comes from one restaurant. Shall I replace it with **${choice.name}** from ${choice.restaurant.name} (${price})?`,
        `Cart mein ${cart.restaurant.name} se ${old} hai, aur ek order ek hi restaurant se hota hai. Kya main use **${choice.name}** (${choice.restaurant.name}, ${price}) se badal doon?`);
    }
    return yield* add(choice, wanted, note, replace, "genie", otherOptions(choices, choice.dish_id));
  }

  function* add(choice: Offer, wanted: Wish, note: string, replace: boolean, chosenBy: "genie" | "user" = "genie", others: Offer[] = []): Plan {
    const added = yield call("add_to_cart", {
      dish_id: choice.dish_id, quantity: wanted.quantity ?? 1, mode: "set",
      ...(replace ? { replace_cart: true } : {}),
      ...(wanted.avoid.length ? { avoid_allergens: wanted.avoid } : {}),
      ...(wanted.maxPrice ? { max_total: wanted.maxPrice } : {}),
    });
    if (!added.ok) return toYou(added.message);
    return yield* preview([note, chosenBy === "genie" ? pickedText(choice) : t(`**${choice.name}** from ${choice.restaurant.name}, got it.`, `Theek hai, ${choice.restaurant.name} se **${choice.name}**.`)].filter(Boolean).join(" "), others);
  }

  function* setQuantity(item: CartLine, quantity: number, limit?: number): Plan {
    const changed = yield call("add_to_cart", { dish_id: item.dish_id, quantity, mode: "set", ...(limit ? { max_total: limit } : {}) });
    if (changed.error_code === "OVER_MAX_TOTAL") {
      return `${toYou(changed.message)} ${t(`Nothing changed. To go higher, tell me a new limit, such as "make it ${quantity} under ${changed.details.total}".`, `Kuch nahi badla. Naya budget batayein, jaise "make it ${quantity} under ${changed.details.total}".`)}`;
    }
    if (!changed.ok) return toYou(changed.message);
    if (!changed.cart.items.length) return t("Removed. Your cart is empty now.", "Hata diya. Cart ab khaali hai.");
    return yield* preview(quantity ? t(`**${item.name}** is now ${quantity}.`, `**${item.name}** ab ${quantity} hai.`) : t(`Removed ${item.name}.`, `${item.name} hata diya.`));
  }

  /** "swap the paneer for something less spicy", "dosa instead", "another option". */
  function* swap(): Plan {
    const parts = text.match(/\b(?:swap|replace|change|switch)\s+(.*?)\s+(?:for|with|to)\s+(.*)/);
    const source = parts ? understand(parts[1]!, vocabulary).dishWords : [];
    const target = parts ? understand(parts[2]!, vocabulary) : wish;
    const old = cart.items.findLast((item) => hasWords(item.name, source)) ?? line!;
    const others = cart.items.filter((item) => item !== old);
    const quantity = target.quantity ?? old.quantity;
    const limit = target.maxPrice ?? cart.max_total ?? undefined;
    const lessSpicy = /\b(less spicy|milder|kam (spicy|teekha))\b/.test(text);
    const moreSpicy = /\b(more spicy|spicier|zyada (spicy|teekha))\b/.test(text);
    if (lessSpicy && old.spice_level === 0) return t(`${old.name} is not spicy at all.`, `${old.name} bilkul teekha nahi hai.`);

    const left = limit && Math.floor((limit - others.reduce((sum, item) => sum + item.line_total, 0)) / quantity);
    const cheaper = /\b(cheaper|sasta)\b/.test(text) ? old.unit_price - 1 : undefined;
    const prices = [left, cheaper].filter((p): p is number => p !== undefined);
    // "Another option" keeps the wishes of the last search.
    const { query: _, ...earlier } = target.hasClue ? {} as Record<string, unknown> : now.turns.flatMap((turn) => turn.calls).findLast((c) => c.tool === "search_restaurants")?.input ?? {};
    const found = yield call("search_restaurants", {
      ...earlier,
      ...(target.dishWords.length ? { query: target.dishWords.join(" ") } : {}),
      ...(target.cuisine ? { cuisine: target.cuisine } : {}), ...(target.veg ? { veg_only: true } : {}),
      ...(lessSpicy ? { max_spice: old.spice_level - 1 } : target.maxSpice !== undefined ? { max_spice: target.maxSpice } : {}),
      ...(moreSpicy ? { min_spice: Math.min(5, old.spice_level + 1) } : target.minSpice !== undefined ? { min_spice: target.minSpice } : {}),
      ...(prices.length ? { max_price: Math.max(1, Math.min(...prices)) } : {}),
      ...(target.maxEta ? { max_eta_minutes: target.maxEta } : {}),
      exclude_allergens: [...cart.avoid_allergens, ...target.avoid], limit: 20,
    });
    const tried = new Set([old.name, ...now.turns.flatMap((turn) => turn.calls).flatMap((c) => (c.output.cart?.items ?? []) as CartLine[]).map((item) => item.name)].map(baseName));
    const choices = choicesIn(found.restaurants, target).filter((c) => target.dishWords.length || !tried.has(baseName(c.name)));
    const choice = choices.find((c) => c.restaurant.id === cart.restaurant?.id) ?? (others.length ? undefined : choices[0]);
    if (!choice) return t(`I could not find a swap for ${old.name} that fits, so your cart is unchanged.`, `${old.name} ke badle kuch nahi mila. Cart waisa hi hai.`);

    if (others.length) {
      const removed = yield call("add_to_cart", { dish_id: old.dish_id, quantity: 0, mode: "set" });
      if (!removed.ok) return toYou(removed.message);
    }
    const added = yield call("add_to_cart", {
      dish_id: choice.dish_id, quantity, mode: "set", replace_cart: !others.length,
      avoid_allergens: [...cart.avoid_allergens, ...target.avoid], ...(limit ? { max_total: limit } : {}),
    });
    if (!added.ok) return toYou(added.message);
    return yield* preview(t(`Swapped ${old.name} for **${choice.name}** from ${choice.restaurant.name}, spice ${choice.spice_level} of 5.`,
      `${old.name} ki jagah ${choice.restaurant.name} se **${choice.name}** le liya, spice ${choice.spice_level}/5.`));
  }

  function* emptyCart(): Plan {
    for (const item of cart.items) yield call("add_to_cart", { dish_id: item.dish_id, quantity: 0, mode: "set" });
    return ask(t("Your cart is empty now.", "Cart khaali kar diya."));
  }

  // ---- After ordering ----

  function* track(): Plan {
    const found = yield call("track_order");
    return found.ok ? statusText(found) : toYou(found.message);
  }

  function statusText({ order: latest }: ToolOutput): string {
    const status = String(latest.status).toLowerCase().replaceAll("_", " ");
    const arriving = latest.minutes_left > 0 && latest.status !== "CANCELLED";
    return t(`Your order from ${latest.restaurant} is **${status}**${arriving ? `, about ${latest.minutes_left} minutes away` : ""}.`,
      `${latest.restaurant} wala order **${status}** hai${arriving ? `, lagbhag ${latest.minutes_left} minute lagenge` : ""}.`);
  }

  function cancelledText({ order: gone }: ToolOutput): string {
    return t(`Your order from ${gone.restaurant} is cancelled.`, `${gone.restaurant} wala order cancel ho gaya.`);
  }

  function* cancel(): Plan {
    if (line) return t("Nothing is ordered yet. Your cart is still here. What should I change?", "Abhi kuch order nahi hua. Cart waisa hi hai. Kya badalna hai?");
    const { ok, order: latest, message } = yield call("track_order");
    if (!ok) return toYou(message);
    const cancelled = yield call("cancel_order", { order_id: latest.order_id });
    return cancelled.ok ? cancelledText(cancelled) : toYou(cancelled.message);
  }

  function afterPlacing({ ok, order: placed, message, error_code }: ToolOutput): string {
    if (ok) return t(`Order placed with ${placed.restaurant}. It should arrive in about ${placed.minutes_left} minutes.`, `Order ho gaya! ${placed.restaurant} se lagbhag ${placed.minutes_left} minute mein aa jayega.`);
    if (error_code !== "SECOND_CONFIRMATION_REQUIRED") return toYou(message);
    const reason = toYou(message.replace(/^Not ordered\. /, "").replace(/ Ask the user to confirm again.*/, ""));
    return t(`Not ordered yet. ${reason} Do you still want it?`, `Abhi order nahi hua. ${reason} Phir bhi order karoon?`);
  }

  // ---- Saying things ----

  function pickedText(choice: Offer): string {
    return [
      t(`I picked **${choice.name}** from ${choice.restaurant.name}.`, `Maine ${choice.restaurant.name} se **${choice.name}** chuna hai.`),
      choice.ordered_before && t("You have ordered it before.", "Aapne yeh pehle bhi order kiya hai."),
    ].filter(Boolean).join(" ");
  }

  /** What the AI chose in this turn, and how it falls short of the request if it does. */
  function whatWasPicked(): { intro: string; others: Offer[] } {
    const added = calls.filter((c) => c.tool === "add_to_cart" && c.output.ok && c.input.quantity !== 0);
    const offers = searchedOffers(calls);
    const choice = added.length === 1 ? offers.find((o) => o.dish_id === added[0]!.input.dish_id) : undefined;
    if (!choice) return { intro: "", others: [] };
    const asked = understand(said, vocabulary);
    const late = asked.maxEta && choice.eta_minutes > asked.maxEta && t(`It takes longer than the ${asked.maxEta} minutes you wanted.`, `Isme ${asked.maxEta} minute se zyada lagenge.`);
    const mild = asked.minSpice && choice.spice_level < asked.minSpice && t(`It is only spice level ${choice.spice_level} of 5.`, `Iska spice level sirf ${choice.spice_level}/5 hai.`);
    return { intro: [pickedText(choice), late, mild].filter(Boolean).join(" "), others: otherOptions(offers, choice.dish_id) };
  }

  /** "Show me something spicy": three different ideas, and nothing goes into the cart. */
  function showOptions(found: ToolOutput): string {
    const offers = choicesIn(found.restaurants, { ...understand("", { dishes: [], restaurants: [] }) });
    const options = varied(offers, 3);
    for (const offer of offers) if (options.length < 3 && !options.some((o) => baseName(o.name) === baseName(offer.name))) options.push(offer);
    const list = options.map((o, i) => `${i + 1}. **${o.name}** ${t("from", "–")} ${o.restaurant.name}: ₹${o.price}, ${t(`about ${o.eta_minutes} minutes`, `lagbhag ${o.eta_minutes} minute`)}, spice ${o.spice_level}/5`);
    return `${t("Here is what fits:", "Yeh options hain:")}\n${list.join("\n")}\n\n${options.length > 1 ? t("Which one would you like?", "Kaunsa chahiye?") : t("Would you like it?", "Yeh chalega?")}`;
  }

  function* preview(intro: string, others: Offer[] = []): Plan {
    const shown = yield call("preview_order");
    return shown.ok ? [intro, describe(shown, others)].filter(Boolean).join("\n\n") : [intro, toYou(shown.message)].filter(Boolean).join(" ");
  }

  function describe({ cart: view, delivery_address, needs_second_confirmation, reasons }: ToolOutput, others: Offer[] = []): string {
    const items = (view.items as CartLine[]).map((item) => `- ${item.quantity} × ${item.name}: ₹${item.line_total}`).join("\n");
    const twice = needs_second_confirmation ? `\n${toYou((reasons as string[]).join(" "))} ${t("I will ask you twice.", "Isliye main do baar poochunga.")}` : "";
    const names = others.map((o) => `**${o.name}** ${t("from", "–")} ${o.restaurant.name} (₹${o.price})`).join(t(" or ", " ya "));
    const instead = names && `\n\n${t(`Also a good fit: ${names}.`, `Yeh bhi theek rahega: ${names}.`)}`;
    return `${items}\n**${t("Total", "Total")} ₹${view.total}**, ${t(`about ${view.eta_minutes} minutes to`, `lagbhag ${view.eta_minutes} minute,`)} ${delivery_address}.${twice}${instead}\n\n${t("Shall I place this order?", "Kya main yeh order kar doon?")}`;
  }

  function ask(intro: string): string {
    const usual = usuals[0] && t(`, or your usual ${usuals[0].dish}`, `, ya aapka usual ${usuals[0].dish}`);
    return [intro, t(`What would you like: South Indian, North Indian or Chinese${usual ?? ""}?`, `Kya khayenge: South Indian, North Indian ya Chinese${usual ?? ""}?`)].filter(Boolean).join(" ");
  }

  function unavailable(found: ToolOutput, wanted: Wish): string {
    const name = wanted.dishWords.join(" ") || wanted.restaurant || wanted.cuisine;
    const reason = found.hidden_unsafe?.count ? toYou(found.hidden_unsafe.reasons[0])
      : found.closed_matches?.length ? t(`${found.closed_matches.join(", ")} is closed right now.`, `${found.closed_matches.join(", ")} abhi band hai.`)
      : name ? t(`Sorry, ${name} is not available in your area within your limits.`, `Maaf kijiye, ${name} aapke area aur budget mein available nahi hai.`)
      : t("Sorry, nothing safe matches all of that.", "Maaf kijiye, in sab ke saath kuch nahi mila.");
    return `${reason} ${offerText(found)}`.trim();
  }

  function offerText(found: ToolOutput): string {
    const offers = offersIn(found).map((o) => `**${o.name}** ${t("from", "–")} ${o.restaurant.name} (₹${o.price})`);
    if (!offers.length) return "";
    const avoided = [...new Set([...now.allergens, ...wish.avoid])].filter((a) => !unlabelled([a]).length).join(", ").replaceAll("_", " ");
    const safe = avoided && t(`Going by the menu labels, ${offers.length > 1 ? "both are" : "it is"} free of ${avoided}.`, `Menu ke hisaab se in mein ${avoided} nahi hai.`);
    return [t(`Would you like ${offers.join(" or ")}?`, `Kya aap ${offers.join(" ya ")} lenge?`), safe].filter(Boolean).join(" ");
  }

  // ---- Reading results ----

  function choicesIn(restaurants: RestaurantMatch[] = [], wanted: Wish): Offer[] {
    // A dessert is a poor guess for "jain food", so dessert shops come last. Asking for desserts finds only them.
    return restaurants.toSorted((a, b) => Number(a.cuisine === "Desserts") - Number(b.cuisine === "Desserts"))
      .filter((r) => !wanted.restaurant || r.name.toLowerCase() === wanted.restaurant.toLowerCase())
      .flatMap((r) => offersFrom([r]))
      .filter((dish) => !wordsOf(dish.name).some((word) => wanted.without.map(stem).includes(word)));
  }

  /** At most two different dishes, in the order they are shown. */
  function offersIn(output: ToolOutput): Offer[] {
    const all = choicesIn(output.alternatives?.length ? output.alternatives : output.restaurants, { ...understand("", { dishes: [], restaurants: [] }) });
    return all.filter((o, i) => all.findIndex((other) => baseName(other.name) === baseName(o.name)) === i).slice(0, 2);
  }
}
