import { randomBytes } from "node:crypto";
import { route } from "@/app/api/http";
import { clientIp, publicUser, startSession } from "@/app/api/session";
import { signUp, signupSchema, withinRateLimit } from "@/auth/users";
import { TwiggyError } from "@/commerce/types";

/** One-click guest account. Each visitor gets their own, so reviewers never share a cart or chat. */
export const POST = (request: Request) =>
  route(async () => {
    if (!(await withinRateLimit(`demo:${clientIp(request)}`, 10))) throw new TwiggyError("RATE_LIMITED", "Too many attempts. Try again in a minute.");
    const user = await signUp(signupSchema.parse({
      email: `guest-${randomBytes(8).toString("hex")}@guest.example`, password: randomBytes(24).toString("hex"),
      name: "Guest", address: "12, 4th Block, Koramangala", city: "Bengaluru", diet: "veg", allergens: ["peanut"], budget: 600,
    }));
    await startSession(user);
    return Response.json({ user: publicUser(user) }, { status: 201 });
  });
