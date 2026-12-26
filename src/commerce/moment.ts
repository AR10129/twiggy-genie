import { CITIES } from "./geo";

/**
 * What suits this hour and this weather. Code only picks dish ideas. The usual search then finds them,
 * so diet, allergies, budget and closed restaurants count as they always do.
 */

export interface Weather {
  celsius: number;
  raining: boolean;
}
export interface Moment {
  /** Dish names for the search, joined with "or". */
  query: string;
  english: string;
  hinglish: string;
}

const HOT = 32;
const COLD = 16;

/** Each list has something for every diet in every city, Jain included. A test checks it against the real menus. */
const DISHES = {
  morning: ["Idli Sambar", "Masala Dosa", "Rava Upma", "Aloo Paratha", "Medu Vada", "Millet Khichdi"],
  lunch: ["Veg Thali", "Veg Dum Biryani", "Lemon Rice", "Jeera Rice", "Millet Khichdi", "Butter Chicken"],
  evening: ["Pani Puri", "Vada Pav", "Bhel Puri", "Sprouts Chaat", "Medu Vada", "Chicken Kathi Roll"],
  dinner: ["Paneer Butter Masala", "Veg Dum Biryani", "Kadai Paneer", "Butter Chicken", "Millet Khichdi", "Rasmalai"],
  night: ["Veg Hakka Noodles", "Egg Fried Rice", "Millet Khichdi", "Gulab Jamun", "Rasmalai"],
  rain: ["Pav Bhaji", "Vada Pav", "Medu Vada", "Veg Manchurian", "Millet Khichdi", "Fish Fry"],
  hot: ["Quinoa Salad", "Fruit Custard", "Sprouts Chaat", "Bhel Puri", "Grilled Chicken Bowl"],
  cold: ["Dal Makhani", "Idli Sambar", "Millet Khichdi", "Gulab Jamun", "Kadai Paneer", "Rogan Josh"],
};
const TIMES = {
  morning: ["breakfast time", "nashte ka time hai", "Something fresh off the tawa?", "Kuch garma garam?"],
  lunch: ["lunch time", "lunch ka time hai", "A proper meal?", "Pet bhar khana?"],
  evening: ["snack time", "snacks ka time hai", "Something chatpata?", "Kuch chatpata?"],
  dinner: ["dinner time", "dinner ka time hai", "Something rich tonight?", "Aaj kuch rich?"],
  night: ["late", "raat ho gayi hai", "A midnight bite?", "Kuch halka-phulka?"],
} as const;

function partOfDay(now: Date): keyof typeof TIMES {
  // Every city we serve is on Indian time. The server is not.
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(now));
  return hour < 5 ? "night" : hour < 11 ? "morning" : hour < 16 ? "lunch" : hour < 19 ? "evening" : hour < 23 ? "dinner" : "night";
}

/** Weather decides when it is worth mentioning, except at breakfast: nobody wants biryani at 8 because it is cold. */
export function momentAt(now: Date, city: string, weather: Weather | null): Moment {
  const time = partOfDay(now);
  const [timeEnglish, timeHinglish, askEnglish, askHinglish] = TIMES[time];
  const degrees = weather && `${Math.round(weather.celsius)}°`;
  const make = (dishes: string[], english: string, hinglish: string): Moment => ({ query: dishes.join(" or "), english, hinglish });

  if (weather && time !== "morning") {
    if (weather.raining) return make(DISHES.rain, `It’s raining in ${city}. Something hot and crisp?`, `${city} mein baarish ho rahi hai. Kuch garam aur crispy?`);
    if (weather.celsius >= HOT) return make(DISHES.hot, `It’s ${degrees} in ${city}. Something light and cool?`, `${city} mein ${degrees} hai. Kuch halka aur thanda?`);
    if (weather.celsius <= COLD) return make(DISHES.cold, `It’s ${degrees} in ${city}. Something warm?`, `${city} mein ${degrees} hai, thand hai. Kuch garma garam?`);
  }
  const place = degrees ? [`${degrees} in ${city} and ${timeEnglish}.`, `${city} mein ${degrees}, aur ${timeHinglish}.`] : [`It’s ${timeEnglish}.`, `${timeHinglish[0]!.toUpperCase()}${timeHinglish.slice(1)}.`];
  return make(DISHES[time], `${place[0]} ${askEnglish}`, `${place[1]} ${askHinglish}`);
}

const FRESH_MS = 20 * 60_000;
const RETRY_MS = 60_000;
const TIMEOUT_MS = 1_500;
const cache = new Map<string, { weather: Weather | null; until: number }>();

/** Asks Open-Meteo about the city centre, never a user's address. Null when it does not answer: the time of day is enough. */
export async function weatherIn(city: string): Promise<Weather | null> {
  const known = cache.get(city);
  if (known && known.until > Date.now()) return known.weather;
  let weather: Weather | null = null;
  try {
    const { lat, lng } = CITIES[city]!;
    const response = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,precipitation`, { signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    const { current } = (await response.json()) as { current?: { temperature_2m?: unknown; precipitation?: unknown } };
    if (typeof current?.temperature_2m === "number") weather = { celsius: current.temperature_2m, raining: Number(current.precipitation) > 0 };
  } catch {
    // Offline or slow. Suggestions still work.
  }
  cache.set(city, { weather, until: Date.now() + (weather ? FRESH_MS : RETRY_MS) });
  return weather;
}

export const currentMoment = async (city: string): Promise<Moment> => momentAt(new Date(), city, await weatherIn(city));
