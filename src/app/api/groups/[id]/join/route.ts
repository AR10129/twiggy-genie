import { z } from "zod";
import { route } from "@/app/api/http";
import { clientIp, maybeUser, startSession } from "@/app/api/session";
import { profileSchema, signUpGuest, withinRateLimit } from "@/auth/users";
import { joinGroup, viewGroup } from "@/commerce/groups";
import { TwiggyError } from "@/commerce/types";

const newcomer = profileSchema.pick({ diet: true, allergens: true }).extend({ name: z.string().trim().min(1).max(40) });

/** Joins with the account already in this browser, or makes a guest from a name, diet and allergies. */
export const POST = (request: Request, { params }: { params: Promise<{ id: string }> }) =>
  route(async () => {
    const { id } = await params;
    let user = await maybeUser(request);
    if (!user) {
      const profile = newcomer.parse(await request.json());
      if (!(await withinRateLimit(`join:${clientIp(request)}`, 20))) throw new TwiggyError("RATE_LIMITED", "Too many attempts. Try again in a minute.");
      const invite = await viewGroup(null, id); // a wrong or closed link must not leave an account behind
      if (invite.closed) throw new TwiggyError("GROUP_CLOSED", "This group order is closed.");
      user = await signUpGuest({ ...profile, city: (invite as { city: string }).city, address: "Add your address in Profile", budget: null });
      await startSession(user);
    }
    await joinGroup(user, id);
    return Response.json({ group: await viewGroup(user, id) }, { status: 201 });
  });
