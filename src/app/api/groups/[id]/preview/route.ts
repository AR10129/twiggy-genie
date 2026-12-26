import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { previewOrder } from "@/commerce/orders";

/** The host orders with the returned id through POST /api/orders, like any other order. */
export const POST = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  route(async () => Response.json(await previewOrder(await requireUser(request), (await params).id)));
