"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type DynamicToolUIPart } from "ai";
import { Fragment, useEffect, useRef, useState, type RefObject } from "react";
import type { GenieMessage } from "@/agent/genie";
import type { RestaurantMatch } from "@/commerce/catalogue";
import { BACKUP } from "@/agent/backup/name";
import { offersFrom, offersNamed, swapText, type Offer } from "@/agent/options";
import { api, type OrderView, type Profile } from "./api";
import { DishCards } from "./DishCards";
import { DishPhoto } from "./DishPhoto";
import { OrderTracker } from "./OrderTracker";
import { ToolTrace } from "./ToolTrace";
import { useVoice } from "./useVoice";

const transport = new DefaultChatTransport<GenieMessage>({
  api: "/api/chat",
  prepareSendMessagesRequest: ({ messages }) => ({
    body: { text: messages.at(-1)?.parts.map((p) => (p.type === "text" ? p.text : "")).join("") },
  }),
});

const toolParts = (message: GenieMessage | undefined) =>
  (message?.parts.filter((part) => part.type === "dynamic-tool") ?? []) as DynamicToolUIPart[];
const outputOf = (part: DynamicToolUIPart) =>
  (part.state === "output-available" ? part.output : {}) as { ok?: boolean; error_code?: string; order?: OrderView };
const text = (message: GenieMessage | undefined) =>
  message?.parts.map((p) => (p.type === "text" ? p.text : "")).join("\n").trim() ?? "";

/** True when Genie's last message is waiting for a yes. */
function awaitsConfirmation(message: GenieMessage | undefined): boolean {
  const last = toolParts(message).at(-1);
  if (!last || message?.role !== "assistant") return false;
  const output = outputOf(last);
  return (last.toolName === "preview_order" && output.ok === true) || output.error_code === "SECOND_CONFIRMATION_REQUIRED";
}

/** The dishes this message names, and the one it put in the cart. */
function dishesIn(message: GenieMessage): { offers: Offer[]; pickedId?: string } {
  const parts = toolParts(message).filter((part) => part.state === "output-available");
  const search = parts.findLast((part) => part.toolName === "search_restaurants")?.output as { restaurants?: RestaurantMatch[]; alternatives?: RestaurantMatch[] } | undefined;
  const added = parts.findLast((part) => part.toolName === "add_to_cart" && outputOf(part).ok && (part.input as { quantity?: number }).quantity !== 0)?.input as { dish_id?: string } | undefined;
  const offers = offersNamed(text(message), offersFrom(search?.alternatives?.length ? search.alternatives : search?.restaurants));
  return { offers: offers.slice(0, 3), pickedId: added?.dish_id };
}

/** Ideas for the first message. Each photo is of a dish the user's diet allows. */
function cravings(diet: Profile["diet"]) {
  const meat = diet === "nonveg";
  return [
    { label: "Biryani", dish: meat ? "Hyderabadi Chicken Biryani" : "Veg Dum Biryani" },
    { label: "Dosa", dish: "Masala Dosa" },
    { label: "Street food", dish: "Pani Puri" },
    { label: "North Indian", dish: meat ? "Butter Chicken" : "Kadai Paneer" },
    { label: "Chinese", dish: "Veg Hakka Noodles" },
    { label: "Desserts", dish: "Gulab Jamun" },
  ];
}

/** Dishes for this hour and weather. Until they load, or if they cannot, the usual ideas are shown. */
function useSuggestions(user: Profile) {
  const [now, setNow] = useState<{ text: string; dishes: string[] } | "loading" | null>("loading");
  useEffect(() => {
    let current = true;
    api<{ text: string; dishes: string[] }>("/api/suggestions").then((r) => { if (current) setNow(r.dishes.length ? r : null); }, () => { if (current) setNow(null); });
    return () => { current = false; };
  }, [user]);
  return now;
}

const POSITIONS = ["first", "second", "third"];
/** Short replies are set in Genie's own handwriting-like serif. Lists and previews stay easy to scan. */
const isShort = (value: string) => value.length < 170 && !value.includes("\n");

/** Bold is the only formatting Genie needs. Everything else stays plain text, so nothing can inject HTML. */
function Rich({ children }: { children: string }) {
  return <p className={isShort(children) ? "voice" : undefined}>{children.replace(/^- /gm, "• ").split(/\*\*(.+?)\*\*/g).map((s, i) => (i % 2 ? <b key={i}>{s}</b> : <Fragment key={i}>{s}</Fragment>))}</p>;
}

export type ChatState = "idle" | "busy" | "waiting";

interface Props {
  user: Profile;
  hidden: boolean;
  /** Typed before logging in, and sent once the guest account exists. */
  firstMessage?: string;
  /** Lets the order slip speak through the chat. */
  sendRef: RefObject<(message: string) => void>;
  onState: (state: ChatState) => void;
  onCartChange: () => void;
}

export function Chat({ user, hidden, firstMessage, sendRef, onState, onCartChange }: Props) {
  const [input, setInput] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const { messages, setMessages, sendMessage, status, error, clearError } = useChat<GenieMessage>({
    transport,
    onFinish: ({ message }) => voice.speak(text(message)),
  });
  const busy = status === "submitted" || status === "streaming";
  const last = messages.at(-1);

  function send(value: string) {
    if (!value.trim() || busy) return;
    clearError();
    void sendMessage({ text: value.trim() });
    setInput("");
  }
  const voice = useVoice(send);

  const state: ChatState = busy ? "busy" : awaitsConfirmation(last) ? "waiting" : "idle";
  useEffect(() => { sendRef.current = send; });
  useEffect(() => onState(state), [state, onState]);

  const unsent = useRef(firstMessage);
  useEffect(() => {
    let current = true;
    api<{ messages: GenieMessage[] }>("/api/chat").then((r) => {
      if (!current) return;
      setMessages(r.messages);
      if (unsent.current) void sendMessage({ text: unsent.current });
      unsent.current = undefined;
    }, () => {});
    return () => { current = false; };
  }, [setMessages, sendMessage]);

  // Refresh the cart as each tool finishes, so the panel stays live while Genie is still talking.
  const finishedTools = toolParts(last).filter((part) => part.state === "output-available").length;
  useEffect(() => {
    if (finishedTools) onCartChange();
  }, [finishedTools, last?.id, onCartChange]);

  useEffect(() => {
    if (hidden) return;
    if (messages.length) bottom.current?.scrollIntoView({ block: "end" });
    else bottom.current?.parentElement?.scrollTo(0, 0);
  }, [messages, status, hidden]);

  const now = useSuggestions(user);
  const ready = now && now !== "loading";
  const picks = ready ? now.dishes.map((dish) => ({ label: dish, dish })) : [];
  const ideas = [...picks, ...cravings(user.diet).filter(({ dish }) => !picks.some((pick) => pick.dish === dish))].slice(0, 6);
  const suggestions = [
    "What should I eat right now?",
    "Something spicy under ₹300 in 30 minutes",
    "Kuch meetha chahiye, 200 ke andar",
  ];

  return (
    <section className="chat" aria-label="Chat with Genie" hidden={hidden}>
      <div className="messages">
        {messages.length === 0 && (
          <div className="welcome">
            <h1>Hungry?<br />Bolo na.</h1>
            <p className="voice">{ready ? now.text : "Genie writes it down."}</p>
            <div className="chips">{suggestions.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
            <ul className="cravings" style={now === "loading" ? { visibility: "hidden" } : undefined}>
              {ideas.map(({ label, dish }) => (
                <li key={label}><button onClick={() => send(`Show me ${label.toLowerCase()}`)}><span className="arch"><DishPhoto dish={dish} /></span>{label}</button></li>
              ))}
            </ul>
          </div>
        )}
        {messages.map((message) => {
          const { offers, pickedId } = dishesIn(message);
          return (
          <article key={message.id} className={message.role}>
            {message.parts.map((part, i) => {
              if (part.type === "text" && part.text.trim()) return <Rich key={i}>{part.text.trim()}</Rich>;
              if (part.type !== "dynamic-tool") return null;
              const { ok, order } = outputOf(part);
              return (
                <Fragment key={part.toolCallId}>
                  <ToolTrace part={part} />
                  {part.toolName === "place_order" && ok && order && <OrderTracker initial={order} />}
                </Fragment>
              );
            })}
            {offers.length > 0 && <DishCards offers={offers} action={(offer, i) => {
              if (offer.dish_id === pickedId) return <span className="tag">Genie’s pick</span>;
              // Older options no longer apply. A tap sends a sentence that code understands without AI.
              if (message !== last || busy) return null;
              return <button className="ghost" aria-label={`Choose ${offer.name}`} onClick={() => send(pickedId ? swapText(offer) : `The ${POSITIONS[i]} one`)}>Choose this</button>;
            }} />}
            {message.metadata?.models?.includes(BACKUP) && <p className="note">The AI is busy or has reached its daily limit, so Genie answered with simple rules. All safety checks still apply.</p>}
          </article>
          );
        })}
        {busy && <p className="thinking" role="status">Genie is on it…</p>}
        {state === "waiting" && (
          <div className="confirm">
            <button className="primary" onClick={() => send("Yes, place the order")}>Yes, place it</button>
            <button className="ghost" onClick={() => field.current?.focus()}>Change something</button>
          </div>
        )}
        {error && <p className="error" role="alert">{readable(error)}</p>}
        <div ref={bottom} />
      </div>
      {voice.error && <p className="error" role="alert">{voice.error}</p>}
      <form className="composer" onSubmit={(event) => { event.preventDefault(); send(input); }}>
        <input ref={field} value={input} maxLength={1000} onChange={(e) => setInput(e.target.value)} aria-label="Message Genie"
          placeholder={voice.listening ? "Listening…" : "What do you want?"} />
        {voice.supported && <button type="button" className="ghost" aria-pressed={voice.listening} onClick={voice.toggleListening} disabled={busy}>{voice.listening ? "Stop" : "Speak"}</button>}
        <button className="primary" disabled={busy || !input.trim()}>Send</button>
      </form>
      <div className="chat-options">
        <button className="link" aria-pressed={voice.speaking} onClick={voice.toggleSpeaking}>{voice.speaking ? "Mute replies" : "Read replies aloud"}</button>
        {messages.length > 0 && <button className="link" disabled={busy} onClick={() => api("/api/chat", "DELETE").then(() => setMessages([]))}>New chat</button>}
      </div>
    </section>
  );
}

/** API errors arrive as JSON text. */
function readable(error: Error): string {
  try {
    return JSON.parse(error.message).message ?? "Something went wrong.";
  } catch {
    return error.message || "Something went wrong.";
  }
}
