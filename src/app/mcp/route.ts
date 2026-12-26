import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { userForToken, withinRateLimit } from "@/auth/users";
import { createTwiggyServer } from "@/mcp/server";

export const maxDuration = 60;

/** Per user. An ordering task takes about 10 requests, so this allows some 30 tasks a minute and still stops a runaway client. */
const REQUESTS_PER_MINUTE = 300;

const CORS = {
  "Access-Control-Allow-Origin": "*", // safe: the endpoint only accepts bearer tokens, never cookies
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, WWW-Authenticate",
};

function rpcError(status: number, code: number, message: string, headers: Record<string, string> = {}) {
  return Response.json({ jsonrpc: "2.0", error: { code, message }, id: null }, { status, headers: { ...CORS, ...headers } });
}

/** Stateless Streamable HTTP: every request is authenticated and gets its own server, so any instance can answer. */
export async function POST(request: Request): Promise<Response> {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const user = token ? await userForToken(token, "mcp") : null;
  if (!user) {
    return rpcError(401, -32001, "Missing or invalid bearer token. See the README for how to get one.", { "WWW-Authenticate": 'Bearer realm="twiggy"' });
  }

  if (!(await withinRateLimit(`mcp:${user.id}`, REQUESTS_PER_MINUTE))) {
    return rpcError(429, -32002, "Too many requests. Wait a minute and try again.", { "Retry-After": "60" });
  }

  const server = createTwiggyServer(user);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  const response = await transport.handleRequest(request);
  for (const [name, value] of Object.entries(CORS)) response.headers.set(name, value);
  return response;
}

// Without sessions there is no server-initiated stream to open or close. The spec asks for 405 here.
const notAllowed = () => rpcError(405, -32000, "Method not allowed. Use POST.", { Allow: "POST, OPTIONS" });
export const GET = notAllowed;
export const DELETE = notAllowed;
export const OPTIONS = () => new Response(null, { status: 204, headers: CORS });
