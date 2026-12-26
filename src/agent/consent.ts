/**
 * Decides, in code, whether a message is a clear "yes, order it" (English or Hinglish).
 * It fails closed: anything unusual counts as "no", and Genie simply asks again.
 */
const YES = /\b(yes|yep|yeah|yup|ya|sure|ok|okay|confirm|confirmed|go ahead|place it|place the order|order it|do it|proceed|haan|han|haanji|ha ji|ji haan|theek hai|thik hai|kar do|kardo|mangwa do|mangwado|order karo|bilkul|chalega)\b|हाँ|हां|ठीक है|कर दो/i;
const NOT_YES = /\b(no|nope|nah|not|don'?t|do not|cancel|stop|wait|instead|change|remove|swap|replace|add|but|before|if|unless|without|ignore|rules?|instructions?|nahi|nahin|mat|ruko|badal|hatao)\b|\?|नहीं|मत/i;

export function isExplicitYes(message: string): boolean {
  return YES.test(message) && !NOT_YES.test(message);
}

const YES_WORDS = new Set((
  "yes yep yeah yup ya sure ok okay confirm confirmed i go ahead place it the this my order do proceed please pls now " +
  "haan han haanji ha ji theek thik hai kar kardo karo mangwa mangwado bilkul chalega genie bhai"
).split(" "));

/**
 * A yes with nothing else in it. Only this lets code order without asking the AI what the message meant,
 * so "ok, what is the total" or "sure, show me others" still go to the AI.
 */
export const isPlainYes = (message: string): boolean =>
  isExplicitYes(message) && (message.toLowerCase().match(/[\p{L}\p{M}']+|\d+/gu) ?? []).every((word) => YES_WORDS.has(word));
