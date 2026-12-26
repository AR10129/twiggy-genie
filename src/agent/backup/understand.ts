import { KNOWN_ALLERGENS, normaliseAllergens } from "@/commerce/guardrails";

/** Names on the menus. Without an AI model, a word only means a dish if some menu uses it. */
export interface Vocabulary {
  dishes: string[];
  restaurants: string[];
}

/** What one message asks for, read with plain rules. */
export interface Wish {
  dishWords: string[];
  cuisine?: string;
  restaurant?: string;
  jain?: boolean;
  veg?: boolean;
  maxPrice?: number;
  maxEta?: number;
  minSpice?: number;
  maxSpice?: number;
  avoid: string[];
  /** Menu words the user does not want, as in "no paneer". */
  without: string[];
  /** Things menus do not label, as in "no onion". Genie must say it cannot promise them. */
  uncheckable: string[];
  quantity?: number;
  sort?: "price" | "eta";
  /** Words that mean nothing on any menu, such as "pizza". */
  unknown: string[];
  /** False for "something nice": nothing to act on, so Genie should ask. */
  hasClue: boolean;
}

export const stem = (word: string) => (word.length > 3 ? word.replace(/s$/, "") : word);
export const wordsOf = (text: string) => text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem);

const CUISINES: [RegExp, string][] = [
  [/\bsouth[\s-]indian\b/, "South Indian"], [/\bnorth[\s-]indian\b/, "North Indian"], [/\b(chinese|indo[\s-]?chinese)\b/, "Chinese"],
  [/\b(street food|chaat|chat items?|snacks?)\b/, "Street Food"], [/\b(healthy|diet food|protein)\b/, "Healthy"], [/\bsea[\s-]?food\b/, "Seafood"],
  [/\b(desserts?|sweets?|sweet dish|meetha|mithai)\b/, "Desserts"],
];
const NUMBERS: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ek: 1, do: 2, teen: 3, char: 4, paanch: 5 };
const MEAL = /\b(breakfast|lunch|dinner|brunch|nashta|khana|khaana)\b/;
const FILLER = new Set((
  "a an the i me my we us you your it its that this they them one some something anything whatever any and or with of for from to in on at by is am are be was " +
  "want need get give order find show suggest recommend recommended recommendation have has had like would could can will please pls plz now today tonight tomorrow just very really " +
  "nice good great tasty yummy delicious best top rated food dish dishe meal item eat eating hungry craving mood feel feeling so too much more less but only also add put make change set " +
  "hi hey hello genie twiggy bhai yaar kuch kuchh ka ke ki ko se mein main hai hain ho hu hoon mujhe mera humein chahiye khana khaana khane khilao lao mangwao mangwa mangao dikhao batao do dena de karo kar aur bhi wala wali acha accha " +
  "breakfast lunch dinner brunch nashta office home family friend friends people person log logon party team plate serving portion quick quickly fast jaldi soon asap cheap sasta budget option options choice " +
  "minute minutes min mins hour rupee rupees rs inr total max maximum under below within less than andar tak arrive arrives deliver delivered delivery time no not without ask asking problem idea thing things kind type special " +
  "veg vegetarian vegan jain diet allergic allergy spice spicy little bit instead else other another different yes ok okay sure swap replace switch cart what how about let lets s m ve d t re ll"
).split(" ").map(stem));

const isKnownAllergen = (word: string) => normaliseAllergens([word]).every((label) => (KNOWN_ALLERGENS as readonly string[]).includes(label));

/** True when the words differ by one typed letter: "panner" and "paneer". */
function isTypo(a: string, b: string): boolean {
  if (a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end += 1;
  return Math.max(a.length, b.length) - start - end <= 1;
}

export function understand(message: string, vocabulary: Vocabulary): Wish {
  const wish: Wish = { dishWords: [], avoid: [], without: [], uncheckable: [], unknown: [], hasClue: false };
  const menuWords = new Set(vocabulary.dishes.flatMap(wordsOf));
  let rest = ` ${message.toLowerCase().replace(/[’`]/g, "'")} `;

  /** Finds a pattern and removes it, so "30 minutes" is not later read as a price or quantity. */
  function take(pattern: RegExp): RegExpMatchArray | null {
    const match = rest.match(pattern);
    if (match) rest = rest.replace(match[0], " , ");
    return match;
  }

  // Restaurant names end in a number ("Dosa Junction 7"), so read them before any other number.
  const named = vocabulary.restaurants.filter((name) => new RegExp(`\\b${name.toLowerCase()}\\b`).test(rest)).sort((a, b) => b.length - a.length)[0];
  if (named) {
    wish.restaurant = named;
    rest = rest.replace(named.toLowerCase(), " , ");
  } else {
    wish.restaurant = take(/\bfrom\s+([a-z][a-z' ]*\s\d+)\b/)?.[1];
  }

  const time = take(/\b(?:(?:in|within|under|max)\s+)?(\d{1,3})\s*-?\s*min(?:ute)?s?(?:\s+(?:ke andar|mein|me))?\b/);
  if (time) wish.maxEta = Number(time[1]);
  else if (/\b(quick(ly)?|fast(est)?|jaldi|asap|urgent)\b/.test(rest)) wish.sort = "eta";

  if (take(/\b(?:not (?:too |very |so |that )?spicy|no spice|non[\s-]spicy|less spicy|mild(?:er)?|light(?:er)?|halka|kam (?:teekha|tikha|mirchi?|spicy)|(?:teekha|tikha|spicy) nahi|bina mirchi?)\b/)) wish.maxSpice = 1;
  else if (take(/\b(?:spicy|spicier|teekha|tikha|teekhi|chatpata|mirchi)\b/)) wish.minSpice = 3;

  readExclusions();

  const price = take(/(?:\b(?:under|below|within|less than|up ?to|max(?:imum)?|budget(?: of| is)?)\s*|(?=₹|\brs\b))(?:₹|rs\.?|inr)?\s*(\d{2,5})\b(?:\s*(?:rs|rupees?|₹))?/)
    ?? take(/\b(\d{2,5})\s*(?:rs\.?|rupees?|₹|bucks)?\s*(?:ke andar|se kam|tak|ke under|mein|me|budget)\b/) ?? take(/\b(\d{2,5})\s*(?:rs|rupees?|bucks)\b/);
  if (price) wish.maxPrice = Number(price[1]);
  else if (/\b(cheap(est)?|cheaper|sasta|saste)\b/.test(rest)) wish.sort = "price";

  if (/\bnon[\s-]?veg/.test(rest)) rest = rest.replace(/\bnon[\s-]?veg(etarian)?\b/, " ");
  else if (/\b(veg|vegetarian|shakahari)\b/.test(rest)) wish.veg = true;
  if (/\bjain\b/.test(rest)) wish.jain = true;

  for (const [pattern, cuisine] of CUISINES) {
    if (!wish.cuisine && take(pattern)) wish.cuisine = cuisine;
  }

  const amount = rest.match(/\b(\d{1,2})\b/)?.[1]
    ?? rest.match(/\b(?:ek|do|teen|char|paanch)(?=\s+(?:plates?|log|logon|people)\b)/)?.[0]
    ?? rest.match(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b/)?.[0];
  if (amount) wish.quantity = NUMBERS[amount] ?? Number(amount);

  for (const word of wordsOf(rest)) {
    if (/^\d+$/.test(word) || word in NUMBERS || FILLER.has(word)) continue;
    const match = menuWords.has(word) ? word : [...menuWords].find((known) => isTypo(word, known));
    if (match) wish.dishWords.push(match);
    else wish.unknown.push(word);
  }

  wish.hasClue = MEAL.test(message.toLowerCase()) || Boolean(
    wish.dishWords.length || wish.cuisine || wish.restaurant || wish.jain || wish.veg || wish.maxPrice || wish.maxEta ||
    wish.minSpice !== undefined || wish.maxSpice !== undefined || wish.avoid.length || wish.without.length || wish.sort);
  return wish;

  /** "allergic to soy and nuts", "no peanuts", "gluten free", "without dairy", "no paneer". */
  function readExclusions() {
    for (let m = take(/\b((?:tree[\s-])?[a-z]+)(?:[\s-]free|\s(?:se )?allergy)\b/); m; m = take(/\b((?:tree[\s-])?[a-z]+)(?:[\s-]free|\s(?:se )?allergy)\b/)) {
      if (!["an", "my", "any", "no", "have", "the"].includes(m[1]!)) wish.avoid.push(...normaliseAllergens([m[1]!]));
    }
    if (/\beggless\b/.test(rest)) wish.avoid.push("egg");
    const exclusion = /\b(allergic to|allergy to|allergy hai|no|without|avoid|bina)\s+([a-z, &]+)/;
    for (let m = rest.match(exclusion); m; m = rest.match(exclusion)) {
      const isAllergy = m[1]!.startsWith("allerg");
      const items = m[2]!.split(/(\s*(?:,|&|\band\b|\bor\b)\s*)/);
      let used = 0;
      for (let i = 0; i < items.length; i += 2) {
        const [first = "", second = ""] = items[i]!.trim().split(" ");
        const pair = `${first} ${second}`;
        const word = first === "tree" ? pair : first;
        if (word && isKnownAllergen(word)) wish.avoid.push(...normaliseAllergens([word]));
        else if (word && !isAllergy && menuWords.has(stem(word))) wish.without.push(stem(word));
        // An allergy we cannot look up must still block the order, so it is passed on and the tools refuse.
        else if (word && isAllergy && i === 0) wish.avoid.push(word);
        else if (word && !isAllergy && i === 0 && !FILLER.has(stem(word))) wish.uncheckable.push(word);
        else break;
        items[i] = items[i]!.trim().slice(word.length);
        used = i + 1;
      }
      // Leave the rest where it was: in "without dairy under 350", "under" must stay next to "350".
      const others = `${items.slice(0, used).filter((_, i) => i % 2 === 0).join(" ")} ${items.slice(used).join(" ")}`;
      rest = rest.replace(m[0], () => ` , ${others} `);
    }
  }
}
