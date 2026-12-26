import { z } from "zod";
import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { setGroupDish, viewGroup } from "@/commerce/groups";

const change = z.object({ dish_id: z.string(), quantity: z.number().int().min(0).max(50) });

export const POST = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  route(async () => {
    const user = await requireUser(request);
    const { id } = await params;
    const { dish_id, quantity } = change.parse(await request.json());
    await setGroupDish(user, id, dish_id, quantity);
    return Response.json({ group: await viewGroup(user, id) });
  });
