import { listAppUsers, requireSuperAdmin } from "../../../lib/rbac";
import { listTeamStudentCardsForWhatsAppAgent } from "../../../lib/neon-students";
import { createTeamWhatsAppAgentFromStudentAction } from "../actions";
import { AdminPageHeader } from "../admin-ui";
import UserManagementClient from "../user-management-client";

export default async function AdminUsersPage() {
  await requireSuperAdmin();
  const [users, teamStudents] = await Promise.all([
    listAppUsers(),
    listTeamStudentCardsForWhatsAppAgent()
  ]);

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <AdminPageHeader
        title="משתמשים וסוכנים"
        description="חיפוש מהיר בכל המשתמשים, צפייה בסיכום הרשאות, וכניסה לעמוד ההגדרות המלא של כל משתמש."
      />
      <UserManagementClient
        users={users}
        teamStudents={teamStudents}
        onCreateTeamWhatsAppAgent={createTeamWhatsAppAgentFromStudentAction}
      />
    </div>
  );
}
