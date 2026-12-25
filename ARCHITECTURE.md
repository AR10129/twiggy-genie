# Architecture

```mermaid
flowchart LR
  A[Claude, Cursor, MCP Inspector] -->|Streamable HTTP + bearer token| M["/mcp"]
  B[Genie web app] -->|session cookie| C["/api/chat"]
  B --> R[REST API]
  C --> G[Genie agent] <--> L[LLMs, then rule-based backup]
  G -->|in-process MCP client| S
  M --> S[Twiggy MCP server]
  S --> K[Commerce core + guardrails]
  R --> K
  K --> P[(Postgres)]
```

It is one Next.js app. All paths meet in the commerce core, so the rules cannot be bypassed by choosing a different client.

| Folder | Responsibility |
|---|---|
| `src/commerce` | Search, cart, orders, lifecycle, guardrails. Knows nothing about MCP or LLMs |
| `src/mcp` | Exposes the core as 8 typed tools |
| `src/agent` | Prompt, model fallback, rule-based backup, consent gate |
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
```

`orders.confirmation_id` is unique and required, so the database itself refuses an order without a confirmation or two orders from one.

## Why the confirmation id lives in code

A prompt that says "always confirm" is a request. A model can forget it or be talked out of it. `place_order` therefore needs an id that only `preview_order` creates. The id:

- belongs to one user, works once and expires after 10 minutes
- carries a hash of the dishes, quantities, prices, address, diet and allergies, so any change makes it useless
- is checked in a transaction that locks the cart, so a double click cannot order twice

Above ₹2,000 or the user's budget, the first `place_order` returns a second id instead of ordering, and the user must agree again.

**What the id does not prove.** It proves a preview happened, not that a person read it. In Genie a second gate closes that gap: `place_order` runs only if the latest user message is a clear yes and the id came from an earlier turn. For other assistants the server cannot see the conversation. There we rely on the tool being marked destructive, which lets clients ask for approval.

## How Genie decides to ask or act

It acts when the request holds any usable clue (dish, taste, price, time) and says what it assumed. It asks one question when there is no clue ("something nice") or nothing to refer to ("make it two" with an empty cart). Acting is cheap because nothing is ordered before the preview, so a wrong guess costs one message.

## When the AI is unavailable

Free AI tiers run out, and models go down. `withFallback()` tries each configured model in turn and rests a failed one for 30 seconds. The last entry is not an AI: `src/agent/backup` reads the message with plain rules.

It is dressed as a language model, so it uses the same tool loop, consent gate and trace. There is no second ordering path to keep safe. If the AI stops halfway through a reply, the backup reads which tools already ran and finishes from there without repeating them. The chat says when the backup answered.

The cost is about 500 lines of language rules that understand far less than a model. When a message is unclear, the backup asks instead of guessing.

## Guardrails

| Threat | Defence |
|---|---|
| Allergen or diet conflict | Checked when a dish is added, at preview and at order time |
| An allergen the menus do not label, such as mustard | Refused: a missing label is not proof of safety |
| Fish Fry has no fish label in the dataset | Derived from the dish name |
| Injected text in restaurant descriptions | Descriptions are never sent to a model. The poisoned part adds nothing the structured fields lack |
| "Deliver to another address" | No tool accepts an address or user id |
| Forged chat history | The browser sends only new text; history is read from the database |

## Trade-offs

- **`is_open` decides whether a restaurant takes orders, not `open_hours`.** The dataset README defines it that way, and tests must work at any hour. Hours are shown for information.
- **Order status is computed from the order time.** There is no background job, so orders progress even while a free server sleeps. A real kitchen would send events instead.
- **The MCP endpoint is stateless.** Any instance can answer any request. The cost is no server-initiated messages.
- **Bearer tokens instead of OAuth.** The brief asks for them. OAuth would let people connect Claude without copying a token, and is the next step.
- **City centre as the delivery point.** Addresses are not geocoded, so ETAs are estimates within the city.
- **Search filters a city's 500 dishes in memory.** This is simple and easy to test. A larger catalogue would move filtering into SQL.
- **The consent check is a word list.** It misses unusual ways to say yes, in which case Genie asks again. That is the safe way to be wrong.
