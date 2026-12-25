export type ReplyLanguage = "English" | "Hinglish (Hindi in Latin letters)" | "Hindi";

// Only words that are not also English, so "main course" stays English.
const HINGLISH = /\b(hai|hain|haan|kya|kuch|khana|khaana|chahiye|mujhe|mera|mere|bhai|yaar|karo|kardo|kar do|nahi|nahin|andar|wala|wali|teekha|jaldi|aur|accha|theek|mangwa\w*|bhej\w*|batao|dikhao|kitna|kitne)\b/i;

/** Decided in code because the model kept answering English in Hinglish. A short "yes" keeps the earlier language. */
export function replyLanguage(userMessages: string[]): ReplyLanguage {
  for (const text of userMessages.toReversed()) {
    if (/[\u0900-\u097F]/.test(text)) return "Hindi";
    if (HINGLISH.test(text)) return "Hinglish (Hindi in Latin letters)";
    if (text.trim().split(/\s+/).length > 2) return "English";
  }
  return "English";
}
