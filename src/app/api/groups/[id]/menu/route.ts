import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { groupMenu } from "@/commerce/groups";

export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  route(async () => Response.json(await groupMenu(await requireUser(request), (await params).id)));
