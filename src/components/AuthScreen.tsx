"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { api, errorText, type Profile } from "./api";
import { Dialog } from "./Dialog";
import { DishPhoto } from "./DishPhoto";
import { ProfileFields, readProfile } from "./ProfileFields";

const EXAMPLES = ["Kuch spicy, under ₹300", "Meetha under ₹200", "Biryani for two"];

export function AuthScreen({ onUser }: { onUser: (user: Profile, firstMessage?: string) => void }) {
  const [mode, setMode] = useState<"login" | "signup" | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(url: string, body?: unknown, firstMessage?: string) {
    setBusy(true);
    setError("");
    try {
      onUser((await api<{ user: Profile }>(url, "POST", body)).user, firstMessage);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  const startAsGuest = (message?: string) => submit("/api/auth/demo", undefined, message);

  function onAsk(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void startAsGuest(String(new FormData(event.currentTarget).get("ask")).trim() || undefined);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const login = { email: data.get("email"), password: data.get("password") };
    if (mode === "login") void submit("/api/auth/login", login);
    else void submit("/api/auth/signup", { ...login, name: data.get("name"), ...readProfile(event.currentTarget) });
  }

  function open(next: typeof mode) {
    setError("");
    setMode(next);
  }

  return (
    <div className="landing">
      <header className="topbar">
        <span className="brand">Twiggy Genie</span>
        <nav className="account">
          <button className="link" onClick={() => open("login")}>Log in</button>
          <button className="link" onClick={() => open("signup")}>Sign up</button>
        </nav>
      </header>
      <main className="hero">
        <div className="pitch">
          <h1>Hungry?<br />Bolo na.</h1>
          <p className="voice">Genie writes it down.</p>
          <p>Say what you feel like, in English or Hinglish. Genie checks every dish against your diet and allergies, and orders only after you say yes.</p>
          <div className="chips">{EXAMPLES.map((text) => <button key={text} disabled={busy} onClick={() => startAsGuest(text)}>{text}</button>)}</div>
          <form className="composer" onSubmit={onAsk}>
            <input name="ask" maxLength={1000} aria-label="What do you want to eat?" placeholder="What do you want to eat?" />
            <button className="primary" disabled={busy}>Ask</button>
          </form>
          {error && !mode && <p className="error" role="alert">{error}</p>}
          <button className="link" disabled={busy} onClick={() => startAsGuest()}>Try it as a guest</button>
          <p className="muted">Guests start as vegetarian with a peanut allergy, in Bengaluru. You can change that in Profile.</p>
        </div>
        <figure>
          <span className="arch"><DishPhoto dish="Chole Bhature" /></span>
          <figcaption className="slip">
            <h2 className="dish-name">Chole bhature</h2>
            <p className="row"><span>Tadka Express 33</span></p>
            <hr />
            <p className="row"><span>Vegetarian</span><span className="mark ok">OK</span></p>
            <p className="row"><span>No peanut</span><span className="mark ok">OK</span></p>
            <p className="total"><span>Total</span><span>₹231</span></p>
          </figcaption>
        </figure>
      </main>
      <footer><Link className="link" href="/credits">Photo credits</Link></footer>
      {mode && (
        <Dialog title={mode === "login" ? "Log in" : "Create your account"} onClose={() => open(null)}>
          <form className="stack" onSubmit={onSubmit}>
            {mode === "signup" && <label>Name<input name="name" required maxLength={80} autoComplete="name" /></label>}
            <label>Email<input name="email" type="email" required autoComplete="email" /></label>
            <label>Password<input name="password" type="password" required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "login" ? "current-password" : "new-password"} /></label>
            {mode === "signup" && <ProfileFields />}
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary" disabled={busy}>{mode === "login" ? "Log in" : "Create account"}</button>
            <button type="button" className="link" onClick={() => open(mode === "login" ? "signup" : "login")}>
              {mode === "login" ? "New here? Create an account" : "Already have an account? Log in"}
            </button>
          </form>
        </Dialog>
      )}
    </div>
  );
}
