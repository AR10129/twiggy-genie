/** Default delivery point for each city we serve. */
export const CITIES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};
const ALIASES: Record<string, string> = { bangalore: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi", madras: "Chennai" };

export function resolveCity(input: string): string | null {
  const key = input.trim().toLowerCase();
  return ALIASES[key] ?? Object.keys(CITIES).find((city) => city.toLowerCase() === key) ?? null;
}

type Point = { lat: number; lng: number };

/** Great-circle distance (haversine). */
export function distanceKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const RIDER_KMPH = 25;
/** Covers a whole city, never the next one. */
export const DELIVERY_RADIUS_KM = 25;

export const travelMinutes = (a: Point, b: Point): number => Math.ceil((distanceKm(a, b) / RIDER_KMPH) * 60);
