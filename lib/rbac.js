import { auth, currentUser } from "@clerk/nextjs/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { randomUUID } from "crypto";
import { initDb, sql } from "./db";
import { appUserIdForClerkUser } from "./clerk-identity.mjs";
import { getStudentByPrimaryEmail } from "./twenty";

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function clean(value) {
  return String(value || "").trim();
}

function safeInternalPath(value) {
  const raw = clean(value);
  if (!raw || !raw.startsWith("/") || raw.startsWith("//")) return "";
  if (raw.startsWith("/sign-in")) return "";
  if (raw.startsWith("/sign-up")) return "";
  return raw;
}

export async function signInRedirectUrl(fallback = "/") {
  const headerList = await headers();
  const currentPath = safeInternalPath(headerList.get("x-current-path"));
  const fallbackPath = safeInternalPath(fallback) || "/";
  const returnPath = currentPath || fallbackPath;
  if (!returnPath || returnPath === "/") return "/sign-in";
  return `/sign-in?redirect_url=${encodeURIComponent(returnPath)}`;
}

const OFFICE_STAFF_LABEL = "משרד";

function normalizeInviteIdPart(value) {
  return clean(value).toLowerCase().replace(/[^a-z0-9_.:-]+/g, "-").replace(/^-+|-+$/g, "");
}

export function buildStudentWhatsAppInviteUserId(studentId) {
  const id = clean(studentId);
  return id ? `student:${id}` : "";
}

export function buildStaffWhatsAppInviteUserId(email) {
  const normalizedEmail = normalizeEmail(email);
  return normalizedEmail ? `staff:${normalizeInviteIdPart(normalizedEmail)}` : "";
}

function inviteEmail(prefix, value) {
  const id = normalizeInviteIdPart(value) || randomUUID();
  return `${prefix}-${id}@whatsapp.local`;
}

function getSuperAdminEmails() {
  const configured = clean(process.env.SUPER_ADMIN_EMAILS)
    .split(",")
    .map(normalizeEmail)
    .filter(Boolean);
  return new Set(["netanel.zevin@gmail.com", ...configured]);
}

function isSuperAdminEmail(email) {
  return getSuperAdminEmails().has(normalizeEmail(email));
}

let appUserAgentColumnsPromise = null;

async function ensureAppUserAgentColumns() {
  if (appUserAgentColumnsPromise) return appUserAgentColumnsPromise;
  appUserAgentColumnsPromise = (async () => {
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS preferred_agent_channel TEXT`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS agent_telegram_enabled BOOLEAN`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS agent_whatsapp_enabled BOOLEAN`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS weekly_backup_enabled BOOLEAN`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS weekly_backup_delivery TEXT`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS can_send_emails BOOLEAN`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS can_edit_email_sender BOOLEAN`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS can_email_parents BOOLEAN`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS can_view_email_reports BOOLEAN`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS print_color_enabled BOOLEAN`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS can_call_attendance BOOLEAN`;
  await sql`ALTER TABLE app_users ADD COLUMN IF NOT EXISTS staff_labels TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[]`;
  await sql`ALTER TABLE app_users ALTER COLUMN agent_telegram_enabled SET DEFAULT TRUE`;
  await sql`ALTER TABLE app_users ALTER COLUMN agent_whatsapp_enabled SET DEFAULT TRUE`;
  await sql`ALTER TABLE app_users ALTER COLUMN weekly_backup_enabled SET DEFAULT FALSE`;
  await sql`ALTER TABLE app_users ALTER COLUMN print_color_enabled SET DEFAULT FALSE`;
  await sql`ALTER TABLE app_users ALTER COLUMN can_call_attendance SET DEFAULT FALSE`;
  await sql`UPDATE app_users SET agent_telegram_enabled = COALESCE(agent_telegram_enabled, TRUE)`;
  await sql`UPDATE app_users SET agent_whatsapp_enabled = COALESCE(agent_whatsapp_enabled, TRUE)`;
  await sql`UPDATE app_users SET weekly_backup_enabled = COALESCE(weekly_backup_enabled, FALSE)`;
  await sql`UPDATE app_users SET can_call_attendance = COALESCE(can_call_attendance, FALSE)`;
  await sql`UPDATE app_users SET staff_labels = COALESCE(staff_labels, ARRAY[]::TEXT[])`;
  await sql`
    UPDATE app_users
    SET
      weekly_backup_enabled = TRUE,
      weekly_backup_delivery = COALESCE(NULLIF(weekly_backup_delivery, ''), 'email'),
      can_send_emails = TRUE,
      can_edit_email_sender = TRUE,
      can_email_parents = TRUE,
      can_view_email_reports = TRUE,
      updated_at = NOW()
    WHERE LOWER(COALESCE(role, '')) = 'super_admin'
  `;
  await sql`
    UPDATE app_users
    SET
      role = 'editor',
      updated_at = NOW()
    WHERE UPPER(COALESCE(linked_student_class, '')) = 'TEAM'
      AND LOWER(COALESCE(role, 'viewer')) = 'viewer'
  `;
  })().catch((error) => {
    appUserAgentColumnsPromise = null;
    throw error;
  });
  return appUserAgentColumnsPromise;
}

function mapAppUserRow(user) {
  if (!user) return null;
  const staffLabels = Array.isArray(user.staff_labels) ? user.staff_labels.map(clean).filter(Boolean) : [];
  const isTeamMember = clean(user.linked_student_class).toUpperCase() === "TEAM";
  const role = clean(user.role).toLowerCase();
  const isSuperAdmin = role === "super_admin";
  const isManager = isSuperAdmin || role === "admin" || role === "editor";
  const isPrintOnly = role === "print_only";
  const isMareiMekomot = role === "marei_mekomot";
  return {
    ...user,
    can_edit_own_card: Boolean(user.can_edit_own_card),
    can_send_emails: Boolean(user.can_send_emails),
    can_edit_email_sender: Boolean(user.can_edit_email_sender),
    can_email_parents: Boolean(user.can_email_parents),
    can_view_email_reports: Boolean(user.can_view_email_reports),
    print_color_enabled: isSuperAdmin || Boolean(user.print_color_enabled),
    can_call_attendance: isSuperAdmin || isManager || isTeamMember || Boolean(user.can_call_attendance),
    staff_labels: staffLabels,
    is_office_staff: staffLabels.includes(OFFICE_STAFF_LABEL),
    agent_telegram_enabled: user.agent_telegram_enabled !== false,
    agent_whatsapp_enabled: user.agent_whatsapp_enabled !== false,
    weekly_backup_enabled: user.weekly_backup_enabled === true,
    is_team_member: isTeamMember,
    is_manager: isManager,
    is_super_admin: isSuperAdmin,
    is_print_only: isPrintOnly,
    is_marei_mekomot: isMareiMekomot,
    can_use_print_queue: isTeamMember || isManager || isSuperAdmin || isPrintOnly || isMareiMekomot,
    can_use_announcement_templates: isTeamMember || isManager || isSuperAdmin || isMareiMekomot,
    can_use_ai_agents: user.access_status === "approved" && (isTeamMember || isManager)
  };
}

async function fetchAppUserByClerkId(clerkUserId) {
  const userId = clean(clerkUserId);
  if (!userId) return null;
  const rows = await sql`
    SELECT
      u.clerk_user_id,
      u.email,
      u.display_name,
      u.role,
      u.access_status,
      u.linked_student_id,
      u.linked_student_class,
      u.staff_labels,
      u.can_edit_own_card,
      u.can_send_emails,
      u.can_edit_email_sender,
      u.can_email_parents,
      u.can_view_email_reports,
      u.print_color_enabled,
      u.can_call_attendance,
      u.preferred_agent_channel,
      u.agent_telegram_enabled,
      u.agent_whatsapp_enabled,
      u.weekly_backup_enabled,
      u.weekly_backup_delivery,
      u.approved_by_user_id,
      u.created_at,
      u.updated_at,
      t.telegram_chat_id,
      t.telegram_username,
      t.linked_at AS telegram_linked_at,
      w.whatsapp_wa_id,
      w.phone_number AS whatsapp_phone_number,
      w.profile_name AS whatsapp_profile_name,
      w.linked_at AS whatsapp_linked_at
    FROM app_users u
    LEFT JOIN telegram_user_links t
      ON t.clerk_user_id = u.clerk_user_id
      AND t.is_active = TRUE
    LEFT JOIN whatsapp_user_links w
      ON w.clerk_user_id = u.clerk_user_id
      AND w.is_active = TRUE
    WHERE u.clerk_user_id = ${userId}
    LIMIT 1
  `;
  return mapAppUserRow(rows[0] || null);
}

export async function getCurrentAppUser() {
  await initDb();
  await ensureAppUserAgentColumns();
  const { userId: authenticatedUserId } = await auth();
  if (!authenticatedUserId) return null;

  const clerkUser = await currentUser();
  if (!clerkUser || clerkUser.id !== authenticatedUserId) return null;
  const userId = appUserIdForClerkUser(clerkUser, {
    legacyIdsEnabled: process.env.CLERK_MIGRATION_LEGACY_IDS === "1"
  });

  const email = normalizeEmail(clerkUser.emailAddresses?.[0]?.emailAddress || "");
  const displayName =
    [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ").trim() || clerkUser.username || email;

  const linkedStudent = await getStudentByPrimaryEmail(email);
  const linkedStudentId = linkedStudent?.id || null;
  const linkedStudentClass = linkedStudent?.class || null;
  const hasLinkedStudent = Boolean(linkedStudentId);
  const superAdminEmail = isSuperAdminEmail(email);

  const existingRows = await sql`
    SELECT
      clerk_user_id,
      email,
      display_name,
      role,
      access_status,
      linked_student_id,
      linked_student_class,
      staff_labels,
      can_edit_own_card,
      can_send_emails,
      can_edit_email_sender,
      can_email_parents,
      can_view_email_reports,
      print_color_enabled
    FROM app_users
    WHERE clerk_user_id = ${userId}
    LIMIT 1
  `;
  const existing = existingRows[0] || null;

  const nextLinkedStudentId = linkedStudentId || existing?.linked_student_id || null;
  const nextLinkedStudentClass = linkedStudentClass || existing?.linked_student_class || null;
  const nextStatus = (hasLinkedStudent || superAdminEmail) ? "approved" : existing?.access_status || "pending";
  const nextCanEditOwnCard = hasLinkedStudent ? true : Boolean(existing?.can_edit_own_card);
  const existingRole = clean(existing?.role).toLowerCase();
  const isTeamLinked = clean(nextLinkedStudentClass).toUpperCase() === "TEAM";
  const nextRole = superAdminEmail
    ? "super_admin"
    : isTeamLinked
      ? (existingRole && existingRole !== "viewer" ? existingRole : "editor")
      : existingRole || "viewer";

  if (!existing) {
    await sql`
      INSERT INTO app_users (
        clerk_user_id,
        email,
        display_name,
        role,
        access_status,
        linked_student_id,
        linked_student_class,
        can_edit_own_card,
        can_send_emails,
        can_edit_email_sender,
        can_email_parents,
        can_view_email_reports,
        print_color_enabled
      )
      VALUES (
        ${userId},
        ${email},
        ${displayName},
        ${nextRole},
        ${nextStatus},
        ${nextLinkedStudentId},
        ${nextLinkedStudentClass},
        ${nextCanEditOwnCard},
        ${isTeamLinked || superAdminEmail},
        ${superAdminEmail},
        ${isTeamLinked || superAdminEmail},
        ${isTeamLinked || superAdminEmail},
        ${superAdminEmail}
      )
    `;
  } else {
    await sql`
      UPDATE app_users
      SET
        email = ${email},
        display_name = ${displayName},
        role = ${nextRole},
        access_status = ${nextStatus},
        linked_student_id = ${nextLinkedStudentId},
        linked_student_class = ${nextLinkedStudentClass},
        can_edit_own_card = ${nextCanEditOwnCard},
        can_send_emails = COALESCE(can_send_emails, ${isTeamLinked || superAdminEmail}),
        can_edit_email_sender = COALESCE(can_edit_email_sender, ${superAdminEmail}),
        can_email_parents = COALESCE(can_email_parents, ${isTeamLinked || superAdminEmail}),
        can_view_email_reports = COALESCE(can_view_email_reports, ${isTeamLinked || superAdminEmail}),
        updated_at = NOW()
      WHERE clerk_user_id = ${userId}
    `;
  }

  return fetchAppUserByClerkId(userId);
}

export async function requireAuthenticatedUser() {
  const user = await getCurrentAppUser();
  if (!user) redirect(await signInRedirectUrl());
  return user;
}

export async function requireTeamUser() {
  const user = await requireAuthenticatedUser();
  if (!user.is_team_member && !user.is_super_admin) redirect("/unauthorized");
  return user;
}

export async function requireAttendanceUser() {
  const user = await requireAuthenticatedUser();
  if (!user.is_team_member && !user.is_manager && !user.is_super_admin) {
    redirect("/unauthorized");
  }
  return user;
}

export async function requireEmailSender() {
  const user = await requireAuthenticatedUser();
  if (!user.can_send_emails) redirect("/unauthorized");
  return user;
}

export async function requireSuperAdmin() {
  const user = await requireAuthenticatedUser();
  if (!user.is_super_admin) redirect("/unauthorized");
  return user;
}

export function assertStudentAccess(user, studentId) {
  if (!user) return false;
  if (user.is_team_member || user.is_manager || user.is_super_admin) return true;
  return clean(user.linked_student_id) === clean(studentId);
}

export function canEditStudentCard(user, studentId) {
  if (!user) return false;
  if (user.is_team_member || user.is_manager || user.is_super_admin) return true;
  return assertStudentAccess(user, studentId) && Boolean(user.linked_student_id);
}

export async function listPendingUnknownUsers() {
  await initDb();
  await ensureAppUserAgentColumns();
  return sql`
    SELECT
      clerk_user_id,
      email,
      display_name,
      access_status,
      linked_student_id,
      linked_student_class,
      can_edit_own_card,
      created_at,
      updated_at
    FROM app_users
    WHERE access_status = 'pending'
      AND linked_student_id IS NULL
    ORDER BY created_at DESC
  `;
}

export async function listAppUsers() {
  await initDb();
  await ensureAppUserAgentColumns();
  const rows = await sql`
    SELECT
      u.clerk_user_id,
      u.email,
      u.display_name,
      u.role,
      u.access_status,
      u.linked_student_id,
      u.linked_student_class,
      u.staff_labels,
      u.can_edit_own_card,
      u.print_color_enabled,
      u.can_call_attendance,
      u.preferred_agent_channel,
      u.agent_telegram_enabled,
      u.agent_whatsapp_enabled,
      u.weekly_backup_enabled,
      u.weekly_backup_delivery,
      u.created_at,
      u.updated_at,
      t.telegram_chat_id,
      t.telegram_username,
      t.linked_at AS telegram_linked_at,
      w.whatsapp_wa_id,
      w.phone_number AS whatsapp_phone_number,
      w.profile_name AS whatsapp_profile_name,
      w.linked_at AS whatsapp_linked_at
    FROM app_users u
    LEFT JOIN telegram_user_links t
      ON t.clerk_user_id = u.clerk_user_id
      AND t.is_active = TRUE
    LEFT JOIN whatsapp_user_links w
      ON w.clerk_user_id = u.clerk_user_id
      AND w.is_active = TRUE
    ORDER BY u.updated_at DESC
  `;
  return rows.map(mapAppUserRow);
}

export async function getAppUserByClerkUserId(clerkUserId) {
  await initDb();
  await ensureAppUserAgentColumns();
  return fetchAppUserByClerkId(clerkUserId);
}

export async function getAppUserByEmail(email) {
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail) return null;
  const users = await listAppUsers();
  return users.find((user) => normalizeEmail(user?.email) === normalizedEmail) || null;
}

export async function ensureStudentWhatsAppInviteUser({
  studentId,
  studentName = "",
  studentClass = "",
  canPrint = false,
  approvedByUserId = ""
} = {}) {
  await initDb();
  await ensureAppUserAgentColumns();
  const normalizedStudentId = clean(studentId);
  if (!normalizedStudentId) throw new Error("לא נבחר תלמיד.");
  const inviteUserId = buildStudentWhatsAppInviteUserId(normalizedStudentId);
  const role = canPrint ? "print_only" : "viewer";
  await sql`
    INSERT INTO app_users (
      clerk_user_id,
      email,
      display_name,
      role,
      access_status,
      linked_student_id,
      linked_student_class,
      can_edit_own_card,
      preferred_agent_channel,
      agent_whatsapp_enabled,
      agent_telegram_enabled,
      approved_by_user_id
    )
    VALUES (
      ${inviteUserId},
      ${inviteEmail("student", normalizedStudentId)},
      ${clean(studentName) || "תלמיד WhatsApp"},
      ${role},
      'approved',
      ${normalizedStudentId},
      ${clean(studentClass) || null},
      FALSE,
      'whatsapp',
      TRUE,
      FALSE,
      ${clean(approvedByUserId) || null}
    )
    ON CONFLICT (clerk_user_id)
    DO UPDATE SET
      display_name = EXCLUDED.display_name,
      role = EXCLUDED.role,
      access_status = 'approved',
      linked_student_id = EXCLUDED.linked_student_id,
      linked_student_class = EXCLUDED.linked_student_class,
      preferred_agent_channel = 'whatsapp',
      agent_whatsapp_enabled = TRUE,
      agent_telegram_enabled = COALESCE(app_users.agent_telegram_enabled, FALSE),
      approved_by_user_id = COALESCE(app_users.approved_by_user_id, EXCLUDED.approved_by_user_id),
      updated_at = NOW()
  `;
  return fetchAppUserByClerkId(inviteUserId);
}

export async function ensureStaffWhatsAppInviteUser({
  email,
  studentId = "",
  displayName = "",
  approvedByUserId = ""
} = {}) {
  await initDb();
  await ensureAppUserAgentColumns();
  const normalizedStudentId = clean(studentId);
  const normalizedEmail = normalizeEmail(email) || (normalizedStudentId ? inviteEmail("staff", normalizedStudentId) : "");
  if (!normalizedEmail) throw new Error("כדי ליצור חיבור לאיש צוות צריך לבחור כרטיס תלמיד או להזין מייל.");

  const existingRows = await sql`
    SELECT clerk_user_id
    FROM app_users
    WHERE LOWER(email) = ${normalizedEmail}
       OR (${normalizedStudentId} <> '' AND linked_student_id = ${normalizedStudentId})
    LIMIT 1
  `;
  const inviteUserId = clean(existingRows[0]?.clerk_user_id)
    || (normalizedStudentId ? `staff-student:${normalizeInviteIdPart(normalizedStudentId)}` : buildStaffWhatsAppInviteUserId(normalizedEmail));

  await sql`
    INSERT INTO app_users (
      clerk_user_id,
      email,
      display_name,
      role,
      access_status,
      linked_student_id,
      linked_student_class,
      can_edit_own_card,
      can_send_emails,
      can_email_parents,
      can_view_email_reports,
      preferred_agent_channel,
      agent_whatsapp_enabled,
      agent_telegram_enabled,
      approved_by_user_id
    )
    VALUES (
      ${inviteUserId},
      ${normalizedEmail},
      ${clean(displayName) || normalizedEmail},
      'editor',
      'approved',
      ${normalizedStudentId || null},
      'TEAM',
      FALSE,
      TRUE,
      TRUE,
      TRUE,
      'whatsapp',
      TRUE,
      FALSE,
      ${clean(approvedByUserId) || null}
    )
    ON CONFLICT (clerk_user_id)
    DO UPDATE SET
      email = EXCLUDED.email,
      display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), app_users.display_name),
      role = CASE
        WHEN LOWER(COALESCE(app_users.role, '')) = 'super_admin' THEN app_users.role
        ELSE 'editor'
      END,
      access_status = 'approved',
      linked_student_id = COALESCE(EXCLUDED.linked_student_id, app_users.linked_student_id),
      linked_student_class = 'TEAM',
      can_send_emails = TRUE,
      can_email_parents = TRUE,
      can_view_email_reports = TRUE,
      preferred_agent_channel = 'whatsapp',
      agent_whatsapp_enabled = TRUE,
      agent_telegram_enabled = COALESCE(app_users.agent_telegram_enabled, FALSE),
      approved_by_user_id = COALESCE(app_users.approved_by_user_id, EXCLUDED.approved_by_user_id),
      updated_at = NOW()
  `;
  return fetchAppUserByClerkId(inviteUserId);
}

export async function approveUnknownUser(targetClerkUserId, approvedByUserId, withEdit = false) {
  await initDb();
  await ensureAppUserAgentColumns();
  await sql`
    UPDATE app_users
    SET
      access_status = 'approved',
      can_edit_own_card = ${Boolean(withEdit)},
      approved_by_user_id = ${approvedByUserId},
      updated_at = NOW()
    WHERE clerk_user_id = ${clean(targetClerkUserId)}
      AND linked_student_id IS NULL
  `;
}

export async function setOwnCardEditPermission(targetClerkUserId, enabled) {
  await initDb();
  await ensureAppUserAgentColumns();
  await sql`
    UPDATE app_users
    SET
      can_edit_own_card = ${Boolean(enabled)},
      updated_at = NOW()
    WHERE clerk_user_id = ${clean(targetClerkUserId)}
      AND COALESCE(UPPER(linked_student_class), '') <> 'TEAM'
  `;
}

export async function setAppUserRole(targetClerkUserId, role) {
  await initDb();
  await ensureAppUserAgentColumns();
  const normalizedRole = clean(role).toLowerCase();
  if (!["viewer", "print_only", "marei_mekomot", "editor", "admin", "super_admin"].includes(normalizedRole)) {
    throw new Error("תפקיד לא נתמך.");
  }
  await sql`
    UPDATE app_users
    SET
      role = ${normalizedRole},
      access_status = CASE WHEN ${normalizedRole} = 'super_admin' THEN 'approved' ELSE access_status END,
      weekly_backup_enabled = CASE
        WHEN ${normalizedRole} = 'super_admin' THEN TRUE
        ELSE weekly_backup_enabled
      END,
      weekly_backup_delivery = CASE
        WHEN ${normalizedRole} = 'super_admin' THEN COALESCE(NULLIF(weekly_backup_delivery, ''), 'email')
        ELSE weekly_backup_delivery
      END,
      updated_at = NOW()
    WHERE clerk_user_id = ${clean(targetClerkUserId)}
  `;
}

export async function setUserAgentChannelPreferences(targetClerkUserId, {
  preferredAgentChannel = "",
  telegramEnabled = true,
  whatsappEnabled = true,
  staffLabels
} = {}) {
  await initDb();
  await ensureAppUserAgentColumns();
  const preferred = clean(preferredAgentChannel).toLowerCase();
  const finalPreferred = ["telegram", "whatsapp"].includes(preferred) ? preferred : null;
  const shouldUpdateStaffLabels = Array.isArray(staffLabels);
  const normalizedStaffLabels = shouldUpdateStaffLabels ? [...new Set(staffLabels.map(clean).filter(Boolean))] : [];
  await sql`
    UPDATE app_users
    SET
      preferred_agent_channel = ${finalPreferred},
      agent_telegram_enabled = ${Boolean(telegramEnabled)},
      agent_whatsapp_enabled = ${Boolean(whatsappEnabled)},
      staff_labels = CASE WHEN ${shouldUpdateStaffLabels} THEN ${normalizedStaffLabels} ELSE staff_labels END,
      updated_at = NOW()
    WHERE clerk_user_id = ${clean(targetClerkUserId)}
  `;
}

export async function setUserPrintColorPermission(targetClerkUserId, enabled = false) {
  await initDb();
  await ensureAppUserAgentColumns();
  await sql`
    UPDATE app_users
    SET print_color_enabled = ${Boolean(enabled)}, updated_at = NOW()
    WHERE clerk_user_id = ${clean(targetClerkUserId)}
  `;
}

export async function setUserCallAttendancePermission(targetClerkUserId, enabled = false) {
  await initDb();
  await ensureAppUserAgentColumns();
  await sql`
    UPDATE app_users
    SET can_call_attendance = ${Boolean(enabled)}, updated_at = NOW()
    WHERE clerk_user_id = ${clean(targetClerkUserId)}
  `;
}

export async function setUserWeeklyBackupPreferences(targetClerkUserId, {
  enabled = false,
  delivery = ""
} = {}) {
  await initDb();
  await ensureAppUserAgentColumns();
  const normalizedDelivery = clean(delivery).toLowerCase();
  const finalDelivery = ["email", "telegram", "both"].includes(normalizedDelivery) ? normalizedDelivery : "email";
  await sql`
    UPDATE app_users
    SET
      weekly_backup_enabled = ${Boolean(enabled)},
      weekly_backup_delivery = ${Boolean(enabled) ? finalDelivery : null},
      updated_at = NOW()
    WHERE clerk_user_id = ${clean(targetClerkUserId)}
  `;
}

export async function deleteAppUser(targetClerkUserId) {
  await initDb();
  await ensureAppUserAgentColumns();
  const normalizedUserId = clean(targetClerkUserId);
  if (!normalizedUserId) return;
  await sql`
    DELETE FROM app_users
    WHERE clerk_user_id = ${normalizedUserId}
  `;
}
