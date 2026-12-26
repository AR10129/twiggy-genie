import { z } from "zod";
import { TwiggyError } from "@/commerce/types";

const STATUS: Record<string, number> = {
  BAD_LOGIN: 401, UNAUTHENTICATED: 401, EMAIL_TAKEN: 409, RATE_LIMITED: 429,
  RESTAURANT_NOT_FOUND: 404, DISH_NOT_FOUND: 404, ORDER_NOT_FOUND: 404, NO_ORDERS: 404, GROUP_NOT_FOUND: 404,
};

/** Runs a route handler and turns known failures into clean JSON errors. */
export async function route(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TwiggyError) {
      return Response.json({ error: error.code, message: error.message, ...error.details }, { status: STATUS[error.code] ?? 422 });
    }
    if (error instanceof z.ZodError) {
      const [issue] = error.issues;
      return Response.json({ error: "INVALID_INPUT", message: `${issue?.path.join(".") || "body"}: ${issue?.message}` }, { status: 400 });
    }
    if (error instanceof SyntaxError) {
      return Response.json({ error: "INVALID_JSON", message: "The body must be valid JSON." }, { status: 400 });
    }
    console.error(error);
    return Response.json({ error: "INTERNAL", message: "Something went wrong." }, { status: 500 });
  }
}
