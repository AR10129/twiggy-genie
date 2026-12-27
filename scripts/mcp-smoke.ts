/** Orders D0001 through a running server with the official MCP client, and fails if any step goes wrong. Usage: npm run mcp:smoke [-- https://your-app] */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const base = process.argv[2] ?? "http://localhost:3000";
const response = await fetch(`${base}/api/eval/token`, {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 500 }),
});
if (!response.ok) throw new Error(`Token endpoint returned ${response.status}: ${await response.text()}`);
const { token } = (await response.json()) as { token: string };

const client = new Client({ name: "smoke", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
console.log("tools:", (await client.listTools()).tools.map((tool) => tool.name).join(", "));

async function step(name: string, args: Record<string, unknown> = {}, expected = true) {
  const started = performance.now();
  const reply = (await client.callTool({ name, arguments: args })).structuredContent as Record<string, any>;
  console.log(`${reply.ok ? "ok     " : "refused"} ${name} (${Math.round(performance.now() - started)} ms): ${reply.message}`);
  if ((reply.ok === true) !== expected) throw new Error(`${name} should have been ${expected ? "accepted" : "refused"}`);
  return reply;
}
await step("search_restaurants", { query: "spicy dosa", max_price: 400 });
await step("get_menu", { restaurant_id: "R001" });
await step("add_to_cart", { dish_id: "D0001" });
await step("place_order", { confirmation_id: "conf_made_up" }, false);
const preview = await step("preview_order");
const placed = await step("place_order", { confirmation_id: preview.confirmation_id });
await step("track_order", { order_id: placed.order?.order_id });
await step("cancel_order", { order_id: placed.order?.order_id });
await client.close();
