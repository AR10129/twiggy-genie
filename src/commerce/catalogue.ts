import { getDb, type Queryable } from "@/db";
import { DELIVERY_RADIUS_KM, distanceKm, travelMinutes } from "./geo";
import { dishViolations, normaliseAllergens, unlabelled, type Violation } from "./guardrails";
import { TwiggyError, type Diet, type Dish, type Restaurant, type User } from "./types";
import { isTypo, wordsOf as words } from "./words";

// `description` is deliberately not selected. It is free text written by restaurants and some
// rows contain prompt injections, so it never reaches a model. Everything useful is structured.
const RESTAURANT_COLUMNS = "id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band";

/** Inside a transaction, pass its connection: a second one could wait for the first forever. */
export async function findRestaurant(id: string, q?: Queryable): Promise<Restaurant> {
  const [row] = await (q ?? await getDb()).query<Restaurant>(`SELECT ${RESTAURANT_COLUMNS} FROM restaurants WHERE id = $1`, [id]);
  if (!row) throw new TwiggyError("RESTAURANT_NOT_FOUND", `No restaurant with id ${id}.`);
  return row;
}

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  exclude_allergens?: string[];
  sort?: "rating" | "price" | "eta";
  limit?: number;
}

export interface DishMatch {
  dish_id: string;
  name: string;
  price: number;
  veg_type: string;
  spice_level: number;
  allergens: string[];
  rating: number;
  eta_minutes: number;
  /** True when this user has ordered the dish before. */
  ordered_before?: boolean;
}
export interface RestaurantMatch {
  restaurant_id: string;
  name: string;
  cuisine: string;
  rating: number;
  distance_km: number;
  open_hours: string;
  matching_dishes: DishMatch[];
}
export interface SearchResult {
  restaurants: RestaurantMatch[];
  /** Dishes that matched the words but were withheld as unsafe, so the agent can explain why. */
  hidden_unsafe: { count: number; reasons: string[] };
  closed_matches: string[];
  /** Real, safe dishes to offer instead. Only filled when nothing matched. */
  alternatives: RestaurantMatch[];
}

interface ParsedQuery {
  /** One list of words per dish named: "dosa and idli" -> [["dosa"], ["idli"]]. */
  named: string[][];
  /** Every word that is not a filter, with numbers, to recognise "Spice House 7". */
  tokens: string[];
  veg: boolean;
  nonveg: boolean;
  jain: boolean;
  spicy: boolean;
  avoid: string[];
}

const FILLER = new Set(
  "a an the some something food dish dishe meal please and aur or with from for me i want one two three four five six seven eight nine ten plate people".split(" "));
/** Everyday words for a cuisine, used only when no menu has the word itself. */
const CUISINE_WORDS: Record<string, string> = { sweet: "dessert", mithai: "dessert", meetha: "dessert", snack: "street", chaat: "street" };

/** Splits "spicy veg biryani, gluten free" into filters (spicy, veg, avoid gluten) and words to match (biryani). */
export function parseQuery(query = ""): ParsedQuery {
  const avoid: string[] = [];
  let nonveg = false;
  const text = query.toLowerCase()
    .replace(/\bnon[\s-]?veg(etarian)?\b/g, () => ((nonveg = true), " "))
    .replace(/\b(?:no|without)\s+((?:tree\s)?\w+)|\b((?:tree[\s-])?\w+)[\s-]free\b/g, (phrase, after, before) => {
      const labels = normaliseAllergens([after ?? before]);
      if (unlabelled(labels).length) return phrase;
      avoid.push(...labels);
      return " ";
    });
  const flags = { veg: ["veg", "vegetarian"], jain: ["jain"], spicy: ["spicy"] };
  const isFilter = (word: string) => Object.values(flags).flat().includes(word);
  const all = words(text).filter((word) => !FILLER.has(word));
  return {
    named: text.split(/,|&|\b(?:and|aur|or|plus)\b/)
      .map((part) => words(part).filter((word) => !FILLER.has(word) && !isFilter(word) && !/^\d+$/.test(word)))
      .filter((part) => part.length > 0),
    tokens: all.filter((word) => !isFilter(word)),
    veg: all.some((word) => flags.veg.includes(word)),
    nonveg,
    jain: all.includes("jain"),
    spicy: all.includes("spicy"),
    avoid,
  };
}

/** Pure search over a city's catalogue, so filters and ETA can be unit tested without a database. */
export function searchCatalogue(
  restaurants: readonly Restaurant[],
  dishes: readonly Dish[],
  user: Pick<User, "lat" | "lng" | "diet" | "allergens">,
  filters: SearchFilters,
  orderedBefore: ReadonlySet<string> = new Set(),
): SearchResult {
  const parsed = parseQuery(filters.query);
  const allergens = normaliseAllergens([...user.allergens, ...(filters.exclude_allergens ?? []), ...parsed.avoid]);
  const cuisine = filters.cuisine ? words(filters.cuisine).join(" ") : null;
  const minSpice = filters.min_spice ?? (parsed.spicy ? 3 : 0);
  const menuWords = new Set([...restaurants.flatMap((r) => [...words(r.name), ...words(r.cuisine)]), ...dishes.flatMap((d) => words(d.name))]);
  const dishWordsOnMenus = new Set([...restaurants.flatMap((r) => words(r.cuisine)), ...dishes.flatMap((d) => words(d.name))]);
  /** "briyani" -> "biryani", "sweet" -> "dessert". Words on a menu stay as they are. */
  const onMenu = (word: string) => dishWordsOnMenus.has(word) ? word
    : CUISINE_WORDS[word] ?? (menuWords.has(word) ? word : [...dishWordsOnMenus].find((known) => isTypo(word, known)) ?? word);
  const named = parsed.named.map((part) => part.map(onMenu));
  const byRestaurant = Map.groupBy(dishes, (dish) => dish.restaurant_id);

  const hidden = new Map<string, { allergy: boolean; count: number }>();
  let hiddenCount = 0;
  const closed: string[] = [];
  const results: RestaurantMatch[] = [];
  const coverage = new Map<string, number>();

  for (const restaurant of restaurants) {
    const distance = distanceKm(user, restaurant);
    if (distance > DELIVERY_RADIUS_KM) continue;
    if (cuisine && !words(restaurant.cuisine).join(" ").includes(cuisine)) continue;
    if (filters.min_rating !== undefined && restaurant.rating < filters.min_rating) continue;

    const nameWords = words(restaurant.name);
    // One shared word ("biryani") is not a request for the restaurant called "Biryani Hub".
    const nameMatch = parsed.tokens.length >= 2 && parsed.tokens.every((token) => nameWords.includes(token));
    const travel = travelMinutes(user, restaurant);
    const matches: DishMatch[] = [];
    const covered = named.map(() => [] as DishMatch[]);

    for (const dish of byRestaurant.get(restaurant.id) ?? []) {
      const dishWords = [...words(dish.name), ...words(restaurant.cuisine)];
      const fits = named.map((part) => part.every((word) => dishWords.includes(word)));
      if (!nameMatch && named.length && !fits.includes(true)) continue;
      const eta = dish.prep_minutes + travel;
      if ((filters.veg_only || parsed.veg) && dish.veg_type !== "veg") continue;
      if (parsed.nonveg && dish.veg_type !== "nonveg") continue;
      if (parsed.jain && !dish.jain_friendly) continue;
      if (filters.max_price !== undefined && dish.price > filters.max_price) continue;
      if (filters.max_eta_minutes !== undefined && eta > filters.max_eta_minutes) continue;
      if (dish.spice_level < minSpice) continue;
      if (filters.max_spice !== undefined && dish.spice_level > filters.max_spice) continue;

      const violations = dishViolations(dish, user.diet, allergens);
      if (violations.length > 0) {
        hiddenCount += 1;
        for (const v of violations) hidden.set(v.message, { allergy: v.code !== "DIET_CONFLICT", count: (hidden.get(v.message)?.count ?? 0) + 1 });
        continue;
      }
      const match: DishMatch = {
        dish_id: dish.id, name: dish.name, price: dish.price, veg_type: dish.veg_type,
        spice_level: dish.spice_level, allergens: dish.allergens, rating: dish.rating, eta_minutes: eta,
        ...(orderedBefore.has(dish.id) ? { ordered_before: true } : {}),
      };
      matches.push(match);
      fits.forEach((fit, i) => fit && covered[i]!.push(match));
    }
    if (matches.length === 0) continue;
    if (!restaurant.is_open) {
      closed.push(restaurant.name);
      continue;
    }
    matches.sort(compareDishes(filters.sort));
    // When several dishes were named, show the best of each before a second one of any.
    const best = [...new Set(covered.flatMap((list) => list.toSorted(compareDishes(filters.sort)).slice(0, 1)))];
    const shown = [...best, ...matches.filter((match) => !best.includes(match))];
    coverage.set(restaurant.id, covered.filter((list) => list.length).length);
    results.push({
      restaurant_id: restaurant.id, name: restaurant.name, cuisine: restaurant.cuisine, rating: restaurant.rating,
      distance_km: Math.round(distance * 10) / 10, open_hours: restaurant.open_hours,
      matching_dishes: shown.slice(0, 4),
    });
  }

  const compare = compareDishes(filters.sort);
  // One order comes from one restaurant, so a place with both the dosa and the idli goes first.
  results.sort((a, b) => coverage.get(b.restaurant_id)! - coverage.get(a.restaurant_id)! || compare(a.matching_dishes[0]!, b.matching_dishes[0]!) || b.rating - a.rating);
  // "Something spicy" fits many kinds of food, so show the best of each cuisine before a second one of any.
  const isOpenEnded = !named.length && !cuisine && !filters.sort;
  const ranked = isOpenEnded ? bestOfEachCuisineFirst(results) : results;
  // Allergies first: they matter more than diet when explaining a refusal.
  const reasons = [...hidden].sort(([, a], [, b]) => Number(b.allergy) - Number(a.allergy) || b.count - a.count).slice(0, 3).map(([message]) => message);
  return {
    restaurants: ranked.slice(0, filters.limit ?? 5),
    hidden_unsafe: { count: hiddenCount, reasons },
    closed_matches: closed,
    alternatives: results.length ? [] : findAlternatives(restaurants, dishes, user, filters),
  };
}

function bestOfEachCuisineFirst(results: RestaurantMatch[]): RestaurantMatch[] {
  const isBest = (match: RestaurantMatch) => match.cuisine !== "Desserts" && results.find((r) => r.cuisine === match.cuisine) === match;
  return [...results.filter(isBest), ...results.filter((match) => !isBest(match))];
}

/** Drops the dish words, then the cuisine. Price, time, rating, diet and allergy limits always stay. */
function findAlternatives(...[restaurants, dishes, user, filters]: Parameters<typeof searchCatalogue>): RestaurantMatch[] {
  if (!filters.query && !filters.cuisine) return [];
  const relaxed = { ...filters, query: undefined, cuisine: filters.query ? filters.cuisine : undefined, limit: 3 };
  const found = searchCatalogue(restaurants, dishes, user, relaxed);
  const matches = found.restaurants.length ? found.restaurants : found.alternatives;
  return matches.map((match) => ({ ...match, matching_dishes: match.matching_dishes.slice(0, 2) }));
}

/** By default: dishes the user has ordered before, then rating, speed and price. The id settles exact ties, so the order never varies. */
function compareDishes(sort?: SearchFilters["sort"]) {
  return (a: DishMatch, b: DishMatch) => {
    const wanted = sort === "price" ? a.price - b.price
      : sort === "eta" ? a.eta_minutes - b.eta_minutes
      : sort ? 0 : Number(b.ordered_before ?? false) - Number(a.ordered_before ?? false);
    return wanted || b.rating - a.rating || a.eta_minutes - b.eta_minutes || a.price - b.price || a.dish_id.localeCompare(b.dish_id);
  };
}

export async function searchRestaurants(user: User, filters: SearchFilters): Promise<SearchResult> {
  const db = await getDb();
  const [restaurants, dishes, past] = await Promise.all([
    db.query<Restaurant>(`SELECT ${RESTAURANT_COLUMNS} FROM restaurants WHERE city = $1`, [user.city]),
    db.query<Dish>("SELECT d.* FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id WHERE r.city = $1", [user.city]),
    db.query<{ dish_id: string }>(
      "SELECT DISTINCT i.dish_id FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.user_id = $1 AND o.cancelled_at IS NULL AND o.group_id IS NULL", [user.id]),
  ]);
  return searchCatalogue(restaurants, dishes, user, filters, new Set(past.map((row) => row.dish_id)));
}

export interface MenuDish extends Dish {
  allowed: boolean;
  blocked_because: string[];
}

export async function getMenu(user: User, restaurantId: string) {
  const restaurant = await findRestaurant(restaurantId);
  const db = await getDb();
  const rows = await db.query<Dish>("SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id", [restaurantId]);
  const dishes: MenuDish[] = rows.map((dish) => {
    const violations: Violation[] = dishViolations(dish, user.diet as Diet, user.allergens);
    return { ...dish, allowed: violations.length === 0, blocked_because: violations.map((v) => v.message) };
  });
  return { restaurant, delivers_to_user: distanceKm(user, restaurant) <= DELIVERY_RADIUS_KM, dishes };
}
