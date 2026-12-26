import { useCallback, useSyncExternalStore } from "react";

const VIEWS = ["genie", "menu", "orders", "cart"] as const;
export type View = (typeof VIEWS)[number];

const read = (): View => VIEWS.find((view) => location.hash === `#${view}`) ?? "genie";
function subscribe(onChange: () => void) {
  addEventListener("hashchange", onChange);
  return () => removeEventListener("hashchange", onChange);
}

/** The open page, kept in the address, so the back button and shared links work. */
export function useView(): [View, (view: View) => void] {
  const view = useSyncExternalStore(subscribe, read, () => "genie" as const);
  return [view, useCallback((next: View) => { location.hash = next; }, [])];
}
