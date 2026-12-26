import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { removeMember, viewGroup } from "@/commerce/groups";

export const DELETE = (request: Request, { params }: { params: Promise<{ id: string; member: string }> }) =>
  route(async () => {
    const user = await requireUser(request);
    const { id, member } = await params;
    await removeMember(user, id, member);
    return Response.json({ group: await viewGroup(user, id) });
  });
