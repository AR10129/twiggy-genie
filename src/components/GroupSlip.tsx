"use client";

import { useState } from "react";
import { toYou } from "@/agent/options";
import type { GroupPerson, GroupView } from "@/commerce/groups";
import type { PlaceResult, Preview } from "@/commerce/orders";
import { api, ApiError, errorText } from "./api";
import { STATUS } from "./CartPanel";

interface Props {
  url: string;
  group: GroupView;
  onQuantity: (dishId: string, quantity: number) => Promise<void>;
  onRemove: (memberId: string) => Promise<void>;
  onOrdered: () => void;
}
/** What the host has been shown and can say yes to. */
interface Asked {
  confirmation_id: string;
  total: number;
  reasons: string[];
  /** The first yes was given, and this order needs another. */
  again: boolean;
}

/** One slip for everyone. The host previews it and says yes here, with the same confirmation id a chat order uses. */
export function GroupSlip({ url, group, onQuantity, onRemove, onOrdered }: Props) {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // A friend changed something while the host was reading: the server would refuse this yes, so ask afresh.
  const current = asked && asked.total === group.total ? asked : null;

  async function run(step: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await step();
    } catch (e) {
      setAsked(null);
      setError(errorText(e));
    }
    setBusy(false);
  }
  const review = () => run(async () => {
    const preview = await api<Preview>(`${url}/preview`, "POST");
    setAsked({ confirmation_id: preview.confirmation_id, total: preview.cart.total, reasons: preview.reasons, again: false });
  });
  const place = ({ confirmation_id, total }: Asked) => run(async () => {
    try {
      await api<PlaceResult>("/api/orders", "POST", { confirmation_id });
      setAsked(null);
      onOrdered();
    } catch (e) {
      const second = e instanceof ApiError ? (e.data as Partial<Extract<PlaceResult, { placed: false }>>) : {};
      if (!second.second_confirmation_id) throw e;
      setAsked({ confirmation_id: second.second_confirmation_id, total, reasons: second.reasons ?? [], again: true });
    }
  });

  const steppers = (person: GroupPerson) => person.is_you && !group.closed;
  return (
    <aside className="side">
      <section className="slip" aria-live="polite">
        <h2>Everyone’s order</h2>
        <p className="row"><span>{group.restaurant}</span><span>{group.eta_minutes} min</span></p>
        {group.people.map((person) => (
          <div key={person.member_id} className="person">
            <hr />
            <p className="row">
              <b>{person.is_you ? "You" : person.name}{person.is_host && !person.is_you ? " (host)" : ""}</b>
              {person.items.length > 0 && <span className={`mark ${person.safe ? "ok" : "no"}`}>{person.safe ? "OK" : "Stop"}</span>}
            </p>
            {person.items.length === 0 && <p>{group.closed ? "Nothing this time." : "Still choosing."}</p>}
            {person.items.map((item) => (
              <div key={item.dish_id} className="row">
                <span>{steppers(person) ? "" : `${item.quantity} × `}{item.name}</span>
                {steppers(person) && (
                  <span className="stepper">
                    <button aria-label={`One less ${item.name}`} onClick={() => onQuantity(item.dish_id, item.quantity - 1)}>−</button>
                    {item.quantity}
                    <button aria-label={`One more ${item.name}`} onClick={() => onQuantity(item.dish_id, item.quantity + 1)}>+</button>
                  </span>
                )}
                <span>₹{item.line_total}</span>
              </div>
            ))}
            {!person.safe && <p>{person.is_you ? "A dish here no longer fits you. Take it off." : "A dish no longer fits them. Ask them to change it."}</p>}
            {group.is_host && !person.is_you && !group.closed && (
              <button className="link" onClick={() => { if (window.confirm(`Remove ${person.name} and their dishes from this order?`)) void onRemove(person.member_id); }}>Remove {person.name}</button>
            )}
          </div>
        ))}
        <hr />
        {group.checks.length > 0 && <p><b>Your own rules</b></p>}
        {group.checks.map(({ label, status }) => <p key={label} className="row"><span>{label}</span><span className={`mark ${status}`}>{STATUS[status]}</span></p>)}
        {group.checks.length > 0 && <hr />}
        <p className="total"><span>Total</span><span>₹{group.total}</span></p>
        {error && <p className="error" role="alert">{error}</p>}
        {!group.closed && (group.is_host ? (
          current ? (
            <>
              {current.again && <p><b>Are you sure? This one needs a second yes.</b></p>}
              {current.reasons.map((reason) => <p key={reason}>{toYou(reason)}</p>)}
              <p>Going to {group.delivery_address}.</p>
              <button className="primary" disabled={busy} onClick={() => place(current)}>{current.again ? "Yes, I’m sure" : "Yes, place it"}</button>
              <button className="ghost" disabled={busy} onClick={() => setAsked(null)}>Not yet</button>
            </>
          ) : <button className="primary" disabled={busy || group.total === 0} onClick={review}>Review and order</button>
        ) : <p>{group.host} places the order when everyone is done.</p>)}
      </section>
    </aside>
  );
}
