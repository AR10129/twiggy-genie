import { z } from "zod";
import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { searchRestaurants } from "@/commerce/catalogue";

const number = z.coerce.number().min(0).optional();
const filters = z.object({
  query: z.string().max(120).optional(), cuisine: z.string().max(40).optional(),
  veg_only: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
  max_price: number, min_rating: number, max_eta_minutes: number, min_spice: number, max_spice: number,
  sort: z.enum(["rating", "price", "eta"]).optional(), limit: z.coerce.number().int().min(1).max(20).optional(),
});

export const GET = (request: Request) =>
  route(async () => {
    const user = await requireUser(request);
    return Response.json(await searchRestaurants(user, filters.parse(Object.fromEntries(new URL(request.url).searchParams))));
  });
