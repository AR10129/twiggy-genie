import { z } from "zod";
import { route } from "@/app/api/http";
import { publicUser, requireUser } from "@/app/api/session";
import { profileSchema, updateProfile } from "@/auth/users";

const updateSchema = profileSchema.extend({ address: z.string().trim().min(3).max(200) });

export const GET = (request: Request) => route(async () => Response.json({ user: publicUser(await requireUser(request)) }));

export const PUT = (request: Request) =>
  route(async () => {
    const user = await requireUser(request);
    return Response.json({ user: publicUser(await updateProfile(user, updateSchema.parse(await request.json()))) });
  });
