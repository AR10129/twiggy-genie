import type { CartView } from "@/commerce/cart";
import type { OrderView } from "@/commerce/orders";
import type { Diet } from "@/commerce/types";

export type { CartView, OrderView };
export interface Profile {
  name: string;
  email: string;
  address: string;
  city: string;
  diet: Diet;
  allergens: string[];
  budget: number | null;
}

/** JSON fetch that throws the server's own message. */
export async function api<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.message ?? "Something went wrong. Please try again.");
  return data as T;
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");
