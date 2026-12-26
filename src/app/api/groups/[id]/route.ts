import { route } from "@/app/api/http";
import { maybeUser } from "@/app/api/session";
import { viewGroup } from "@/commerce/groups";
import { groupOrder } from "@/commerce/orders";

export const GET = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  route(async () => {
    const { id } = await params;
    const user = await maybeUser(request);
    const group = await viewGroup(user, id);
    return Response.json({ group, order: group.joined && group.closed ? await groupOrder(id) : null, name: user?.name ?? null });
  });
