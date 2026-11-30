"use client";
import { useEffect, useTransition } from "react";
import { startVisiblePolling } from "../../lib/visible-polling.js";
import { useRouter } from "next/navigation";

export default function RefreshAssignments() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    return startVisiblePolling(() => router.refresh(), { intervalMs: 60000 });
  }, [router]);
  return <button type="button" disabled={pending} onClick={() => startTransition(() => router.refresh())}>{pending ? "מרענן…" : "רענן שיוכים למפגשים"}</button>;
}
