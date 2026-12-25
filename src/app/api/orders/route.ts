import { z } from "zod";
import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { placeOrder, trackOrder } from "@/commerce/orders";
import { TwiggyError } from "@/commerce/types";

/** The most recent order, or null. */
export const GET = (request: Request) =>
  route(async () => {
    const user = await requireUser(request);
    const order = await trackOrder(user).catch((error) => {
      if (error instanceof TwiggyError && error.code === "NO_ORDERS") return null;
      throw error;
    });
    return Response.json({ order });
  });

export const POST = (request: Request) =>
  route(async () => {
    const user = await requireUser(request);
    const { confirmation_id } = z.object({ confirmation_id: z.string() }).parse(await request.json());
    const result = await placeOrder(user, confirmation_id);
    return Response.json(result, { status: result.placed ? 201 : 409 });
  });
