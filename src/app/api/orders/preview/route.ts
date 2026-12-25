import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { previewOrder } from "@/commerce/orders";

export const POST = (request: Request) => route(async () => Response.json(await previewOrder(await requireUser(request))));
