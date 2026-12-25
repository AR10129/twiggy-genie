import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { cancelOrder } from "@/commerce/orders";

export const POST = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  route(async () => Response.json({ order: await cancelOrder(await requireUser(request), (await params).id) }));
