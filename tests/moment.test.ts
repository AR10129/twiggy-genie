import { afterEach, describe, expect, it, vi } from "vitest";
import { asksWhatSuitsNow, mentionsWeather } from "@/agent/simple";
import { searchCatalogue } from "@/commerce/catalogue";
import { CITIES } from "@/commerce/geo";
import { momentAt, weatherIn } from "@/commerce/moment";
import { DIETS, type Dish, type Restaurant } from "@/commerce/types";
import dishes from "../data/dishes.json";
import restaurants from "../data/restaurants.json";

/** A time in India, whatever the zone of the machine running the test. */
const at = (time: string) => new Date(`2026-12-26T${time}:00+05:30`);
const mild = { celsius: 24, raining: false };
afterEach(() => vi.restoreAllMocks());

describe("what suits now", () => {
  it.each([
    ["08:00", mild, /breakfast/, "Idli Sambar"], ["13:00", mild, /lunch/, "Veg Thali"], ["17:30", mild, /snack/, "Pani Puri"],
    ["20:30", mild, /dinner/, "Kadai Paneer"], ["01:00", mild, /late/, "Millet Khichdi"], ["20:30", null, /^It’s dinner time/, "Kadai Paneer"],
    ["17:30", { celsius: 26, raining: true }, /raining in Mumbai/, "Pav Bhaji"], ["14:00", { celsius: 38.4, raining: false }, /38° in Mumbai/, "Quinoa Salad"],
    ["20:30", { celsius: 9, raining: false }, /warm/, "Dal Makhani"], ["08:00", { celsius: 9, raining: false }, /9° in Mumbai and breakfast/, "Idli Sambar"],
  ] as const)("%s, %o", (time, weather, text, dish) => {
    const moment = momentAt(at(time), "Mumbai", weather);
    expect(moment.english).toMatch(text);
    expect(moment.query).toContain(dish);
    expect(moment.query.length).toBeLessThanOrEqual(120); // the search tool's limit
  });

  it("finds something for every diet in every city, at any hour and in any weather", () => {
    const moments = [...["08:00", "13:00", "17:30", "20:30", "01:00"].map((time) => momentAt(at(time), "", mild)),
      ...[{ celsius: 25, raining: true }, { celsius: 38, raining: false }, { celsius: 8, raining: false }].map((w) => momentAt(at("13:00"), "", w))];
    const missing: string[] = [];
    for (const [city, point] of Object.entries(CITIES)) for (const diet of DIETS) for (const { query } of moments) {
      const local = (restaurants as Restaurant[]).filter((r) => r.city === city);
      const found = searchCatalogue(local, dishes as Dish[], { ...point, diet, allergens: ["peanut"] }, { query, limit: 20 });
      if (!found.restaurants.length) missing.push(`${city} ${diet}: ${query}`);
    }
    expect(missing).toEqual([]);
  });

  it.each(["What should I eat right now?", "what should i eat", "suggest something for this weather", "surprise me", "aaj kya khaun", "mausam ke hisaab se kuch batao"])("code answers %s", (said) => expect(asksWhatSuitsNow(said)).toBe(true));
  it.each(["what should I eat with biryani?", "suggest something spicy", "surprise me with a biryani under 200", "something nice", "what is good"])("the AI answers %s", (said) => expect(asksWhatSuitsNow(said)).toBe(false));
  it("notices the weather in longer messages only", () => {
    expect(mentionsWeather("something sweet for a rainy evening")).toBe(true);
    expect(mentionsWeather("Something spicy under ₹300 in 30 minutes")).toBe(false);
  });
});

describe("the weather service", () => {
  it("sends only the city centre and remembers the answer", async () => {
    const fetched = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ current: { temperature_2m: 30.2, precipitation: 0.4 } }));
    expect(await weatherIn("Pune")).toEqual({ celsius: 30.2, raining: true });
    await weatherIn("Pune");
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(String(fetched.mock.calls[0]![0])).toContain("latitude=18.5204&longitude=73.8567");
  });
  it("is optional", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    expect(await weatherIn("Delhi")).toBeNull();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ error: true }));
    expect(await weatherIn("Chennai")).toBeNull();
  });
});
