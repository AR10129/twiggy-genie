import { api, ApiError, type CartState } from "./api";

/** Adds a dish. One order comes from one restaurant, so another restaurant's dish asks before clearing the cart. Null means the user kept the old cart. */
export async function addToCart(dish_id: string): Promise<CartState | null> {
  try {
    return await api<CartState>("/api/cart", "POST", { dish_id });
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "DIFFERENT_RESTAURANT") throw error;
    if (!window.confirm("Your cart has dishes from another restaurant. Clear it and start a new one?")) return null;
    return api<CartState>("/api/cart", "POST", { dish_id, replace_cart: true });
  }
}
