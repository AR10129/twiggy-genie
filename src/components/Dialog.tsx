"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** Native modal dialog: focus trapping and Escape come from the browser. */
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title}>
      <div className="dialog-head"><h2>{title}</h2><button className="ghost" onClick={onClose}>Close</button></div>
      {children}
    </dialog>
  );
}
