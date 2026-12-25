import { route } from "@/app/api/http";
import { createEvalUser, issueToken, profileSchema, withinRateLimit } from "@/auth/users";
import { TwiggyError } from "@/commerce/types";

/** Contract endpoint for the organisers' tests: a profile in, a fresh user's MCP token out. */
export const POST = (request: Request) =>
  route(async () => {
    const profile = profileSchema.parse(await request.json());
    // Public by design, so it is rate limited and its users hold nothing but test data.
    if (!(await withinRateLimit("eval-token", 120))) throw new TwiggyError("RATE_LIMITED", "Too many test tokens. Try again in a minute.");
    const user = await createEvalUser(profile);
    return Response.json({ token: await issueToken(user.id, "mcp", 7) });
  });
