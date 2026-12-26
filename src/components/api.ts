import type { CartCheck, CartView } from "@/commerce/cart";
import type { OrderView } from "@/commerce/orders";
import type { Diet } from "@/commerce/types";

export type { CartView, OrderView };
export interface CartState {
  cart: CartView;
  checks: CartCheck[];
}
export interface Profile {
  name: string;
  email: string;
  address: string;
  city: string;
  diet: Diet;
  allergens: string[];
  budget: number | null;
}

/** The server's own message, and its code for the few errors a page can solve by itself. */
export class ApiError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

/** JSON fetch that throws an ApiError. */
export async function api<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(data.message ?? "Something went wrong. Please try again.", data.error);
  return data as T;
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");
