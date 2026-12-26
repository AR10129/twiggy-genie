"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import type { Offer } from "@/agent/options";
import type { GroupInvite, GroupView } from "@/commerce/groups";
import { api, ApiError, errorText, type OrderView } from "./api";
import { DishCards } from "./DishCards";
import { DishPhoto } from "./DishPhoto";
import { GroupSlip } from "./GroupSlip";
import { OrderTracker } from "./OrderTracker";
import { EatingFields, readEating } from "./ProfileFields";

interface GroupState {
  group: GroupInvite | GroupView;
  order: OrderView | null;
  /** The account in this browser, if any. */
  name: string | null;
}

const POLL_MS = 3_000;
const isOver = (state: GroupState | null) =>
  Boolean(state?.group.closed && (!state.order || state.order.status === "DELIVERED" || state.order.status === "CANCELLED"));

/** A shared order. Friends need no account, and the page keeps itself up to date while people add dishes. */
export function GroupPage({ id }: { id: string }) {
  const url = `/api/groups/${id}`;
  const [state, setState] = useState<GroupState | null>(null);
  const [menu, setMenu] = useState<{ offers: Offer[]; hidden: number } | null>(null);
  const [view, setView] = useState<"menu" | "cart">("menu");
  const [error, setError] = useState("");
  const [missing, setMissing] = useState("");

  const refresh = useCallback(async () => {
    try {
      setState(await api<GroupState>(url));
    } catch (e) {
      // A dropped connection fixes itself on the next poll. A wrong link does not.
      if (e instanceof ApiError && e.code === "GROUP_NOT_FOUND") setMissing(e.message);
    }
  }, [url]);

  const group = state?.group;
  const joined = group?.joined ? group : null;
  const over = isOver(state);
  useEffect(() => {
    void refresh();
    if (over) return;
    const timer = setInterval(() => { if (!document.hidden) void refresh(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [refresh, over]);

  const canEdit = Boolean(joined && !joined.closed);
  useEffect(() => {
    if (canEdit) api<{ offers: Offer[]; hidden: number }>(`${url}/menu`).then(setMenu, (e) => setError(errorText(e)));
  }, [canEdit, url]);

  /** Every change answers with the new group, so the page does not wait for the next poll. */
  async function change(path: string, method: string, body?: unknown): Promise<void> {
    try {
      const { group } = await api<{ group: GroupView }>(url + path, method, body);
      setState((now) => ({ name: now?.name ?? null, order: now?.order ?? null, group }));
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }

  if (missing) return <main className="credits"><h1>Wrong link?</h1><p>{missing}</p><Link className="primary button" href="/">Go to Twiggy Genie</Link></main>;
  if (!group) return <div className="splash" aria-busy="true">Twiggy Genie</div>;
  if (!group.joined) return <Invite group={group} name={state!.name} error={error} onJoin={(profile) => change("/join", "POST", profile ?? {})} />;

  const mine = new Map(group.people.find((person) => person.is_you)!.items.map((item) => [item.dish_id, item.quantity]));
  const setDish = (dish_id: string, quantity: number) => change("/dishes", "POST", { dish_id, quantity });
  const dishes = group.people.reduce((sum, person) => sum + person.items.reduce((n, item) => n + item.quantity, 0), 0);
  const tab = (name: typeof view, label: string) =>
    <button className="tab" aria-current={view === name ? "page" : undefined} onClick={() => setView(name)}>{label}</button>;

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">Twiggy Genie</span>
        <nav className="tabs only-phone" aria-label="Pages">{tab("menu", group.closed ? "Order" : "Menu")}{tab("cart", `Everyone(${dishes})`)}</nav>
        <nav className="account"><Link className="link" href="/">{group.is_host ? "Back to Genie" : "Order with Genie"}</Link></nav>
      </header>
      <main className="columns" data-view={view}>
        <section className="page" aria-label="Group order">
          <h1>{group.is_host ? "Order together" : `${group.host}’s order`}</h1>
          {error && <p className="error" role="alert">{error}</p>}
          {group.closed ? (
            state!.order
              ? <OrderTracker key={state!.order.status} initial={state!.order} readOnly={!group.is_host} />
              : <p className="voice">This group order has closed. Links last one day.</p>
          ) : (
            <>
              <p className="voice">{group.restaurant}. Only dishes you can eat.</p>
              {group.is_host && <ShareLink restaurant={group.restaurant} />}
              <p className="muted" role="status">
                {!menu ? "Loading the menu…" : menu.offers.length ? `${menu.offers.length} dishes.` : "Nothing on this menu fits you."}
                {menu && menu.hidden > 0 && ` ${menu.hidden} more left out because they don’t fit your diet or allergies.`}
              </p>
              <DishCards offers={menu?.offers ?? []} action={({ dish_id, name }) => {
                const count = mine.get(dish_id) ?? 0;
                return <button className="ghost" aria-label={`Add ${name}`} onClick={() => setDish(dish_id, count + 1)}>{count ? `Add one more (${count})` : "Add"}</button>;
              }} />
            </>
          )}
        </section>
        <GroupSlip url={url} group={group} onQuantity={setDish} onRemove={(member) => change(`/members/${member}`, "DELETE")} onOrdered={() => { setView("menu"); void refresh(); }} />
      </main>
    </div>
  );
}

/** What a friend sees first. Their answers decide which dishes they are shown. */
function Invite({ group, name, error, onJoin }: { group: GroupInvite; name: string | null; error: string; onJoin: (profile?: unknown) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    await onJoin(name === null ? { name: new FormData(form).get("name"), ...readEating(form) } : undefined);
    setBusy(false);
  }
  return (
    <div className="landing">
      <header className="topbar"><span className="brand">Twiggy Genie</span></header>
      <main className="hero invite">
        <div className="pitch">
          <h1>Kya loge?</h1>
          <p className="voice">{group.host} is ordering from {group.restaurant}.</p>
          {group.closed ? <p>This group order has closed. Ask {group.host} for a new link.</p> : (
            <form className="stack" onSubmit={join}>
              {name === null ? (
                <>
                  <p>Tell us what you can eat. We check your dishes against it and never show it to the others.</p>
                  <label>Your name<input name="name" required maxLength={40} autoComplete="given-name" /></label>
                  <EatingFields />
                </>
              ) : <p>You’re logged in as {name}. We’ll use the diet and allergies from your profile, and never show them to the others.</p>}
              {error && <p className="error" role="alert">{error}</p>}
              <button className="primary" disabled={busy}>Join the order</button>
            </form>
          )}
        </div>
        <figure><span className="arch"><DishPhoto dish="Pani Puri" /></span></figure>
      </main>
    </div>
  );
}

function ShareLink({ restaurant }: { restaurant: string }) {
  const [note, setNote] = useState("");
  const link = location.origin + location.pathname;
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setNote("Copied. Send it to your friends.");
    } catch {
      setNote("Could not copy. Select the link and copy it yourself.");
    }
  }
  return (
    <div className="share">
      <div className="composer">
        <input readOnly value={link} aria-label="Link for your friends" onFocus={(e) => e.currentTarget.select()} />
        <button className="primary" onClick={copy}>Copy link</button>
      </div>
      {"share" in navigator && <button className="link" onClick={() => navigator.share({ title: "Group order", text: `Add your food, I’m ordering from ${restaurant}.`, url: link }).catch(() => {})}>Share another way</button>}
      <p className="muted" role="status">{note || "Anyone with this link can add dishes until you order. It works for one day."}</p>
    </div>
  );
}
