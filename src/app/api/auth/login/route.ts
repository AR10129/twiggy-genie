import { z } from "zod";
import { route } from "@/app/api/http";
import { clientIp, publicUser, startSession } from "@/app/api/session";
import { logIn, withinRateLimit } from "@/auth/users";
import { TwiggyError } from "@/commerce/types";

const loginSchema = z.object({ email: z.string().max(200), password: z.string().max(200) });

export const POST = (request: Request) =>
  route(async () => {
    const { email, password } = loginSchema.parse(await request.json());
    if (!(await withinRateLimit(`login:${clientIp(request)}`, 10))) throw new TwiggyError("RATE_LIMITED", "Too many attempts. Try again in a minute.");
    const user = await logIn(email, password);
    await startSession(user);
    return Response.json({ user: publicUser(user) });
  });
