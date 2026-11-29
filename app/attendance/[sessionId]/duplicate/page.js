import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentAppUser, signInRedirectUrl } from "../../../../lib/rbac";
import { getAttendanceSessionById } from "../../../../lib/attendance";
import DuplicateMeetingForm from "../../duplicate-meeting-form";

export const dynamic = "force-dynamic";

export default async function DuplicateMeetingPage({ params }) {
  const user = await getCurrentAppUser();
  if (!user) redirect(await signInRedirectUrl());
  if (!user.is_team_member && !user.is_manager && !user.is_super_admin) redirect("/unauthorized");
  const { sessionId } = await params;
  const session = await getAttendanceSessionById(sessionId);
  if (!session) notFound();
  return <div style={{ display: "grid", gap: 16, maxWidth: 720, marginInline: "auto" }}>
    <Link href={`/attendance/${encodeURIComponent(session.id)}`}>חזרה למפגש המקורי</Link>
    <h1>שכפול מפגש</h1>
    <p>{session.displayTitle || session.title || session.sessionTypeLabel} · {session.sessionDate}</p>
    <DuplicateMeetingForm session={session} expanded />
  </div>;
}
