import type { LanguageModelV4, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { generateId, readUIMessageStream, toUIMessageStream, type DynamicToolUIPart } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isExplicitYes } from "@/agent/consent";
import { runGenie, textOf, type GenieMessage } from "@/agent/genie";
import { withFallback } from "@/agent/model";
import { offersFrom, offersNamed, otherOptions, swapText, type Offer } from "@/agent/options";
import { isBrowsing, positionIn } from "@/agent/simple";
import { streamFrom } from "@/agent/stream";
import { withinAiBudget } from "@/agent/usage";
import { deleteExpired, signUp, signupSchema } from "@/auth/users";
import { viewCart } from "@/commerce/cart";
import type { User } from "@/commerce/types";
import { getDb } from "@/db";
import { makeUser, useTestDb } from "./helpers";

type Script = ({ tool: string; input: Record<string, unknown> | ((prompt: unknown) => Record<string, unknown>) } | { text: string })[];
const ai = vi.hoisted(() => ({ script: [] as Script, calls: 0 }));

const usage = { inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 10, text: 10, reasoning: 0 } };
const finish = (unified: "stop" | "tool-calls"): LanguageModelV4StreamPart => ({ type: "finish", finishReason: { unified, raw: undefined }, usage });
const words = (text: string): LanguageModelV4StreamPart[] => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: text }, { type: "text-end", id: "t" }];

/** Stands in for Gemini and follows a script, so the tests can count how often the AI is asked. */
const scripted = new MockLanguageModelV4({
  modelId: "gemini-3.5-flash-lite",
  doStream: async ({ prompt }) => {
    ai.calls += 1;
    const next = ai.script.shift();
    if (!next) throw new Error("The AI was asked more often than expected");
    const parts: LanguageModelV4StreamPart[] = "text" in next ? [...words(next.text), finish("stop")]
      : [{ type: "tool-call", toolCallId: generateId(), toolName: next.tool, input: JSON.stringify(typeof next.input === "function" ? next.input(prompt) : next.input) }, finish("tool-calls")];
    return { stream: streamFrom(parts) };
  },
});
vi.mock("@/agent/model", async (original) => ({ ...(await original<typeof import("@/agent/model")>()), configuredModels: () => [scripted] }));

beforeAll(async () => { await useTestDb(); });
beforeEach(() => Object.assign(ai, { script: [], calls: 0 }));

function chat(user: User) {
  const history: GenieMessage[] = [];
  return async (text: string, script: Script = []) => {
    Object.assign(ai, { script: [...script], calls: 0 });
    history.push({ id: generateId(), role: "user", parts: [{ type: "text", text }] });
    const used: string[] = [];
    const result = await runGenie(user, history, (id) => used.push(id));
    let message: GenieMessage | undefined;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for await (const update of readUIMessageStream<GenieMessage>({ stream: toUIMessageStream<any, GenieMessage>({ stream: result.stream, generateMessageId: generateId }) })) message = update;
    history.push(message!);
    const tools = message!.parts.filter((p): p is DynamicToolUIPart => p.type === "dynamic-tool").map((p) => ({ name: p.toolName, input: p.input as Record<string, any>, output: p.output as Record<string, any> }));
    expect(used).not.toContain("backup");
    return { reply: textOf(message), tools, names: tools.map((t) => t.name), cart: await viewCart(user), aiCalls: ai.calls, ordered: tools.some((t) => t.name === "place_order" && t.output.ok) };
  };
}
const firstOf = (name: string) => ({ tool: "add_to_cart", input: (prompt: unknown) => ({ dish_id: JSON.stringify(prompt).match(new RegExp(`"dish_id":"(D\\d+)","name":"${name}`))![1]! }) });

const SPICY = { tool: "search_restaurants", input: { min_spice: 3, max_price: 300 } };
const ADD = { tool: "add_to_cart", input: (prompt: unknown) => ({ dish_id: JSON.stringify(prompt).match(/"dish_id":"(D\d+)"/)![1]! }) };

describe("reading strict patterns", () => {
  it.each(["yes", "Yes, place the order", "Yes, I confirm", "ok go ahead", "haan kar do", "yes please!"])("%s is a yes", (m) => expect(isExplicitYes(m)).toBe(true));
  it.each(["ok thank you", "sure, show me others", "yes and tell me the total", "yes but make it one", "ok the paneer one", "yes 2", "ok what is the total", ""])("%s is not", (m) => expect(isExplicitYes(m)).toBe(false));
  it.each([["the second one", 1], ["first", 0], ["I'll take the third one please", 2], ["the second one but spicier", null], ["second thoughts, cancel", null]])("%s -> %s", (m, n) => expect(positionIn(m)).toBe(n));
  it.each([["show me something spicy", true], ["what's good for dinner?", true], ["recommend something light", true], ["order from Spice House 7, whatever they recommend", false], ["something spicy under 300", false], ["show me my cart", false], ["what is in the masala dosa?", false]])("%s browses: %s", (m, browses) => expect(isBrowsing(m)).toBe(browses));
});

describe("code answers what needs no AI", () => {
  it("takes two AI calls for a whole order", async () => {
    const say = chat(await makeUser({ diet: "veg" }));
    const first = await say("order something spicy under 300", [SPICY, ADD]);
    expect(first.names).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
    expect(first.aiCalls).toBe(2);
    expect(first.reply).toContain("Shall I place this order?");
    expect(first.reply).toContain(`I picked **${first.cart.items[0]!.name}**`);
    const more = await say("make it two");
    expect([more.aiCalls, more.cart.items[0]!.quantity]).toEqual([0, 2]);
    const tooMany = await say("make it nine");
    expect([tooMany.aiCalls, tooMany.cart.items[0]!.quantity]).toEqual([0, 2]);
    expect(tooMany.reply).toContain("limit"); // the ₹300 from the first message still holds
    await say("make it one");
    const placed = await say("yes, order it");
    expect([placed.aiCalls, placed.ordered]).toEqual([0, true]);
    expect((await say("where is my order?")).aiCalls).toBe(0);
    const usual = await say("my usual please");
    expect([usual.aiCalls, usual.cart.items[0]!.name]).toEqual([0, first.cart.items[0]!.name]);
  });

  it("offers dishes from other cuisines, and swaps with one tap", async () => {
    const say = chat(await makeUser({ diet: "veg", allergens: ["peanut"] }));
    const first = await say("order something spicy under 300", [SPICY, ADD]);
    const offers = offersFrom(first.tools[0]!.output.restaurants);
    const others = otherOptions(offers, first.tools[1]!.input.dish_id);
    const picked = offers.find((o) => o.dish_id === first.tools[1]!.input.dish_id)!;
    expect(others).toHaveLength(2);
    expect(new Set([picked, ...others].map((o) => o.cuisine)).size).toBe(3);
    for (const other of others) expect(first.reply).toContain(other.name);
    const swapped = await say(swapText(others[1]!));
    expect(swapped.aiCalls).toBe(0);
    expect(swapped.ordered).toBe(false);
    expect(swapped.cart.items.map((i) => i.dish_id)).toEqual([others[1]!.dish_id]);
    expect(swapped.cart.max_total).toBe(300);
  });

  it("shows three choices when the user is only looking, and remembers which was second", async () => {
    const say = chat(await makeUser({ diet: "veg" }));
    const shown = await say("show me something spicy under 300", [SPICY]);
    expect([shown.aiCalls, shown.cart.items.length]).toEqual([1, 0]);
    expect(shown.reply).toMatch(/1\. .*\n2\. .*\n3\. /);
    const second = await say("the second one");
    expect(second.aiCalls).toBe(0);
    expect(shown.reply.split("\n")[2]).toContain(second.cart.items[0]!.name);
    expect(second.cart.max_total).toBe(300);
  });

  it("asks without the AI when there is nothing to go on", async () => {
    for (const vague of ["something nice", "hi", "make it two"]) {
      const { reply, aiCalls } = await chat(await makeUser())(vague);
      expect(reply).toContain("?");
      expect(aiCalls).toBe(0);
    }
  });
});

describe("code leaves the rest to the AI", () => {
  it("does not stop after the first of two dishes", async () => {
    const say = chat(await makeUser());
    const search = (query: string) => ({ tool: "search_restaurants", input: { query } });
    const both = await say("masala dosa and filter coffee", [search("masala dosa"), firstOf("Masala Dosa"), { text: "There is no filter coffee." }]);
    expect(both.names).toEqual(["search_restaurants", "add_to_cart"]);
    expect(both.aiCalls).toBe(3);
    const known = await chat(await makeUser())("masala dosa and idli", [search("masala dosa"), firstOf("Masala Dosa"), { text: "And the idli?" }]);
    expect(known.names).not.toContain("preview_order");
  });

  it("does not treat a yes with a question or a change as a yes", async () => {
    const say = chat(await makeUser());
    await say("order something spicy under 300", [SPICY, ADD]);
    for (const unclear of ["ok, what is the total", "sure, show me others", "yes but make it one"]) {
      const answer = await say(unclear, [{ text: "Here you go." }]);
      expect([answer.aiCalls, answer.ordered]).toEqual([1, false]);
    }
  });

  it("applies a limit and an allergen the AI forgot", async () => {
    const first = await chat(await makeUser())("something spicy under 300, no peanuts", [SPICY, ADD]);
    expect(first.tools[1]!.input).not.toHaveProperty("max_total");
    expect(first.cart).toMatchObject({ max_total: 300, avoid_allergens: ["peanut"] });
  });
});

it("reads 'do kardo' as two, not as yes", async () => {
  const say = chat(await makeUser());
  await say("order something spicy", [{ tool: "search_restaurants", input: { min_spice: 3 } }, ADD]);
  const two = await say("do kardo");
  expect([two.ordered, two.aiCalls, two.cart.items[0]!.quantity]).toEqual([false, 0, 2]);
  const placed = await say(`haan, ${two.cart.items[0]!.name} order kar do`);
  expect([placed.ordered, placed.aiCalls]).toEqual([true, 0]);
});

describe("remembering how a sentence was read", () => {
  const member = (email: string, extra = {}) => signUp(signupSchema.parse({ email, password: "long-enough", name: "Asha", address: "12 Test Road", city: "Delhi", diet: "veg", ...extra }));

  it("saves one AI call the second time, but still searches and confirms afresh", async () => {
    const sentence = "order something spicy under 300";
    expect((await chat(await member("a@test.example"))(sentence, [SPICY, ADD])).aiCalls).toBe(2);
    const again = await chat(await member("b@test.example", { name: "Ravi" }))(`  ${sentence.toUpperCase()} `, [ADD]);
    expect(again.aiCalls).toBe(1);
    expect(again.names).toEqual(["search_restaurants", "add_to_cart", "preview_order"]);
    expect(again.ordered).toBe(false);
  });

  it("does not reuse it for another allergy", async () => {
    expect((await chat(await member("c@test.example", { allergens: ["dairy"] }))("order something spicy under 300", [SPICY, ADD])).aiCalls).toBe(2);
  });
});

describe("AI spending", () => {
  it("logs every call and stops at the daily limit", async () => {
    const user = await makeUser();
    await chat(user)("order something spicy under 300", [SPICY, ADD]);
    const db = await getDb();
    const rows = await db.query("SELECT model, input_tokens, error FROM ai_calls WHERE user_id = $1", [user.id]);
    expect(rows).toEqual(Array(2).fill({ model: "gemini-3.5-flash-lite", input_tokens: 1000, error: null }));
    expect(await withinAiBudget(user.id)).toBe(true);
    expect(await withinAiBudget(user.id, { all: 100, user: 0.0001 })).toBe(false);
    expect(await withinAiBudget((await makeUser()).id, { all: 100, user: 0.0001 })).toBe(true);
    expect(await withinAiBudget((await makeUser()).id, { all: 0.0001, user: 100 })).toBe(false);
  });
});

it("cleans up expired test users with their orders, and nobody else", async () => {
  const [old, active] = [await makeUser(), await makeUser()];
  await chat(old)("order something spicy under 300", [SPICY, ADD]);
  const db = await getDb();
  await db.query("UPDATE users SET created_at = now() - interval '9 days' WHERE id = $1", [old.id]);
  await deleteExpired();
  expect(await db.query("SELECT id FROM users WHERE id = ANY($1)", [[old.id, active.id]])).toEqual([{ id: active.id }]);
});

describe("an answer that breaks off", () => {
  const model = (modelId: string, parts: LanguageModelV4StreamPart[], hangs = false) => new MockLanguageModelV4({
    modelId,
    doStream: async () => ({ stream: streamFrom((async function* () { yield* parts; if (hangs) await new Promise(() => {}); })()) }),
  });
  const reply = async (...models: LanguageModelV4[]) => {
    const parts: LanguageModelV4StreamPart[] = [];
    const { stream } = await withFallback(models, undefined, 30).doStream({ prompt: [] });
    for (const reader = stream.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) return parts;
      parts.push(value);
    }
  };
  const good = (id: string) => model(id, [...words("All good."), finish("stop")]);
  const call: LanguageModelV4StreamPart = { type: "tool-call", toolCallId: "1", toolName: "view_cart", input: "{}" };

  it.each([
    ["stalls", model("stalls", words("Half an").slice(0, 2), true)],
    ["ends early", model("early", words("Half an").slice(0, 2))],
    ["reports an error", model("error", [{ type: "error", error: new Error("503") }])],
    ["says nothing", model("empty", [finish("stop")])],
  ])("%s: the next model answers", async (name, broken) => {
    const parts = await reply(broken, good(`after ${name}`));
    expect(parts.filter((p) => p.type === "text-delta").at(-1)).toMatchObject({ delta: "All good." });
    expect(parts.filter((p) => p.type === "text-start")).toHaveLength(parts.filter((p) => p.type === "text-end").length);
    expect(parts.filter((p) => p.type === "finish")).toHaveLength(1);
  });

  it("keeps a finished tool call instead of repeating it", async () => {
    const parts = await reply(model("cut", [call], true), good("unused"));
    expect(parts.map((p) => p.type)).toEqual(["tool-call", "finish"]);
  });
});

it("does not find a dish inside a longer dish name", () => {
  const offer = (name: string) => ({ name, restaurant: { id: "R1", name: "Sweet Corner" } }) as Offer;
  const offers = [offer("Masala Dosa (Regular)"), offer("Masala Dosa (Large)"), offer("Mysore Masala Dosa (Regular)")];
  const reply = "1. **Masala Dosa (Large)** from Sweet Corner\n2. **Mysore Masala Dosa (Regular)** from Sweet Corner";
  expect(offersNamed(reply, offers).map((o) => o.name)).toEqual(["Masala Dosa (Large)", "Mysore Masala Dosa (Regular)"]);
});

describe("what suits now", () => {
  it("suggests by hour and weather without AI, and the pick can be ordered", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ current: { temperature_2m: 24, precipitation: 2 } }));
    const say = chat(await makeUser({ diet: "veg", allergens: ["peanut"], budget: 600 }));
    const ideas = await say("What should I eat right now?");
    expect(ideas).toMatchObject({ aiCalls: 0, names: ["search_restaurants"] });
    expect(ideas.reply).toMatch(/1\. \*\*/);
    expect(ideas.cart.items).toHaveLength(0);
    const picked = await say("The first one");
    expect(picked.aiCalls).toBe(0);
    expect(picked.cart.items).toHaveLength(1);
    expect((await say("yes")).ordered).toBe(true);
    vi.restoreAllMocks();
  });
});

it("states what really happened to an order, whatever the AI would say", async () => {
  const say = chat(await makeUser());
  await say("masala dosa", [{ tool: "search_restaurants", input: { query: "masala dosa" } }, firstOf("Masala Dosa")]);
  expect((await say("yes, I am sure")).ordered).toBe(true);
  const where = await say("where has my food reached?", [{ tool: "track_order", input: {} }]);
  expect(where).toMatchObject({ aiCalls: 1, reply: expect.stringMatching(/\*\*placed\*\*, about \d+ minutes away/) });
  const id = where.tools[0]!.output.order.order_id;
  const gone = await say("cancel it please, I changed my mind", [{ tool: "cancel_order", input: { order_id: id } }]);
  expect(gone).toMatchObject({ aiCalls: 1, reply: expect.stringMatching(/is cancelled/) });
});

describe("a limit above the profile budget", () => {
  const order = (max_total?: number) => [SPICY, { tool: "add_to_cart", input: (prompt: unknown) => ({ dish_id: JSON.stringify(prompt).match(/"dish_id":"(D\\d+)"/)?.[1] ?? "D0001", quantity: 2, ...(max_total ? { max_total } : {}) }) }] as Script;
  it.each([["two spicy dishes under 1000", 1000], ["two spicy dishes, max 1,000", 1000]])("%s: one yes is enough", async (said, limit) => {
    const say = chat(await makeUser({ budget: 200 }));
    expect((await say(said, order(limit))).cart.max_total).toBe(limit);
    expect((await say("yes")).ordered).toBe(true);
  });
  it("is ignored when only the AI said it", async () => {
    const say = chat(await makeUser({ budget: 200 }));
    expect((await say("two spicy dishes", order(5000))).cart.max_total).toBeNull();
    expect((await say("yes")).ordered).toBe(false);
  });
});

describe("a message that only sets a limit", () => {
  let budget = 600;
  const start = async () => {
    const say = chat(await makeUser({ budget: budget++ })); // another budget is another prompt, so no remembered search
    await say("masala dosa", [{ tool: "search_restaurants", input: { query: "masala dosa" } }, firstOf("Masala Dosa")]);
    return say;
  };
  it.each(["ok the same order but under 1000", "keep it under 1000", "same order, max 1000"])("%s: keeps the quantity, without AI", async (said) => {
    const { cart, aiCalls, reply } = await (await start())(said);
    expect({ aiCalls, quantity: cart.items[0]!.quantity, limit: cart.max_total }).toEqual({ aiCalls: 0, quantity: 1, limit: 1000 });
    expect(reply).toContain("Shall I place this order?");
  });
  it.each(["something sweet under 1000", "as many as fit under 1000", "the same but spicy under 1000", "add another one under 1000"])("%s: goes to the AI", async (said) => {
    expect((await (await start())(said, [{ text: "ok" }, { text: "ok" }])).aiCalls).toBeGreaterThan(0);
  });
});
