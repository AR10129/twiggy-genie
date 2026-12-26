import { route } from "@/app/api/http";
import { requireUser } from "@/app/api/session";
import { openGroups, startGroup } from "@/commerce/groups";

/** Group orders the user is in and can still change. */
export const GET = (request: Request) => route(async () => Response.json({ groups: await openGroups(await requireUser(request)) }));

/** Turns the user's cart into a group order. */
export const POST = (request: Request) => route(async () => Response.json({ id: await startGroup(await requireUser(request)) }, { status: 201 }));
