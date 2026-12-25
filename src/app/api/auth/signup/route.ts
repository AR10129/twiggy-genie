import { route } from "@/app/api/http";
import { clientIp, publicUser, startSession } from "@/app/api/session";
import { signUp, signupSchema, withinRateLimit } from "@/auth/users";
import { TwiggyError } from "@/commerce/types";

export const POST = (request: Request) =>
  route(async () => {
    const input = signupSchema.parse(await request.json());
    if (!(await withinRateLimit(`signup:${clientIp(request)}`, 10))) throw new TwiggyError("RATE_LIMITED", "Too many attempts. Try again in a minute.");
    const user = await signUp(input);
    await startSession(user);
    return Response.json({ user: publicUser(user) }, { status: 201 });
  });
