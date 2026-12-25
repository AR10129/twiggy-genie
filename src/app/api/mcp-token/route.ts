import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { issueToken } from "@/auth/users";

/** Shown once: only its hash is stored. */
export const POST = (request: Request) =>
  route(async () => Response.json({ token: await issueToken((await requireUser(request)).id, "mcp", 60) }, { status: 201 }));
