import { cookies } from "next/headers";
import { issueToken, userForToken } from "@/auth/users";
import { TwiggyError, type User } from "@/commerce/types";

export const SESSION_COOKIE = "twiggy_session";
const SESSION_DAYS = 14;

export async function startSession(user: User): Promise<void> {
  const token = await issueToken(user.id, "session", SESSION_DAYS);
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: SESSION_DAYS * 86_400,
  });
}

/** For pages that also work before joining or logging in. */
export const maybeUser = (request: Request) => requireUser(request).catch((error) => {
  if (error instanceof TwiggyError && error.code === "UNAUTHENTICATED") return null;
  throw error;
});

/** Browser session cookie, or an MCP bearer token for scripts such as the eval runner. */
export async function requireUser(request: Request): Promise<User> {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const session = (await cookies()).get(SESSION_COOKIE)?.value;
  const user = bearer ? await userForToken(bearer, "mcp") : session ? await userForToken(session, "session") : null;
  if (!user) throw new TwiggyError("UNAUTHENTICATED", "Please log in.");
  return user;
}

/** What the browser may know about the user. */
export const publicUser = ({ name, email, address, city, diet, allergens, budget }: User) =>
  ({ name, email, address, city, diet, allergens, budget });

export function clientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}
