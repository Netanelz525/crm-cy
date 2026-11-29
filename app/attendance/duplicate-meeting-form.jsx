import Link from "next/link";
import { israelDate } from "../../lib/attendance-presence-policy.mjs";
import { duplicateAttendanceSessionAction } from "./actions";
import DuplicateMeetingSubmit from "./duplicate-meeting-submit";

export default function DuplicateMeetingForm({ session, expanded = false }) {
  if (!expanded) return <Link
    className="quick-action-btn quick-action-outline"
    href={`/attendance/${encodeURIComponent(session.id)}/duplicate`}
    prefetch={false}
  >שכפל מפגש זה</Link>;
  return <section className="card">
    <form action={duplicateAttendanceSessionAction} className="grid" style={{ marginTop: 12 }}>
      <input type="hidden" name="sourceSessionId" value={session.id} />
      <label>שם המפגש החדש<input name="title" defaultValue={`${session.displayTitle || session.title || session.sessionTypeLabel || "מפגש"} - חדש`} required /></label>
      <label>תאריך המפגש החדש<input name="sessionDate" type="date" defaultValue={israelDate()} required /></label>
      <p className="muted">הגדרות ההודעות, WhatsApp, קבצים שמורים, סטטוסים ורשימת התלמידים יועתקו למפגש חדש.</p>
      <DuplicateMeetingSubmit />
    </form>
  </section>;
}
