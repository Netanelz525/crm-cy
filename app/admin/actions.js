"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { runMonthlyEmailErrorReportJob } from "../../lib/monthly-email-error-report.js";
import { createApiToken, revokeApiToken } from "../../lib/api-tokens";
import { runStudentEventReminderJob } from "../../lib/event-reminders";
import {
  approveUnknownUser,
  deleteAppUser,
  ensureStaffWhatsAppInviteUser,
  getAppUserByClerkUserId,
  requireSuperAdmin,
  requireTeamUser,
  setAppUserRole,
  setOwnCardEditPermission,
  setUserAgentChannelPreferences,
  setUserPrintColorPermission,
  setUserCallAttendancePermission,
  setUserWeeklyBackupPreferences
} from "../../lib/rbac";
import { getNeonStudentById } from "../../lib/neon-students";
import {
  buildTelegramDeepLink,
  createTelegramLinkCode,
  unlinkTelegramByClerkUserId
} from "../../lib/telegram";
import { runWeeklyBackupJob } from "../../lib/weekly-backup";
import {
  buildWhatsAppDeepLink,
  createWhatsAppLinkCode,
  unlinkWhatsAppByClerkUserId
} from "../../lib/whatsapp";

function clean(v) {
  return String(v || "").trim();
}

export async function approveUserAction(formData) {
  const approver = await requireTeamUser();
  const targetUserId = clean(formData.get("targetUserId"));
  const withEdit = clean(formData.get("withEdit")) === "1";
  if (!targetUserId) return;
  await approveUnknownUser(targetUserId, approver.clerk_user_id, withEdit);
  revalidatePath("/admin");
}

export async function setEditPermissionAction(formData) {
  await requireTeamUser();
  const targetUserId = clean(formData.get("targetUserId"));
  const enabled = clean(formData.get("enabled")) === "1";
  if (!targetUserId) return;
  await setOwnCardEditPermission(targetUserId, enabled);
  revalidatePath("/admin");
}

export async function createApiTokenAction(_prevState, formData) {
  const user = await requireTeamUser();
  const label = clean(formData.get("label"));
  const resource = clean(formData.get("resource")) || "students";
  const access = clean(formData.get("access")) || "read";
  const scopesByAccess = {
    read: [`${resource}:read`],
    write: [`${resource}:read`, `${resource}:write`],
    delete: [`${resource}:read`, `${resource}:delete`],
    full: [`${resource}:read`, `${resource}:write`, `${resource}:delete`],
    backup: ["backup:read"]
  };

  try {
    const result = await createApiToken({
      label,
      scopes: scopesByAccess[access] || [`${resource}:read`],
      createdByUserId: user.clerk_user_id
    });
    revalidatePath("/admin");
    return {
      ok: true,
      token: result.rawToken,
      label: result.label,
      scopes: result.scopes,
      message: "הטוקן נוצר. שמור אותו עכשיו, הוא לא יוצג שוב."
    };
  } catch (error) {
    return {
      ok: false,
      token: "",
      label,
      scopes: [],
      message: error?.message || "יצירת הטוקן נכשלה"
    };
  }
}

export async function revokeApiTokenAction(formData) {
  await requireTeamUser();
  const tokenId = clean(formData.get("tokenId"));
  if (!tokenId) return;
  await revokeApiToken(tokenId);
  revalidatePath("/admin");
}

export async function updateUserRoleAction(formData) {
  const currentUser = await requireSuperAdmin();
  const targetUserId = clean(formData.get("targetUserId"));
  const role = clean(formData.get("role"));
  if (!targetUserId || targetUserId === currentUser.clerk_user_id) {
    if (targetUserId === currentUser.clerk_user_id) throw new Error("אי אפשר לשנות לעצמך את תפקיד הסופר אדמין.");
    return;
  }
  await setAppUserRole(targetUserId, role);
  revalidatePath("/admin");
}

export async function updateUserAgentPreferencesAction(formData) {
  await requireSuperAdmin();
  const targetUserId = clean(formData.get("targetUserId"));
  if (!targetUserId) return;
  await setUserAgentChannelPreferences(targetUserId, {
    preferredAgentChannel: clean(formData.get("preferredAgentChannel")),
    telegramEnabled: clean(formData.get("agentTelegramEnabled")) === "1",
    whatsappEnabled: clean(formData.get("agentWhatsAppEnabled")) === "1"
  });
  revalidatePath("/admin");
}

export async function updateUserPrintColorPermissionAction(formData) {
  await requireSuperAdmin();
  const targetUserId = clean(formData.get("targetUserId"));
  if (!targetUserId) return;
  await setUserPrintColorPermission(targetUserId, clean(formData.get("printColorEnabled")) === "1");
  revalidatePath("/admin");
}

export async function updateUserCallAttendancePermissionAction(formData) {
  await requireSuperAdmin();
  const targetUserId = clean(formData.get("targetUserId"));
  if (!targetUserId) return;
  await setUserCallAttendancePermission(targetUserId, clean(formData.get("callAttendanceEnabled")) === "1");
  revalidatePath("/admin");
}

export async function updateUserWeeklyBackupPreferencesAction(formData) {
  await requireSuperAdmin();
  const targetUserId = clean(formData.get("targetUserId"));
  if (!targetUserId) return;
  await setUserWeeklyBackupPreferences(targetUserId, {
    enabled: clean(formData.get("weeklyBackupEnabled")) === "1",
    delivery: clean(formData.get("weeklyBackupDelivery"))
  });
  revalidatePath("/admin");
}

export async function deleteUserAction(formData) {
  const currentUser = await requireSuperAdmin();
  const targetUserId = clean(formData.get("targetUserId"));
  if (!targetUserId || targetUserId === currentUser.clerk_user_id) {
    if (targetUserId === currentUser.clerk_user_id) throw new Error("אי אפשר למחוק את המשתמש הנוכחי.");
    return;
  }
  await deleteAppUser(targetUserId);
  revalidatePath("/admin");
}

export async function generateUserTelegramLinkCodeAction(targetUserId) {
  await requireSuperAdmin();
  const user = await getAppUserByClerkUserId(targetUserId);
  if (!user) throw new Error("המשתמש לא נמצא.");
  const code = await createTelegramLinkCode(user.clerk_user_id, 15);
  return {
    ok: true,
    code: code.code,
    expiresAt: code.expiresAt,
    deepLink: buildTelegramDeepLink(code.code)
  };
}

export async function generateUserWhatsAppLinkCodeAction(targetUserId) {
  await requireSuperAdmin();
  const user = await getAppUserByClerkUserId(targetUserId);
  if (!user) throw new Error("המשתמש לא נמצא.");
  const code = await createWhatsAppLinkCode(user.clerk_user_id, 15);
  return {
    ok: true,
    code: code.code,
    expiresAt: code.expiresAt,
    deepLink: buildWhatsAppDeepLink(code.code)
  };
}

export async function createTeamWhatsAppAgentFromStudentAction(studentId) {
  const currentUser = await requireSuperAdmin();
  const normalizedStudentId = clean(studentId);
  const student = await getNeonStudentById(normalizedStudentId);
  if (!student) throw new Error("כרטיס התלמיד לא נמצא.");
  if (clean(student.class).toUpperCase() !== "TEAM") {
    throw new Error("אפשר ליצור משתמש צוות רק מכרטיס שמוגדר TEAM.");
  }
  const displayName = [clean(student?.fullName?.firstName), clean(student?.fullName?.lastName)]
    .filter(Boolean).join(" ") || clean(student.label) || "איש צוות";
  const email = clean(student?.email?.primaryEmail || student?.email);
  const user = await ensureStaffWhatsAppInviteUser({
    studentId: normalizedStudentId,
    email,
    displayName,
    approvedByUserId: currentUser.clerk_user_id
  });
  const code = await createWhatsAppLinkCode(user.clerk_user_id, 60);
  revalidatePath("/admin/users");
  return {
    ok: true,
    userId: user.clerk_user_id,
    displayName: user.display_name,
    code: code.code,
    expiresAt: code.expiresAt,
    deepLink: buildWhatsAppDeepLink(code.code)
  };
}

export async function unlinkUserTelegramAction(targetUserId) {
  await requireSuperAdmin();
  await unlinkTelegramByClerkUserId(targetUserId);
  revalidatePath("/admin");
}

export async function unlinkUserWhatsAppAction(targetUserId) {
  await requireSuperAdmin();
  await unlinkWhatsAppByClerkUserId(targetUserId);
  revalidatePath("/admin");
}

export async function runSystemAutomationAction(formData) {
  await requireSuperAdmin();
  const jobName = clean(formData.get("jobName"));
  let status = "completed";

  try {
    if (jobName === "weekly_backup_delivery") {
      await runWeeklyBackupJob({ force: true });
    } else if (jobName === "student-event-reminders") {
      await runStudentEventReminderJob({ force: true });
    } else if (jobName === "monthly-email-error-report") {
      const result = await runMonthlyEmailErrorReportJob({ force: true });
      if (!result.ok) status = "failed";
    } else {
      throw new Error("התהליך המבוקש לא נמצא.");
    }
  } catch (error) {
    status = "failed";
    console.error("Manual automation run failed:", error?.message || error);
  }

  revalidatePath("/admin/automations");
  redirect(`/admin/automations?runStatus=${status}`);
}
