"use client";

import { useState, type FormEvent } from "react";
import { api, errorText, type Profile } from "./api";
import { Dialog } from "./Dialog";
import { ProfileFields, readProfile } from "./ProfileFields";

export function ProfileDialog({ user, onClose, onSaved }: { user: Profile; onClose: () => void; onSaved: (user: Profile) => void }) {
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      onSaved((await api<{ user: Profile }>("/api/me", "PUT", readProfile(event.currentTarget))).user);
      onClose();
    } catch (e) {
      setError(errorText(e));
    }
  }

  return (
    <Dialog title="Your food profile" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <ProfileFields user={user} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary">Save profile</button>
      </form>
    </Dialog>
  );
}
