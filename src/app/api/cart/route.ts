import { z } from "zod";
import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { changeCart, viewCartWithChecks } from "@/commerce/cart";

const change = z.object({
  dish_id: z.string(), quantity: z.number().int().min(0).max(50).default(1), mode: z.enum(["add", "set"]).default("add"),
  replace_cart: z.boolean().default(false),
});

export const GET = (request: Request) => route(async () => Response.json(await viewCartWithChecks(await requireUser(request))));

export const POST = (request: Request) =>
  route(async () => {
    const user = await requireUser(request);
    await changeCart(user, change.parse(await request.json()));
    return Response.json(await viewCartWithChecks(user));
  });
