export const DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export interface User {
  id: string;
  email: string;
  name: string;
  kind: "member" | "eval";
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number | null;
}

/** Everything in User, for a query that names the users table `u`. The password hash is left out on purpose. */
export const USER_COLUMNS = "u.id, u.email, u.name, u.kind, u.address, u.city, u.lat, u.lng, u.diet, u.allergens, u.budget";

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

/** A rule the caller broke. The code is for programs, the message is for the user or model. */
export class TwiggyError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
