import { wordsOf } from "@/commerce/words";

/**
 * Decides, in code, whether a message is a clear "yes, order it" (English, Hinglish or Hindi).
 *
 * It fails closed: every word must be on the lists below. "ok let me think" and "haan lekin do" contain a
 * yes, but also something else, so they do not count and Genie asks again.
 */

// Read first, because "do" is also Hindi for two: "kar do" is a yes, "do kar do" means "make it two".
const YES_PHRASES = /\b(?:do it|go ahead|place it|place (?:the|my|this) order|order it|order kar ?(?:do|o|dijiye)|kar ?(?:do|dijiye)|mangwa ?(?:do|dijiye|o)|bhej ?do|theek hai|thik hai|ha ji|ji ha)\b|कर दो|कर दीजिए|ठीक है/gi;
const YES = new Set("yes yep yeah yup ya sure confirm confirmed proceed haan han haanji bilkul chalega हाँ हां जी बिल्कुल".split(" "));
const WEAK_YES = new Set(["ok", "okay"]);
const HARMLESS = new Set("i we it this that the my order please pls plz now genie bhai yaar ji hai isko ise ऑर्डर".split(" "));
/** Fine next to a clear yes, but not a yes by themselves: "perfect, go ahead", "yes, I am sure". */
const POLITE = new Set("thanks thank you shukriya perfect great good right correct that's thats is am i'm im".split(" "));

/** `inCart` holds the names in the cart, so "yes, order the masala dosa" is a yes when that is the whole cart. */
export function isExplicitYes(message: string, inCart: string[] = []): boolean {
  if (message.includes("?")) return false;
  let phrases = 0;
  const rest = message.toLowerCase().replace(/’/g, "'").replace(YES_PHRASES, () => (phrases += 1, " "));
  const words = rest.match(/[\p{L}\p{M}'-]+|\d+/gu) ?? [];
  const clear = phrases > 0 || words.some((word) => YES.has(word));
  const names = new Set(inCart.length === 1 ? wordsOf(inCart[0]!) : []);
  return (clear || words.some((word) => WEAK_YES.has(word))) && words.every((word) =>
    YES.has(word) || WEAK_YES.has(word) || HARMLESS.has(word) || (clear && (POLITE.has(word) || wordsOf(word).some((w) => names.has(w)))));
}
