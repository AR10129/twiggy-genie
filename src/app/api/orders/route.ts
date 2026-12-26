import { z } from "zod";
import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { listOrders, placeOrder } from "@/commerce/orders";

/** The latest orders, newest first. */
export const GET = (request: Request) =>
  route(async () => Response.json({ orders: await listOrders(await requireUser(request)) }));

export const POST = (request: Request) =>
  route(async () => {
    const user = await requireUser(request);
    const { confirmation_id } = z.object({ confirmation_id: z.string() }).parse(await request.json());
    const result = await placeOrder(user, confirmation_id);
    return Response.json(result, { status: result.placed ? 201 : 409 });
  });
