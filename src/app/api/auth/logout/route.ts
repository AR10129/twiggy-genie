import { cookies } from "next/headers";
import { route } from "@/app/api/http";
import { SESSION_COOKIE } from "@/app/api/session";
import { revokeToken } from "@/auth/users";

export const POST = () =>
  route(async () => {
    const jar = await cookies();
    const token = jar.get(SESSION_COOKIE)?.value;
    if (token) await revokeToken(token);
    jar.delete(SESSION_COOKIE);
    return Response.json({ ok: true });
  });
