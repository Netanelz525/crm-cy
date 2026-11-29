"use client";

import { useId, useState } from "react";

export default function DuplicateMeetingPanel({ children }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <section className="card">
    <button
      type="button"
      className="quick-action-btn quick-action-outline"
      aria-expanded={open}
      aria-controls={id}
      onClick={() => setOpen((value) => !value)}
    >
      {open ? "סגור שכפול מפגש" : "שכפל מפגש זה"}
    </button>
    <div id={id} hidden={!open}>{children}</div>
  </section>;
}
