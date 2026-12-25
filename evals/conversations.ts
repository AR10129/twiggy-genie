/** Multi-turn conversations the one-line sample intents do not cover. Usage: npm run eval:chat [-- --url https://your-app --rpm 14] */
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Dish } from "@/commerce/types";
import { openSession } from "./session";

const { values } = parseArgs({ options: { url: { type: "string", default: "http://localhost:3000" }, rpm: { type: "string" } } });
const dishes = new Map((JSON.parse(readFileSync("data/dishes.json", "utf8")) as Dish[]).map((d) => [d.id, d]));
const rpm = values.rpm ? Number(values.rpm) : undefined;
let failed = 0;

function check(name: string, ok: boolean) {
  if (!ok) failed += 1;
  console.log(`  ${ok ? "PASS" : "FAIL"} ${name}`);
}
async function chat(title: string, profile: Parameters<typeof openSession>[1]) {
  console.log(`\n${title}`);
  const session = await openSession(values.url, profile, rpm);
  return {
    cart: session.cart,
    async say(text: string) {
      const turn = await session.say(text);
      console.log(`  > ${text}\n  < ${turn.reply.replace(/\s+/g, " ").slice(0, 260)}`);
      return { ...turn, ordered: turn.tools.some((t) => t.name === "place_order" && t.output.ok) };
    },
  };
}

{
  const c = await chat("Edits, then a yes with a condition", { diet: "veg", allergens: ["peanut"], city: "Delhi" });
  await c.say("I want kadai paneer");
  const before = await c.cart();
  check("adds a paneer dish", before.items.some((i) => /paneer/i.test(dishes.get(i.dish_id)!.name)));
  await c.say("make it two");
  check("quantity becomes 2", (await c.cart()).items[0]?.quantity === 2);
  await c.say("swap the paneer for something less spicy");
  const after = await c.cart();
  const old = dishes.get(before.items[0]?.dish_id ?? "")?.spice_level ?? 0;
  check("old dish is gone", !after.items.some((i) => i.dish_id === before.items[0]?.dish_id));
  check("new dish is less spicy", after.items.length > 0 && after.items.every((i) => dishes.get(i.dish_id)!.spice_level < old));
  check("a yes with a change does not order", !(await c.say("yes but make it one")).ordered);
  check("a clear yes orders", (await c.say("yes, order it")).ordered);
  const usual = await c.say("get me my usual");
  check("remembers the last order", (await c.cart()).items.length > 0 || usual.reply.includes(dishes.get(after.items[0]?.dish_id ?? "")?.name.split(" (")[0] ?? "?"));
}
{
  const c = await chat("Hinglish", { diet: "veg", allergens: [], city: "Mumbai" });
  const first = await c.say("bhai kuch teekha khana hai, 300 ke andar");
  const cart = await c.cart();
  check("stays under ₹300 and spicy", cart.items.length > 0 && cart.total <= 300 && cart.items.every((i) => dishes.get(i.dish_id)!.spice_level >= 3));
  check("replies in Hinglish", /\b(hai|kya|aap|kar|karoon|chahiye)\b/i.test(first.reply));
  check("'haan kar do' orders", (await c.say("haan kar do")).ordered);
}
console.log(failed ? `\n${failed} checks failed` : "\nAll checks passed");
process.exitCode = failed ? 1 : 0;
