import DuplicateMeetingPanel from "./duplicate-meeting-panel";
import { israelDate } from "../../lib/attendance-presence-policy.mjs";
import { duplicateAttendanceSessionAction } from "./actions";
import DuplicateMeetingSubmit from "./duplicate-meeting-submit";

export default function DuplicateMeetingForm({ session }) {
  return <DuplicateMeetingPanel>
    <form action={duplicateAttendanceSessionAction} className="grid" style={{ marginTop: 12 }}>
      <input type="hidden" name="sourceSessionId" value={session.id} />
      <label>שם המפגש החדש<input name="title" defaultValue={`${session.displayTitle || session.title || session.sessionTypeLabel || "מפגש"} - חדש`} required /></label>
      <label>תאריך המפגש החדש<input name="sessionDate" type="date" defaultValue={israelDate()} required /></label>
      <p className="muted">הגדרות ההודעות, WhatsApp, קבצים שמורים, סטטוסים ורשימת התלמידים יועתקו למפגש חדש.</p>
      <DuplicateMeetingSubmit />
    </form>
  </DuplicateMeetingPanel>;
}
