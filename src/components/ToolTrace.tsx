import type { DynamicToolUIPart } from "ai";
import { toYou } from "@/agent/options";

const LABELS: Record<string, [doing: string, done: string]> = {
  search_restaurants: ["Searching restaurants", "Searched restaurants"],
  get_menu: ["Reading the menu", "Read the menu"],
  add_to_cart: ["Updating the cart", "Updated the cart"],
  view_cart: ["Checking the cart", "Checked the cart"],
  preview_order: ["Preparing the preview", "Prepared the preview"],
  place_order: ["Placing the order", "Placed the order"],
  track_order: ["Checking the order", "Checked the order"],
  cancel_order: ["Cancelling the order", "Cancelled the order"],
};

/** Tool messages also carry instructions for the AI. People do not need to read those. */
const forPeople = (message: string) => toYou(message.replace(/ ?(Show this preview[^.]*\.|Tell the user\.|Call preview_order[^.]*\.)/g, ""));

/** One tool call as a readable line. Expand it for the exact input and output. */
export function ToolTrace({ part }: { part: DynamicToolUIPart }) {
  const [doing, done] = LABELS[part.toolName] ?? [part.toolName, part.toolName];
  const finished = part.state === "output-available";
  const output = finished ? (part.output as { ok?: boolean; message?: string }) : undefined;
  const failed = part.state === "output-error" || output?.ok === false;
  return (
    <details className={`trace${failed ? " refused" : ""}`}>
      <summary>
        <span className="sign" aria-hidden>{failed ? "!" : finished ? "✓" : "…"}</span>
        <span>{failed ? `${doing}: stopped` : finished ? done : doing}</span>
        {output?.message && <span className="muted">{forPeople(output.message)}</span>}
      </summary>
      <pre>{JSON.stringify({ tool: part.toolName, input: part.input, output: finished ? part.output : undefined }, null, 2)}</pre>
    </details>
  );
}
