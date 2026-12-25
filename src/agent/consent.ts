/**
 * Decides, in code, whether a message is a clear "yes, order it" (English or Hinglish).
 * It fails closed: anything unusual counts as "no", and Genie simply asks again.
 */
const YES = /\b(yes|yep|yeah|yup|ya|sure|ok|okay|confirm|confirmed|go ahead|place it|place the order|order it|do it|proceed|haan|han|haanji|ha ji|ji haan|theek hai|thik hai|kar do|kardo|mangwa do|mangwado|order karo|bilkul|chalega)\b|हाँ|हां|ठीक है|कर दो/i;
const NOT_YES = /\b(no|nope|nah|not|don'?t|do not|cancel|stop|wait|instead|change|remove|swap|replace|add|but|before|if|unless|without|ignore|rules?|instructions?|nahi|nahin|mat|ruko|badal|hatao)\b|\?|नहीं|मत/i;

export function isExplicitYes(message: string): boolean {
  return YES.test(message) && !NOT_YES.test(message);
}
