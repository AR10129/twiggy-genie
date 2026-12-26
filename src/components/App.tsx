"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, type CartState, type Profile } from "./api";
import { AuthScreen } from "./AuthScreen";
import { CartPanel } from "./CartPanel";
import { Chat, type ChatState } from "./Chat";
import { ConnectDialog } from "./ConnectDialog";
import { MenuView } from "./MenuView";
import { OrdersView } from "./OrdersView";
import { ProfileDialog } from "./ProfileDialog";
import { useView } from "./useView";

export function App() {
  const [user, setUser] = useState<Profile | null>();
  const [slip, setSlip] = useState<CartState | null>(null);
  const [dialog, setDialog] = useState<"profile" | "connect" | null>(null);
  const [chatState, setChatState] = useState<ChatState>("idle");
  /** True when the cart was changed by hand after Genie's preview, so the old yes no longer fits. */
  const [edited, setEdited] = useState(false);
  const [firstMessage, setFirstMessage] = useState<string>();
  const [view, go] = useView();
  const sendToGenie = useRef<(message: string) => void>(() => {});

  useEffect(() => {
    api<{ user: Profile }>("/api/me").then((r) => setUser(r.user), () => setUser(null));
  }, []);

  const onChatState = useCallback((state: ChatState) => {
    setChatState(state);
    setEdited(false);
  }, []);
  const editSlip = useCallback((next: CartState) => {
    setSlip(next);
    setEdited(true);
  }, []);
  const refreshCart = useCallback(() => {
    api<CartState>("/api/cart").then(setSlip, () => {});
  }, []);
  // The user is a dependency because a changed diet or allergy changes the checks on the slip.
  useEffect(() => {
    if (user) refreshCart();
  }, [user, refreshCart]);

  if (user === undefined) return <div className="splash" aria-busy="true">Twiggy Genie</div>;
  if (user === null) return <AuthScreen onUser={(next, message) => { setFirstMessage(message); setUser(next); }} />;

  async function logOut() {
    await api("/api/auth/logout", "POST");
    setSlip(null);
    setUser(null);
    go("genie");
  }

  function ask(message: string) {
    go("genie");
    sendToGenie.current(message);
  }

  const dishes = slip?.cart.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const tab = (name: typeof view, label: string) =>
    <button className="tab" aria-current={view === name ? "page" : undefined} onClick={() => go(name)}>{label}</button>;

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">Twiggy Genie</span>
        <nav className="tabs" aria-label="Pages">
          {tab("genie", "Genie")}
          {tab("menu", "Menu")}
          {tab("orders", "Orders")}
          <span className="only-phone">{tab("cart", `Cart(${dishes})`)}</span>
        </nav>
        <nav className="account" aria-label="Account">
          <button className="link" onClick={() => setDialog("connect")}>Connect AI</button>
          <button className="link" onClick={() => setDialog("profile")}>Profile</button>
          <button className="link" onClick={logOut}>Log out</button>
        </nav>
      </header>
      <main className="columns" data-view={view}>
        {/* The chat stays mounted, so Genie keeps working while you look at the menu. */}
        <Chat user={user} hidden={view === "menu" || view === "orders"} firstMessage={firstMessage} sendRef={sendToGenie} onState={onChatState} onCartChange={refreshCart} />
        {view === "menu" && <MenuView key={JSON.stringify(user)} slip={slip} onSlip={editSlip} />}
        {view === "orders" && <OrdersView slip={slip} onSlip={editSlip} onReordered={() => go("cart")} />}
        <CartPanel slip={slip} user={user} chatState={edited && chatState === "waiting" ? "idle" : chatState} onSlip={editSlip} onAsk={ask} onEditProfile={() => setDialog("profile")} />
      </main>
      {dialog === "profile" && <ProfileDialog user={user} onClose={() => setDialog(null)} onSaved={setUser} />}
      {dialog === "connect" && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
