"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type CartView, type Profile } from "./api";
import { AuthScreen } from "./AuthScreen";
import { CartPanel } from "./CartPanel";
import { Chat } from "./Chat";
import { ConnectDialog } from "./ConnectDialog";
import { ProfileDialog } from "./ProfileDialog";

export function App() {
  const [user, setUser] = useState<Profile | null>();
  const [cart, setCart] = useState<CartView | null>(null);
  const [dialog, setDialog] = useState<"profile" | "connect" | null>(null);

  useEffect(() => {
    api<{ user: Profile }>("/api/me").then((r) => setUser(r.user), () => setUser(null));
  }, []);

  const refreshCart = useCallback(() => {
    api<{ cart: CartView }>("/api/cart").then((r) => setCart(r.cart), () => {});
  }, []);
  useEffect(() => {
    if (user) refreshCart();
  }, [user, refreshCart]);

  if (user === undefined) return <div className="splash" aria-busy="true">Twiggy Genie</div>;
  if (user === null) return <AuthScreen onUser={setUser} />;

  async function logOut() {
    await api("/api/auth/logout", "POST");
    setCart(null);
    setUser(null);
  }

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">Twiggy <b>Genie</b></span>
        <nav>
          <button className="ghost" onClick={() => setDialog("connect")}>Connect AI</button>
          <button className="ghost" onClick={() => setDialog("profile")}>Profile</button>
          <button className="ghost" onClick={logOut}>Log out</button>
        </nav>
      </header>
      <main className="columns">
        <Chat user={user} onCartChange={refreshCart} />
        <CartPanel cart={cart} user={user} onCart={setCart} onEditProfile={() => setDialog("profile")} />
      </main>
      {dialog === "profile" && <ProfileDialog user={user} onClose={() => setDialog(null)} onSaved={setUser} />}
      {dialog === "connect" && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
