import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { getMenu } from "@/commerce/catalogue";

export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  route(async () => Response.json(await getMenu(await requireUser(request), (await params).id)));
