import { redirect } from "next/navigation";
import { getCurrentAppUser } from "../../lib/rbac";
import { listNeonStudentCallCards } from "../../lib/neon-students";
import { listCallAssignments } from "../../lib/student-call-assignments";
import RefreshAssignments from "./refresh-assignments";
import CallDeskClient from "./call-desk-client";
import Link from "next/link";
import { listMyCallSessions, canAccessCallDesk } from "../../lib/attendance-calls";
import { ATTENDANCE_SESSION_TYPE_LABELS } from "../../lib/attendance";

function hasPhone(value) {
  if (typeof value === "string") return value.replace(/\D/g, "").length >= 7;
  if (!value || typeof value !== "object") return false;
  const numbers = [
    value.primaryPhoneNumber,
    ...(Array.isArray(value.additionalPhones) ? value.additionalPhones : [])
  ];
  return numbers.some((number) => String(number || "").replace(/\D/g, "").length >= 7);
}

function hasCallContact(student) {
  return [student?.phone, student?.dadPhone, student?.momPhone].some(hasPhone);
}

export default async function CallDeskPage() {
  const user = await getCurrentAppUser();
  if (!user) redirect("/sign-in?redirect_url=/call-desk");
  if (!(await canAccessCallDesk(user))) redirect("/unauthorized");
  const [sessions, assignments] = await Promise.all([listMyCallSessions(user), listCallAssignments()]);
  const mine = assignments.filter((item) => (item.assignee_user_id === user.clerk_user_id || (user.linked_student_id && item.assignee_student_id === user.linked_student_id)) && item.status === "pending");
  const students = await listNeonStudentCallCards(mine.map((item) => item.student_id));
  const byId = new Map(students.map((student) => [student.id, student]));
  const assignedStudents = mine
    .map((item) => byId.get(item.student_id))
    .filter((student) => student && hasCallContact(student));
  return <><RefreshAssignments /><section className="card"><h1>שיחות למפגשים</h1>
    {sessions.length ? sessions.map(session => <div key={session.id} className="quick-actions">
      <Link className="quick-action-btn quick-action-primary" href={`/call-desk/attendance/${session.id}`}>{session.title || ATTENDANCE_SESSION_TYPE_LABELS[session.session_type] || "מפגש"} · {new Date(session.session_date).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" })}</Link>
      {session.is_locked ? <span>נעול</span> : null}
    </div>) : <p className="muted">אין מפגשים המשויכים אליך לצורך שיחות.</p>}
  </section>{assignedStudents.length ? <CallDeskClient students={assignedStudents} /> : null}</>;
}
