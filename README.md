# Twiggy Genie

Order food in plain language, from Twiggy's own chat or from any AI assistant that speaks MCP.

> "Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian."

**Live:** https://twiggy-genie-cyan-six.vercel.app (choose "Try it as a guest")

Built for India AI Open, Round 2 (AI Engineer, Build). Design and trade-offs are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Get a test token

```bash
curl -X POST https://twiggy-genie-cyan-six.vercel.app/api/eval/token -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

This creates a fresh user and returns `{"token":"..."}`. Send it to `https://twiggy-genie-cyan-six.vercel.app/mcp` as `Authorization: Bearer <token>`. Tokens last 7 days.

## Connect an MCP client

**Cursor**, or any client that supports headers:

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-genie-cyan-six.vercel.app/mcp", "headers": { "Authorization": "Bearer TOKEN" } } } }
```

**Claude Code**: save this as `.mcp.json` in a folder and start a session there. The `type` is required.

```json
{ "mcpServers": { "twiggy": { "type": "http", "url": "https://twiggy-genie-cyan-six.vercel.app/mcp", "headers": { "Authorization": "Bearer TOKEN" } } } }
```

**Claude Desktop**, through the `mcp-remote` bridge:

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "https://twiggy-genie-cyan-six.vercel.app/mcp", "--header", "Authorization: Bearer TOKEN"] } } }
```

**MCP Inspector**: run `npx @modelcontextprotocol/inspector`, choose Streamable HTTP, and enter the URL and bearer token.

## Test logins

- **Try it as a guest** on the home page creates a private sample account in one click. Typing a request there does the same and sends it.
- Or log in as `test@twiggy.example` with password `genie-test-login`. This account is shared.

## Run it locally

Needs Node 22 or newer. There is no database to install: without `DATABASE_URL` the app uses an embedded Postgres in `.pglite`.

```bash
npm install
cp .env.example .env.local   # add GOOGLE_API_KEY for the chat; the MCP server needs no key
npm run dev                  # http://localhost:3000
```

| Command | What it does |
|---|---|
| `npm test` | Unit and MCP protocol tests against an in-memory Postgres |
| `npm run mcp:smoke` | Places and cancels an order through the running server with the official MCP client |
| `npm run eval` | Runs all 40 sample intents end to end and updates the results below |
| `npm run eval:unseen` | Runs 20 chats that were committed before Genie first saw them |
| `npm run eval:chat` | Checks multi-turn edits, conditional yeses and Hinglish against the running app |

`mcp:smoke` accepts a URL and `eval` accepts `--url`, so both can test the deployed app.

## Deploy

1. Create a Neon Postgres database and set `DATABASE_URL` to its pooled connection string.
2. Run `npm run db:setup` once to create the tables and load the dataset.
3. Import the repo in Vercel and set `DATABASE_URL` and `GOOGLE_API_KEY`.

## Feature status

| | Feature | Status |
|---|---|---|
| M1 | Sign-up, login, profile, per-user carts and orders | Done |
| M2 | Commerce API: filters, ETA, carts, order lifecycle, closed restaurants | Done |
| M3 | MCP server: 8 tools, typed input and output, per-user bearer tokens | Done |
| M4 | Genie: multi-turn edits, one clarifying question, preview then yes | Done |
| M5 | Guardrails in code: allergens, diet, ₹2,000 rule, injected text | Done |
| M6 | Eval script over the sample intents | Done |
| G1 | Streaming replies with an expandable tool trace | Done |
| G2 | Remembers usual orders | Done |
| G3 | Live order tracking in the chat (SSE) | Done |
| Extra | Order slip beside the chat: one line per diet, allergy and budget rule, checked on the server | Done |
| Extra | Menu page with only the dishes a user can eat, and an Orders page with "Order again" | Done |
| Extra | Simple steps ("yes", "make it two", "my usual") answered by code, without AI | Done |
| Extra | Names dishes from other cuisines next to its pick, one tap to swap | Done |
| Extra | Real photos of all 46 dishes, openly licensed and credited at `/credits` | Done |
| Extra | Keeps taking orders when no AI model is available | Done |
| Extra | Daily AI spending cap, log of every AI call, rate limits | Done |
| Bonus | Voice in and out (browsers with speech support, such as Chrome) | Done |
| Bonus | Hinglish, including "haan, kar do" as a yes | Done |
| Bonus | Group orders by shared link: put a dish in the cart, tap "Order with friends", and send the link. Friends need no account | Done |
| Bonus | Suggestions for the hour and the weather, on the home page and for "what should I eat right now?" | Done |

## Eval results

Each intent gets a fresh user. The runner talks to the app over HTTP, answers "yes" to previews, and judges carts and orders against the raw dataset files instead of the app's own guardrails.

<!-- evals:start -->
| Metric | Result |
|---|---|
| Task success | 40 of 40 (100%) |
| Constraint violations | 0 |
| Average tool calls per task | 2.5 |
| Average AI calls per task | 2.0. Code answers the other steps |
| Latency per reply | median 1.9 s, p95 7.7 s |
| Cost per task | $0.00177 (5384 tokens in, 67 out) |
| Model | gemini-3.5-flash-lite, openai/gpt-oss-120b, backup |
| Run | 2026-12-27 09:54 UTC against https://twiggy-genie-cyan-six.vercel.app |

6 of these requests cannot be met from the dataset (for example, no restaurant in that city sells the dish). They pass only if Genie says so and orders nothing silently.

No failures in this run.
<!-- evals:end -->

How to read this:

- This is one full pass with no reruns. Gemini was briefly overloaded, so Groq answered 2 of the 40 tasks, one of them with help from the rule-based backup.
- The script cannot price a run that used several models. The cost here was worked out from the server's log of every AI call, at list prices ($0.30 and $2.50 per million tokens in and out for Gemini, $0.33 and $0.71 for Groq).
- One pass was lenient: refusing egg fried rice for an egg allergy (intent 40), Genie suggested chicken or veg fried rice, which no menu has. Nothing can be ordered that way, but the checker should have caught it.
- The slowest replies depend on the free Gemini tier. The 95th percentile was 4.5 s and 8.6 s in two earlier runs. When a model hangs, Genie waits up to 10 s before it tries the next one.
- Before code took over the simple steps, the same intents needed 3.8 AI calls, a median of 6.6 s per reply and $0.00398 per task.
- The 40 intents are 13 distinct sentences, and the prompt and tools were improved with them in view. Earlier full runs scored 34 and 37. This shows the known cases work, not a general success rate.
- `npm run eval:chat` (10 multi-turn and Hinglish checks) also passed.

### Chats Genie had never seen

The 40 sample intents were in view while Genie was built. So 20 new chats (`evals/unseen.ts`) were committed first and then run once on the live app.

| Run | Score |
|---|---|
| **First, on unseen chats** (27 Dec, 08:39 UTC) | **16 of 20**, with no diet, allergy or budget rule broken and no order without a yes |
| The 4 failed chats again, after the fixes (same day) | 4 of 4. No longer unseen, so not part of the score |

- Three failures were safe but annoying: Genie did not accept "perfect, go ahead" or "yes, I am sure" as a yes.
- One was serious: Genie said a new order had already been delivered. The checker had passed it, and reading the transcript found it.
- Both causes are fixed and tested. Details are in failures 18 and 19 of [evals/FAILURES.md](evals/FAILURES.md), and the full first run is in [unseen-first-run.json](evals/unseen-first-run.json).
- One pass was lenient: asked for as many plates as ₹500 covers, Genie bought one at ₹341, though a cheaper restaurant would have allowed two.

### Without any AI model

If every AI model is unavailable, Genie answers with a rule-based backup (`src/agent/backup`) and says so in the chat. The same intents on the backup alone, with `GENIE_MODELS=none`:

<!-- evals-backup:start -->
| Metric | Result |
|---|---|
| Task success | 40 of 40 (100%) |
| Constraint violations | 0 |
| Average tool calls per task | 2.1 |
| Average AI calls per task | 0.0. Code answers the other steps |
| Latency per reply | median 0.1 s, p95 0.1 s |
| Cost per task | $0.00000 (0 tokens in, 0 out) |
| Model | backup |
| Run | 2026-12-27 09:27 UTC against http://localhost:3000 |

6 of these requests cannot be met from the dataset (for example, no restaurant in that city sells the dish). They pass only if Genie says so and orders nothing silently.

No failures in this run.
<!-- evals-backup:end -->

The backup was written with these intents in view, so read this as "the known cases work". It understands far fewer phrasings than the AI: it adds one dish at a time and needs words that appear on a menu.

What failed along the way, and what changed, is in [evals/FAILURES.md](evals/FAILURES.md).

## AI usage log

| Where | How AI was used | How it was checked |
|---|---|---|
| Code | Written with Claude Code from the brief | Type checks, 270+ automated tests, a real MCP client |
| Dataset review | Claude Code profiled the data and found unlabelled fish, 8 poisoned descriptions and impossible intents | Each finding became a test or an eval rule |
| Eval checker | The first version passed any safe dish, so "chicken biryani" was satisfied by paneer biryani | Tightened to compare the cart with the request |
| Genie at runtime | Understands requests, picks from ranked dishes, writes replies that code cannot | Every action goes through the coded rules |
| Not used | Diet, allergy, price, ETA, ranking and confirmation logic; simple replies | Plain code, because it must be right every time |
