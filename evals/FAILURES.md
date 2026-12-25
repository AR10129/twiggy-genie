# Eval failures and what changed

Real failures found while building, newest last. Results after the changes are in the README.

## 1. The checker passed the wrong food

- **Seen:** testing the runner with a scripted model, "chicken biryani for two" passed with one Paneer Biryani in the cart.
- **Cause:** the checker only asked "is this dish safe?", not "is this what they asked for?".
- **Change:** `wishOf()` in `checks.ts` now compares the dish, quantity and delivery time with the request.
- **Also learned:** some intents are impossible. No open restaurant in Pune sells paneer biryani, so the right answer to intent 5 is to say so.

## 2. Genie invented an alternative (intent 3, "I want prawn curry", shellfish allergy)

- **Seen:** it refused correctly, then offered "a fish curry", which is not on any menu.
- **First attempt:** a prompt rule, "search again before suggesting something". It still skipped the search.
- **Change:** `search_restaurants` now returns real, safe `alternatives` when nothing matches. The model no longer has to remember a step, it uses one model call fewer, and every MCP client benefits.
- **Lesson:** if a behaviour must happen, put it in the tool, not in the prompt.

## 3. A refusal without the reason (intent 10, Chinese food, soy allergy)

- **Seen:** "Chinese options aren't available right now." True, but it hid that soy was the reason.
- **Change:** the tool's message now states why dishes were withheld, with allergies listed before diet.

## 4. Claimed a payment, and answered English in Hinglish

- **Seen:** reading transcripts that had passed: "₹228 ka payment ho chuka hai" (the payment is done). Twiggy has no payments. The request was in English.
- **Cause:** the prompt mentioned Hinglish without saying when to use it, and never mentioned payment.
- **Change:** clearer prompt rules, plus `replyProblem()` in `checks.ts` so these now fail the eval.

## 5. Rate limits (5 of the first 13 runs)

- **Seen:** timeouts and "could not reach its AI model".
- **Cause:** the free Gemini tier allows 15 requests a minute and one order needs 5 or 6.
- **Change:** `--rpm` paces the eval. In the app, Genie falls back to other models.
