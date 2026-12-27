# Architecture

```mermaid
flowchart TB
  A[Claude, Cursor, MCP Inspector] -->|Streamable HTTP + bearer token| M["/mcp"]
  B[Genie web app] -->|session cookie| C["/api/chat"]
  B --> R[REST API]
  C --> G{Is code sure?} -->|yes| X[Coded rules]
  G -->|no| L[LLM, with fallbacks]
  X -->|in-process MCP client| S
  L -->|in-process MCP client| S
  M --> S[Twiggy MCP server]
  S --> K[Commerce core + guardrails]
  R --> K
  K --> P[(Postgres)]
```

It is one Next.js app. All paths meet in the commerce core, so the rules cannot be bypassed by choosing a different client.

| Folder | Responsibility |
|---|---|
| `src/commerce` | Search, cart, group orders, orders, lifecycle, guardrails. Knows nothing about MCP or LLMs |
| `src/mcp` | Exposes the core as 8 typed tools |
| `src/agent` | Code-first routing, prompt, model fallback, consent gate, AI budget and call log |
| `src/auth`, `src/db` | Users and tokens; one small SQL interface over Postgres or PGlite |
| `src/app`, `src/components` | Routes and UI |

## Data model

```mermaid
erDiagram
  users ||--o{ auth_tokens : has
  users ||--o| carts : owns
  users ||--o| chats : has
  carts ||--o{ cart_items : contains
  users ||--o{ confirmations : receives
  confirmations ||--o| orders : authorises
  orders ||--|{ order_items : contains
  restaurants ||--o{ dishes : serves
  users ||--o{ groups : hosts
  groups ||--|{ group_members : has
  users ||--o{ group_members : joins
  group_members ||--o{ group_items : picks
  groups ||--o| orders : becomes
```

`orders.confirmation_id` is unique and required, so the database itself refuses an order without a confirmation or two orders from one.

## Why the confirmation id lives in code

A prompt that says "always confirm" is a request. A model can forget it or be talked out of it. `place_order` therefore needs an id that only `preview_order` creates. The id:

- belongs to one user, works once and expires after 10 minutes
- carries a hash of the dishes, quantities, prices, address, diet, allergies and any stated limit, so any change makes it useless
- is checked in a transaction that locks the cart, so a double click cannot order twice

Above ₹2,000 or the profile budget, the first `place_order` returns a second id instead of ordering, and the user must agree again. The profile budget is only a default: "under 1000" said for this order replaces it, and that limit is enforced instead. In Genie a limit above the budget counts only if the user really typed the number, so the AI cannot raise it.

**What the id does not prove.** It proves a preview happened, not that a person read it. In Genie a second gate closes that gap: `place_order` runs only if the latest user message is a clear yes and the id came from an earlier turn. For other assistants the server cannot see the conversation. There we rely on the tool being marked destructive, which lets clients ask for approval.

## Group orders

The host turns their cart into a group and shares its link. A friend who opens it gives a name, diet and allergies, and gets a guest account. From then on they are an ordinary user.

- **Each dish is checked against the person who will eat it**, with the same guardrail functions as a normal cart. It is checked when added, at preview and at order time, against that person's profile as it is then.
- **There is still one way to order.** The host's preview returns the usual confirmation id and `placeOrder` accepts it. For a group, its hash also covers who eats what, so swapping dishes between friends needs a new yes even if the total stays the same.
- **Changes lock the group row**, so a friend cannot add a dish while the host is ordering. `orders.group_id` is unique, so one group becomes at most one order.
- **Friends do not see each other's diet, allergies or the host's address.** If a dish stops fitting someone, the others see only that it does.
- The id in the link is random and is the only key to joining, so anyone who gets the link can join. The host can remove people, a group holds 20, and links stop working after a day.

The page asks for updates every three seconds. That is simple and works on any host, at the cost of a short delay. Group orders are only on the web page, because the brief fixes the MCP tools at eight.

## Where AI is used, and where it is not

Before every step, `codeFirst()` checks whether code already knows the answer.

| Step | Who |
|---|---|
| "yes", "make it two", "track my order", "my usual", "the second one", "something nice" | Code, if the whole message fits a strict pattern |
| Turning "kuch teekha, 300 ke andar" into search filters | AI |
| Choosing a dish from the ranked results, multi-dish requests, open-ended edits | AI |
| Preview and wording after a clean choice | Code |
| Diet, allergies, price, open or closed, confirmation | Code, always |

A normal order needs two AI calls instead of six. The patterns are deliberately narrow: "ok, what is the total" contains a yes but is not only a yes, so it goes to the AI. Code also checks that the cart covers every dish the user named before it takes over, so "a dosa and an idli" does not stop after the dosa.

Limits and allergens are read from the user's words by code as well and added to `add_to_cart`. They hold even if the model leaves them out.

## Which dish, when several fit

Search ranks dishes in code: ones the user has ordered before, then rating, delivery time and price, with the id as the last tie-break so the same request always gives the same order. For an open request ("something spicy") the best dish of each cuisine comes first.

- "Order something spicy": Genie picks one, previews it and names up to two dishes from other cuisines. Each is a button.
- "Show me something spicy": Genie lists three and adds nothing.

The AI may skip the first result when the user's words call for it. A formula cannot know what "comforting" means. The final yes is never skipped.

## Suggestions for the hour and the weather

`src/commerce/moment.ts` maps the hour and the city's weather to a few dish names. The normal search then finds them, so diet, allergies, budget and closed restaurants apply as always. "What should I eat right now?" is answered by code. If a longer message mentions the weather, the AI is told what it is.

The weather comes from Open-Meteo, which needs no key. It receives the city centre's coordinates, never an address. The answer is kept for 20 minutes per server. If the service takes longer than 1.5 seconds or fails, the hour alone decides.

## What is cached

Only how the AI read a sentence, as search filters, for 7 days. The key is a hash of the sentence and of the whole prompt, which includes diet, allergies, budget, city and usual orders. A new allergy is therefore a new key.

Search results, prices, carts and confirmations are never cached, because an old answer there could be unsafe. A repeated request still searches, previews and asks again. Test users skip the cache, so evals always measure the AI.

## Cost control

`ai_calls` records every model call: model, time, tokens, cost and error. Its daily sum enforces two limits, one for everyone and one per user. Past a limit, Genie runs on code alone and says so. Calls already running are not stopped, so a day can end slightly over.

## How Genie decides to ask or act

It acts when the request holds any usable clue (dish, taste, price, time) and says what it assumed. It asks one question when there is no clue ("something nice") or nothing to refer to ("make it two" with an empty cart). Acting is cheap because nothing is ordered before the preview, so a wrong guess costs one message.

## When the AI is unavailable

Free AI tiers run out, and models go down. `withFallback()` tries each configured model in turn and rests a failed one for 30 seconds. If an answer stalls or breaks off halfway, the next model takes over from there. The last entry is not an AI: `src/agent/backup` reads the message with plain rules.

It is dressed as a language model, so it uses the same tool loop, consent gate and trace. There is no second ordering path to keep safe. If the AI stops halfway through a reply, the backup reads which tools already ran and finishes from there without repeating them. The chat says when the backup answered.

The same rules answer the simple steps when the AI is healthy, so they are used on every order and not only in an outage. The cost is about 600 lines of language rules that understand far less than a model. When a message is unclear, the backup asks instead of guessing.

## Guardrails

| Threat | Defence |
|---|---|
| Allergen or diet conflict | Checked when a dish is added, at preview and at order time |
| An allergen the menus do not label, such as sesame | Genie says it cannot check and needs two yeses. Refusing would block every dish for that user. Misspelt known allergens ("peenut") are corrected and block as usual |
| A misspelt argument, such as `avoid_alergens` | Refused with the list of valid names, so a caller never believes a filter worked when it did not |
| Fish Fry has no fish label in the dataset | Derived from the dish name |
| Injected text in restaurant descriptions | Descriptions are never sent to a model. The poisoned part adds nothing the structured fields lack |
| "Deliver to another address" | No tool accepts an address or user id |
| A client that retries `place_order` | Refused with the id of the order that already exists |
| A runaway client | 300 MCP requests and 20 chat messages a minute per user |
| Forged chat history | The browser sends only new text; history is read from the database |

## Trade-offs

- **`is_open` decides whether a restaurant takes orders, not `open_hours`.** The dataset README defines it that way, and tests must work at any hour. Hours are shown for information.
- **Order status is computed from the order time.** There is no background job, so orders progress even while a free server sleeps. A real kitchen would send events instead.
- **The MCP endpoint is stateless.** Any instance can answer any request. The cost is no server-initiated messages.
- **Bearer tokens instead of OAuth.** The brief asks for them. OAuth would let people connect Claude without copying a token, and is the next step.
- **City centre as the delivery point.** Addresses are not geocoded, so ETAs are estimates within the city.
- **Search filters a city's 500 dishes in memory.** This is simple and easy to test. A larger catalogue would move filtering into SQL.
- **One tidy-up in a hundred requests** deletes expired tokens, old logs and test users whose tokens ran out. There is no background job to run on a free host.
- **The consent check is a list of allowed words.** Every word must be on it, so "ok let me think" is not a yes. "do kar do" means two, not yes. It misses unusual ways to say yes, in which case Genie asks again. That is the safe way to be wrong.
