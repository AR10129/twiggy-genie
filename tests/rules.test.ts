import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { baseName } from "@/agent/options";
import credits from "@/components/photo-credits.json";
import { checkCart } from "@/commerce/cart";
import { parseQuery } from "@/commerce/catalogue";
import { distanceKm, resolveCity, travelMinutes } from "@/commerce/geo";
import { dietAllows, dishAllergens, dishViolations, normaliseAllergens, secondConfirmationReasons } from "@/commerce/guardrails";
import { canCancel, minutesLeft, statusAt } from "@/commerce/lifecycle";
import dishes from "../data/dishes.json";
import type { Dish } from "@/commerce/types";

const dish = (over: Partial<Dish> = {}): Dish => ({
  id: "D1", restaurant_id: "R1", name: "Idli", veg_type: "veg", jain_friendly: true, spice_level: 1,
  allergens: [], price: 100, prep_minutes: 10, rating: 4, ...over,
});

describe("diet", () => {
  it.each([
    ["veg", "veg", false, true], ["veg", "egg", false, false], ["veg", "nonveg", false, false],
    ["jain", "veg", true, true], ["jain", "veg", false, false], ["jain", "egg", true, false],
    ["eggetarian", "egg", false, true], ["eggetarian", "nonveg", false, false],
    ["nonveg", "nonveg", false, true], ["nonveg", "veg", false, true],
  ] as const)("%s user, %s dish (jain friendly: %s) -> %s", (diet, veg_type, jain_friendly, allowed) => {
    expect(dietAllows(diet, { veg_type, jain_friendly })).toBe(allowed);
  });
});

describe("allergens", () => {
  it("maps everyday words to dataset labels", () => {
    expect(normaliseAllergens(["Peanuts", "tree nuts", " MILK ", "none", ""])).toEqual(["dairy", "peanut", "tree_nut"]);
    expect(normaliseAllergens(["nuts"])).toEqual(["peanut", "tree_nut"]);
  });
  it("knows Fish Fry contains fish although the dataset does not say so", () => {
    expect(dishAllergens({ name: "Fish Fry (Large)", allergens: [] })).toContain("fish");
  });
  it("asks twice about an allergen the menus never label, because blocking it would block every dish", () => {
    expect(dishViolations(dish(), "veg", ["mustard"])).toEqual([]);
    expect(secondConfirmationReasons(100, null, ["mustard", "peanut"])).toEqual([expect.stringContaining("do not label mustard,")]);
    expect(secondConfirmationReasons(100, null, ["peanut"])).toEqual([]);
  });
  it("never downgrades a misspelt allergen to a warning", () => {
    expect(normaliseAllergens(["peenut", "Penuts", "diary", "glutten", "cashw"])).toEqual(["dairy", "gluten", "peanut", "tree_nut"]);
    expect(normaliseAllergens(["mustard", "sesame", "kiwi"])).toEqual(["kiwi", "mustard", "sesame"]);
  });
  it("reports every reason", () => {
    const codes = dishViolations(dish({ veg_type: "nonveg", allergens: ["shellfish"] }), "veg", ["shellfish"]).map((v) => v.code);
    expect(codes).toEqual(["DIET_CONFLICT", "ALLERGEN_CONFLICT"]);
  });
});

it("asks twice above ₹2,000 or above budget, not at the limit", () => {
  expect(secondConfirmationReasons(2000, null)).toHaveLength(0);
  expect(secondConfirmationReasons(2001, null)).toHaveLength(1);
  expect(secondConfirmationReasons(500, 500)).toHaveLength(0);
  expect(secondConfirmationReasons(501, 500)).toHaveLength(1);
});

it("splits a query into words and filters", () => {
  expect(parseQuery("something spicy veg biryanis")).toEqual({ named: [["biryani"]], tokens: ["biryani"], veg: true, nonveg: false, jain: false, spicy: true, avoid: [] });
  expect(parseQuery("non-veg biryani")).toMatchObject({ tokens: ["biryani"], veg: false, nonveg: true });
  expect(parseQuery("10 masala dosa and two idlis")).toMatchObject({ named: [["masala", "dosa"], ["idli"]] });
  expect(parseQuery("jain gluten free")).toMatchObject({ tokens: [], jain: true, avoid: ["gluten"] });
  expect(parseQuery("dosa without dairy, no tree nuts")).toMatchObject({ tokens: ["dosa"], avoid: ["dairy", "tree_nut"] });
  expect(parseQuery("sugar free")).toMatchObject({ tokens: ["sugar", "free"], avoid: [] });
});

it("computes distance and travel time", () => {
  const a = { lat: 12.97, lng: 77.59 };
  const b = { lat: 13.06, lng: 77.59 }; // 0.09 degrees of latitude is about 10 km
  expect(distanceKm(a, b)).toBeCloseTo(10, 0);
  expect(travelMinutes(a, b)).toBe(Math.ceil((distanceKm(a, b) / 25) * 60));
  expect(resolveCity("bangalore")).toBe("Bengaluru");
  expect(resolveCity("Atlantis")).toBeNull();
});

describe("order lifecycle", () => {
  const start = new Date("2026-12-26T10:00:00Z");
  const order = { placed_at: start, cancelled_at: null, prep_minutes: 20, travel_minutes: 10 };
  const after = (simulated: number) => new Date(start.getTime() + (simulated * 60_000) / 10);
  it.each([[0, "PLACED"], [1, "ACCEPTED"], [2, "PREPARING"], [19, "PREPARING"], [20, "OUT_FOR_DELIVERY"], [30, "DELIVERED"], [999, "DELIVERED"]])(
    "after %i simulated minutes it is %s", (minutes, status) => expect(statusAt(order, after(minutes))).toBe(status),
  );
  it("counts down and stops at zero", () => {
    expect(minutesLeft(order, after(10))).toBe(20);
    expect(minutesLeft(order, after(500))).toBe(0);
  });
  it("cannot be cancelled once the rider has the food", () => {
    expect(canCancel("PREPARING")).toBe(true);
    expect(canCancel("OUT_FOR_DELIVERY")).toBe(false);
  });
});

it("has a photo and a credit for every dish in the dataset", () => {
  const slugs = [...new Set(dishes.map((d) => baseName(d.name).toLowerCase().replaceAll(" ", "-")))];
  expect(slugs.filter((slug) => !existsSync(`public/dishes/${slug}.webp`) || !(slug in credits))).toEqual([]);
});

describe("order slip checks", () => {
  const cart = (dishes: Dish[], max_total: number | null = null) =>
    ({ dishes: dishes.map((d) => ({ ...d, quantity: 1 })), view: { total: dishes.reduce((sum, d) => sum + d.price, 0), max_total, avoid_allergens: ["dairy"] } }) as unknown as Parameters<typeof checkCart>[1];
  const user = { diet: "veg", allergens: ["peanut", "mustard"], budget: 150 } as const;

  it("shows one line per rule, and never clears an allergen menus do not label", () => {
    expect(checkCart({ ...user, allergens: [...user.allergens] }, cart([dish()]))).toEqual([
      { label: "Vegetarian", status: "ok" }, { label: "No peanut", status: "ok" }, { label: "No mustard", status: "ask" },
      { label: "No dairy", status: "ok" }, { label: "Budget ₹150", status: "ok" },
    ]);
  });
  it("shows the limit stated for this order in place of the profile budget", () => {
    expect(checkCart({ ...user, allergens: [] }, cart([dish(), dish()], 300)).at(-1)).toEqual({ label: "Under ₹300", status: expect.any(String) });
  });
  it("turns a line to no when the cart stops fitting, for example after a profile change", () => {
    const checks = checkCart({ ...user, allergens: ["peanut"] }, cart([dish({ allergens: ["peanut", "dairy"] }), dish({ veg_type: "egg" })], 120));
    expect(checks.map((c) => c.status)).toEqual(["no", "no", "no", "no"]);
  });
  it("is empty for an empty cart", () => {
    expect(checkCart({ ...user, allergens: [] }, cart([]))).toEqual([]);
  });
});
