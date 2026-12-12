"use client";

import { useEffect, useState } from "react";

/** toast("…") from anywhere; <Toaster/> (root layout) shows it for 3.6 s. */
const EVT = "hookengine:toast";

export function toast(msg: string): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent<string>(EVT, { detail: msg }));
}

export function Toaster() {
  const [msg, setMsg] = useState("");
  const [on, setOn] = useState(false);
  useEffect(() => {
    let t = 0;
    const show = (e: Event) => {
      setMsg((e as CustomEvent<string>).detail);
      setOn(true);
      window.clearTimeout(t);
      t = window.setTimeout(() => setOn(false), 3600);
    };
    window.addEventListener(EVT, show);
    return () => {
      window.removeEventListener(EVT, show);
      window.clearTimeout(t);
    };
  }, []);
  return (
    <div className={`toast${on ? " on" : ""}`} role="status" aria-live="polite">
      {msg}
    </div>
  );
}
