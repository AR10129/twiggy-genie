"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { DishPhoto } from "./DishPhoto";
import { api, errorText, type Profile } from "./api";
import { ProfileFields, readProfile } from "./ProfileFields";

const SHOWCASE = ["Butter Chicken", "Masala Dosa", "Veg Thali", "Hyderabadi Chicken Biryani", "Pav Bhaji", "Gulab Jamun"];

export function AuthScreen({ onUser }: { onUser: (user: Profile) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(url: string, body?: unknown) {
    setBusy(true);
    setError("");
    try {
      onUser((await api<{ user: Profile }>(url, "POST", body)).user);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const login = { email: data.get("email"), password: data.get("password") };
    if (mode === "login") void submit("/api/auth/login", login);
    else void submit("/api/auth/signup", { ...login, name: data.get("name"), ...readProfile(event.currentTarget) });
  }

  return (
    <main className="auth">
      <section className="pitch">
        <span className="brand">Twiggy <b>Genie</b></span>
        <h1>Say what you feel like eating.</h1>
        <p className="sample">“Something spicy under ₹300 in 30 minutes, no peanuts, I’m vegetarian.”</p>
        <p>Genie finds it, checks it against your diet and allergies, and orders only after you say yes.</p>
        <button className="primary" disabled={busy} onClick={() => submit("/api/auth/demo")}>Try it as a guest</button>
        <ul className="showcase">{SHOWCASE.map((dish) => <li key={dish}><DishPhoto dish={dish} /><span>{dish}</span></li>)}</ul>
        <Link className="link" href="/credits">Photo credits</Link>
      </section>
      <form className="card" onSubmit={onSubmit}>
        <h2>{mode === "login" ? "Log in" : "Create your account"}</h2>
        {mode === "signup" && <label>Name<input name="name" required maxLength={80} autoComplete="name" /></label>}
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password<input name="password" type="password" required minLength={mode === "signup" ? 8 : 1} autoComplete={mode === "login" ? "current-password" : "new-password"} /></label>
        {mode === "signup" && <ProfileFields />}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{mode === "login" ? "Log in" : "Create account"}</button>
        <button type="button" className="link" onClick={() => { setMode(mode === "login" ? "signup" : "login"); setError(""); }}>
          {mode === "login" ? "New here? Create an account" : "Already have an account? Log in"}
        </button>
      </form>
    </main>
  );
}
