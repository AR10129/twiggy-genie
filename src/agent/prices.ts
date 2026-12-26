/** USD per million tokens [input, output], from the providers' price pages, December 2026. */
export const PRICES: Record<string, [number, number]> = {
  "gemini-3.5-flash-lite": [0.3, 2.5], "gemini-3.8-flash": [0.75, 3.75], "gemini-4-hydrogen": [1.5, 7.5], backup: [0, 0],
};
/** A model we have no price for counts as an expensive one, so the daily cap errs on the safe side. */
const UNKNOWN: [number, number] = [1.5, 7.5];

export function costOf(model: string, inputTokens: number, outputTokens: number): number {
  const [input, output] = PRICES[model] ?? UNKNOWN;
  return (inputTokens * input + outputTokens * output) / 1e6;
}
