"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type DynamicToolUIPart } from "ai";
import { Fragment, useEffect, useRef, useState } from "react";
import type { GenieMessage } from "@/agent/genie";
import type { RestaurantMatch } from "@/commerce/catalogue";
import { BACKUP } from "@/agent/backup/name";
import { offersFrom, otherOptions, swapText, type Offer } from "@/agent/options";
import { api, type OrderView, type Profile } from "./api";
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

/** The dishes Genie offered next to the one it picked. Each becomes a button. */
function optionsIn(message: GenieMessage | undefined): Offer[] {
  const parts = toolParts(message).filter((part) => part.state === "output-available");
  const search = parts.findLast((part) => part.toolName === "search_restaurants")?.output as { restaurants?: RestaurantMatch[] } | undefined;
  const added = parts.findLast((part) => part.toolName === "add_to_cart")?.input as { dish_id?: string } | undefined;
  return otherOptions(offersFrom(search?.restaurants), added?.dish_id).filter((offer) => text(message).includes(offer.name));
}

/** Bold is the only formatting Genie needs. Everything else stays plain text, so nothing can inject HTML. */
function Rich({ children }: { children: string }) {
  return <p>{children.split(/\*\*(.+?)\*\*/g).map((s, i) => (i % 2 ? <b key={i}>{s}</b> : <Fragment key={i}>{s}</Fragment>))}</p>;
}

export function Chat({ user, onCartChange }: { user: Profile; onCartChange: () => void }) {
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

  useEffect(() => {
    api<{ messages: GenieMessage[] }>("/api/chat").then((r) => setMessages(r.messages), () => {});
  }, [setMessages]);

  // Refresh the cart as each tool finishes, so the panel stays live while Genie is still talking.
  const finishedTools = toolParts(last).filter((part) => part.state === "output-available").length;
  useEffect(() => {
    if (finishedTools) onCartChange();
  }, [finishedTools, last?.id, onCartChange]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, status]);

  const suggestions = [
    "Something spicy under ₹300 in 30 minutes",
    user.diet === "nonveg" ? "Biryani for two" : "A light lunch, not spicy",
    "Kuch meetha chahiye, 200 ke andar",
  ];

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="messages">
        {messages.length === 0 && (
          <div className="welcome">
            <h1>What are you in the mood for, {user.name.split(" ")[0]}?</h1>
            <div className="suggestions">{suggestions.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
          </div>
        )}
        {messages.map((message) => (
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
            {message.metadata?.models?.includes(BACKUP) && <p className="note">The AI is busy or has reached its daily limit, so Genie answered with simple rules. All safety checks still apply.</p>}
          </article>
        ))}
        {busy && <p className="thinking" role="status">Genie is on it…</p>}
        {!busy && awaitsConfirmation(last) && (
          <div className="confirm">
            <button className="primary" onClick={() => send("Yes, place the order")}>Yes, place the order</button>
            {optionsIn(last).map((offer) => (
              <button key={offer.dish_id} className="ghost" onClick={() => send(swapText(offer))}>{offer.name} instead, ₹{offer.price}</button>
            ))}
            <button className="ghost" onClick={() => field.current?.focus()}>Change something</button>
          </div>
        )}
        {error && <p className="error" role="alert">{readable(error)}</p>}
        <div ref={bottom} />
      </div>
      {voice.error && <p className="error" role="alert">{voice.error}</p>}
      <form className="composer" onSubmit={(event) => { event.preventDefault(); send(input); }}>
        <input ref={field} value={input} maxLength={1000} onChange={(e) => setInput(e.target.value)} aria-label="Message Genie"
          placeholder={voice.listening ? "Listening…" : "Ask for food, change the cart, or track an order"} />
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
