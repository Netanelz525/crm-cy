import { saveMessagePreset } from './attendance-message-presets.mjs';
import { launchNewMeeting } from './attendance-session-launch.mjs';
import { setAutomaticPresence, runAutomaticPresence } from './attendance-presence-schedule.mjs';
import { defaultLockDate, validLockDate } from "./attendance-presence-policy.mjs";
import { syncNetworkPresence } from "./attendance-network-presence.mjs";
import { initDb, sql } from "./db";
import { listNeonStudentsByFilters } from "./neon-students";
import { ENUM_LABELS } from "./student-fields";
import { CLASS_LABELS, CLASS_ORDER, getLastName, INSTITUTIONS } from "./student-view";

export const ATTENDANCE_STATUS_LABELS = {
  found: "נמצא",
  missing: "לא נמצא",
  available: "זמין",
  on_the_way: "בדרך",
  unavailable: "לא זמין"
};

export const ATTENDANCE_EMAIL_RECIPIENT_LABELS = {
  student: "תלמיד",
  father: "אב",
  mother: "אם"
};

export const DEFAULT_ATTENDANCE_EMAIL_RECIPIENT_ROLES = ["father", "mother", "student"];

export const ATTENDANCE_COMMUNICATION_AUDIENCE_LABELS = {
  student: "התלמידים",
  parents: "ההורים בנוגע לתלמיד",
  parent_meeting: "פגישה עם ההורים"
};

export const ATTENDANCE_SESSION_TYPE_LABELS = {
  shacharit: "שחרית",
  seder_a: "סדר א",
  mincha: "מנחה",
  seder_b_part_a: "סדר ב חלק א",
  seder_b_part_b: "סדר ב חלק ב",
  seder_g: "סדר ג",
  maariv: "מעריב",
  manager_default: "מפגש מנהל"
};

export const ATTENDANCE_SESSION_TYPE_ORDER = [
  "shacharit",
  "seder_a",
  "mincha",
  "seder_b_part_a",
  "seder_b_part_b",
  "seder_g",
  "maariv"
];

export const ATTENDANCE_SELECTABLE_SESSION_TYPE_ORDER = [
  ...ATTENDANCE_SESSION_TYPE_ORDER,
  "manager_default"
];

export const ATTENDANCE_SUMMARY_SORT_LABELS = {
  class_name: "שיעור ושם משפחה",
  absence_rate: "אחוז היעדרות"
};

const ATTENDANCE_CUSTOM_STATUS_API_NAME_RE = /^[a-z][a-z0-9_]*$/;

function clean(value) {
  return String(value || "").trim();
}

function unique(values) {
  return Array.from(new Set((values || []).filter(Boolean)));
}

function normalizeCodeList(values, options = {}) {
  const allowedKeys = new Set(Object.keys(options || {}).map((key) => clean(key).toUpperCase()).filter(Boolean));
  return unique((Array.isArray(values) ? values : [values])
    .map((value) => clean(value).toUpperCase())
    .filter((value) => !allowedKeys.size || allowedKeys.has(value)));
}

function normalizeCustomStatusApiName(value) {
  const raw = clean(value)
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  return ATTENDANCE_CUSTOM_STATUS_API_NAME_RE.test(raw) ? raw : "";
}

function normalizeAttendanceCustomStatuses(values) {
  const raw = Array.isArray(values) ? values : [];
  const seen = new Set();
  const statuses = [];
  for (const item of raw) {
    const value = normalizeCustomStatusApiName(item?.value || item?.apiName || item?.api_name);
    const label = clean(item?.label || item?.displayName || item?.display_name);
    if (!value || !label || ATTENDANCE_STATUS_LABELS[value] || seen.has(value)) continue;
    seen.add(value);
    statuses.push({ value, label });
  }
  return statuses;
}

export function parseAttendanceCustomStatusesText(value) {
  return String(value || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const separator = line.includes(",") ? "," : "|";
      const [apiName, ...labelParts] = line.split(separator);
      return {
        value: clean(apiName),
        label: clean(labelParts.join(separator))
      };
    });
}

export function parseAttendanceCustomStatusesFields(apiValues, labelValues) {
  const apiNames = Array.isArray(apiValues) ? apiValues : [apiValues];
  const labels = Array.isArray(labelValues) ? labelValues : [labelValues];
  const rowCount = Math.max(apiNames.length, labels.length);
  return Array.from({ length: rowCount }, (_, index) => ({
    value: clean(apiNames[index]),
    label: clean(labels[index])
  })).filter((item) => item.value || item.label);
}

export function buildAttendanceStatusLabels(customStatuses = []) {
  return {
    ...ATTENDANCE_STATUS_LABELS,
    ...Object.fromEntries(normalizeAttendanceCustomStatuses(customStatuses).map((item) => [item.value, item.label]))
  };
}

function mapFilterOptions(values, options = {}) {
  return normalizeCodeList(values, options).map((value) => ({
    value,
    label: options[value] || value
  }));
}

function mapExactValueOptions(values, labels = {}) {
  return unique((Array.isArray(values) ? values : [values]).map((value) => clean(value)).filter(Boolean))
    .map((value) => ({
      value,
      label: labels[value] || value
    }));
}

function normalizeClassFilters(values) {
  return normalizeCodeList(values, CLASS_LABELS);
}

function normalizeRegistrationFilters(values) {
  return normalizeCodeList(values, ENUM_LABELS.registration || {});
}

function normalizeFamilyStatusFilters(values) {
  return normalizeCodeList(values, ENUM_LABELS.familystatus || {});
}

function normalizeInstitution(value) {
  return clean(value).toUpperCase();
}

function normalizeCommunicationAudience(value) {
  const normalized = clean(value).toLowerCase();
  return ["parents", "parent_meeting"].includes(normalized) ? normalized : "student";
}

function normalizeAttendanceStatusFilters(values, customStatuses = []) {
  const labels = buildAttendanceStatusLabels(customStatuses);
  return unique((Array.isArray(values) ? values : [values])
    .map((value) => normalizeAttendanceStatus(value))
    .filter((value) => labels[value]));
}

function normalizeAttendanceEmailRecipientRoles(values) {
  return unique((Array.isArray(values) ? values : [values])
    .map((value) => clean(value).toLowerCase())
    .filter((value) => ATTENDANCE_EMAIL_RECIPIENT_LABELS[value]));
}

function normalizeInstitutionFilters(values) {
  return normalizeCodeList(values, INSTITUTIONS);
}

function normalizeSessionDate(value) {
  const raw = clean(value);
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return "";
  return parsed.toISOString().slice(0, 10);
}

function parseSessionDate(value) {
  const normalized = normalizeSessionDate(value);
  if (!normalized) return null;
  const parsed = new Date(`${normalized}T12:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatHebrewDate(value) {
  const date = parseSessionDate(value);
  if (!date) return "";
  return new Intl.DateTimeFormat("he-IL-u-ca-hebrew", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC"
  }).format(date);
}

function formatWeekday(value) {
  const date = parseSessionDate(value);
  if (!date) return "";
  return new Intl.DateTimeFormat("he-IL", {
    weekday: "long",
    timeZone: "UTC"
  }).format(date);
}

export function normalizeAttendanceStatus(value) {
  const raw = clean(value).toLowerCase();
  if (raw === "present") return "found";
  if (raw === "absent") return "missing";
  if (raw === "excused") return "missing";
  if (raw === "left_early") return "available";
  if (raw === "late") return "on_the_way";
  if (raw === "sent_home") return "available";
  if (ATTENDANCE_STATUS_LABELS[raw]) return raw;
  return normalizeCustomStatusApiName(raw) || "missing";
}

export function normalizeAttendanceSessionType(value) {
  const raw = clean(value).toLowerCase();
  if (raw === "seder_b") return "seder_b_part_a";
  return ATTENDANCE_SESSION_TYPE_LABELS[raw] ? raw : "";
}

function isSummaryAttendanceSessionType(sessionType) {
  return ATTENDANCE_SESSION_TYPE_ORDER.includes(normalizeAttendanceSessionType(sessionType));
}

function mapSessionFilters(row) {
  const institutionFilter = normalizeInstitutionFilters(row?.institution_filter);
  const classFilter = normalizeClassFilters(row?.class_filter);
  const registrationFilter = normalizeRegistrationFilters(row?.registration_filter);
  const familyStatusFilter = normalizeFamilyStatusFilters(row?.family_status_filter);
  const tagFilter = unique((Array.isArray(row?.tag_filter) ? row.tag_filter : [row?.tag_filter]).map(clean).filter(Boolean));
  const manualStudentIds = unique((Array.isArray(row?.manual_student_ids) ? row.manual_student_ids : [row?.manual_student_ids]).map(clean).filter(Boolean));
  const excludedStudentIds = unique((Array.isArray(row?.excluded_student_ids) ? row.excluded_student_ids : [row?.excluded_student_ids]).map(clean).filter(Boolean));
  return {
    institutionFilter,
    institutionFilterOptions: mapFilterOptions(institutionFilter, INSTITUTIONS),
    classFilter,
    classFilterOptions: mapFilterOptions(classFilter, CLASS_LABELS),
    registrationFilter,
    registrationFilterOptions: mapFilterOptions(registrationFilter, ENUM_LABELS.registration || {}),
    familyStatusFilter,
    familyStatusFilterOptions: mapFilterOptions(familyStatusFilter, ENUM_LABELS.familystatus || {}),
    tagFilter,
    manualStudentIds,
    excludedStudentIds
  };
}

function isAttendedStatus(status) {
  const normalized = normalizeAttendanceStatus(status);
  return normalized === "found" || normalized === "available" || normalized === "on_the_way";
}

function classSortValue(classCode) {
  const key = clean(classCode).toUpperCase();
  return Number(CLASS_ORDER?.[key] || 999);
}

function mapSessionRow(row) {
  if (!row) return null;
  const institution = normalizeInstitution(row.institution);
  const sessionType = normalizeAttendanceSessionType(row.session_type);
  const storedTitle = clean(row.title);
  const sessionTypeLabel = ATTENDANCE_SESSION_TYPE_LABELS[sessionType] || storedTitle;
  const filters = mapSessionFilters(row);
  const sessionDate = normalizeSessionDate(row.session_date);
  const emailRecipientRoles = normalizeAttendanceEmailRecipientRoles(row.email_recipient_roles);
  const invitationEmailRecipientRoles = normalizeAttendanceEmailRecipientRoles(row.invitation_email_recipient_roles);
  const invitationWhatsAppRecipientRoles = unique((Array.isArray(row.invitation_whatsapp_recipient_roles) ? row.invitation_whatsapp_recipient_roles : []).map(clean).filter((value) => ["student", "father", "mother"].includes(value)));
  const customStatuses = normalizeAttendanceCustomStatuses(row.custom_statuses);
  const statusLabels = buildAttendanceStatusLabels(customStatuses);
  const hasAudienceFilters = Boolean(
    filters.institutionFilter.length
    || filters.classFilter.length
    || filters.registrationFilter.length
    || filters.familyStatusFilter.length
    || filters.tagFilter.length
    || (institution && institution !== "ALL")
  );
  const storedRosterMode = clean(row.roster_mode);
  // A manually curated roster is authoritative when no audience filters exist.
  // This also repairs older rows that were saved before roster_mode was added.
  const rosterMode = !hasAudienceFilters && filters.manualStudentIds.length
    ? "manual"
    : storedRosterMode || (hasAudienceFilters ? "filters" : "manual");
  const displayTitle = storedTitle || sessionTypeLabel || "מפגש נוכחות";
  return {
    id: clean(row.id),
    institution,
    institutionLabel: INSTITUTIONS[institution] || institution || "-",
    title: storedTitle,
    displayTitle,
    sessionType,
    sessionTypeLabel,
    sessionDate,
    sessionWeekdayLabel: formatWeekday(sessionDate),
    sessionHebrewDateLabel: formatHebrewDate(sessionDate),
    sourceNote: clean(row.source_note),
    communicationAudience: normalizeCommunicationAudience(row.communication_audience),
    emailSubject: clean(row.email_subject),
    personalMessage: clean(row.personal_message),
    customStatuses,
    statusOptions: Object.entries(statusLabels),
    emailResponseStatuses: normalizeAttendanceStatusFilters(row.email_response_statuses, customStatuses),
    emailResponseStatusOptions: mapExactValueOptions(normalizeAttendanceStatusFilters(row.email_response_statuses, customStatuses), statusLabels),
    emailRecipientRoles: emailRecipientRoles.length ? emailRecipientRoles : DEFAULT_ATTENDANCE_EMAIL_RECIPIENT_ROLES,
    emailRecipientRoleOptions: mapExactValueOptions(emailRecipientRoles.length ? emailRecipientRoles : DEFAULT_ATTENDANCE_EMAIL_RECIPIENT_ROLES, ATTENDANCE_EMAIL_RECIPIENT_LABELS),
    invitationEmailSubject: clean(row.invitation_email_subject),
    invitationEmailBody: clean(row.invitation_email_body),
    invitationMessage: clean(row.invitation_message) || clean(row.invitation_email_body) || clean(row.source_note),
    invitationWhatsAppMessage: clean(row.invitation_whatsapp_message) || clean(row.invitation_message) || clean(row.invitation_email_body) || clean(row.source_note),
    invitationEmailRecipientRoles: invitationEmailRecipientRoles.length ? invitationEmailRecipientRoles : DEFAULT_ATTENDANCE_EMAIL_RECIPIENT_ROLES,
    invitationWhatsAppTemplateName: clean(row.invitation_whatsapp_template_name),
    invitationWhatsAppTemplateLanguage: clean(row.invitation_whatsapp_template_language) || "he",
    invitationWhatsAppRecipientRoles: invitationWhatsAppRecipientRoles.length ? invitationWhatsAppRecipientRoles : ["student"],
    invitationAttachment: clean(row.invitation_attachment_object_key) ? {
      objectKey: clean(row.invitation_attachment_object_key),
      fileName: clean(row.invitation_attachment_file_name),
      contentType: clean(row.invitation_attachment_content_type),
      sizeBytes: Number(row.invitation_attachment_size_bytes) || 0
    } : null,
    institutionFilter: filters.institutionFilter,
    institutionFilterOptions: filters.institutionFilterOptions,
    classFilter: filters.classFilter,
    classFilterOptions: filters.classFilterOptions,
    registrationFilter: filters.registrationFilter,
    registrationFilterOptions: filters.registrationFilterOptions,
    familyStatusFilter: filters.familyStatusFilter,
    familyStatusFilterOptions: filters.familyStatusFilterOptions,
    tagFilter: filters.tagFilter,
    tagFilterOptions: Array.isArray(row.tag_filter_options) ? row.tag_filter_options : [],
    manualStudentIds: filters.manualStudentIds,
    rosterMode,
    excludedStudentIds: filters.excludedStudentIds,
    visibleToStudents: row.visible_to_students === true,
    responsibleUserIds: unique((Array.isArray(row.responsible_user_ids) ? row.responsible_user_ids : [row.responsible_user_id]).map(clean).filter(Boolean)),
    responsibleUsers: Array.isArray(row.responsible_user_options) ? row.responsible_user_options : [],
    responsibleUserId: clean(row.responsible_user_id) || clean((Array.isArray(row.responsible_user_ids) ? row.responsible_user_ids : [])[0]),
    responsibleDisplayName: (Array.isArray(row.responsible_user_options) ? row.responsible_user_options : [])
      .map((user) => clean(user.label))
      .filter(Boolean)
      .join(", "),
    responsibleEmail: "",
    isLocked: row.is_locked === true,
    manuallyLocked: row.manually_locked === true,
    autoLockDate: normalizeSessionDate(row.auto_lock_date) || defaultLockDate(sessionDate),
    customLockDate: normalizeSessionDate(row.auto_lock_date),
    launchResult: row.launch_result || null,
    presenceAutoUntil: row.presence_auto_until || null,
    presenceAutoNextAt: row.presence_auto_next_at || null,
    presenceSyncedAt: row.presence_synced_at || null,
    presenceSyncResult: row.presence_sync_result ? Object.fromEntries(Object.entries(row.presence_sync_result).filter(([key]) => key !== "runId")) : null,
    lockedAt: row.locked_at || null,
    lockedByUserId: clean(row.locked_by_user_id),
    lockedByDisplayName: clean(row.locked_by_display_name) || clean(row.locked_by_user_id) || "",
    createdByUserId: clean(row.created_by_user_id),
    createdByDisplayName: clean(row.created_by_display_name) || clean(row.created_by_user_id) || "לא ידוע",
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  };
}

function mapRecordRow(row, statusLabels = ATTENDANCE_STATUS_LABELS) {
  if (!row) return null;
  const status = normalizeAttendanceStatus(row.status);
  return {
    sessionId: clean(row.session_id),
    studentId: clean(row.student_id),
    studentName: clean(row.student_name),
    studentClass: clean(row.student_class),
    studentClassLabel: CLASS_LABELS[clean(row.student_class).toUpperCase()] || clean(row.student_class) || "-",
    status,
    statusLabel: statusLabels[status] || ATTENDANCE_STATUS_LABELS[status] || status,
    noteText: clean(row.note_text),
    presenceSource: clean(row.presence_source),
    networkMarkedAt: row.network_marked_at || null,
    firstResponseText: clean(row.first_response_text),
    firstResponseAt: row.first_response_at || null,
    firstResponseChannel: clean(row.first_response_channel),
    markedByUserId: clean(row.marked_by_user_id),
    markedAt: row.marked_at || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null
  };
}

async function resolveMarkedByUserId(value) {
  const normalizedUserId = clean(value);
  if (!normalizedUserId) return null;
  const rows = await sql`
    SELECT clerk_user_id
    FROM app_users
    WHERE clerk_user_id = ${normalizedUserId}
    LIMIT 1
  `;
  return clean(rows?.[0]?.clerk_user_id) || null;
}

export async function createAttendanceSession({
  id,
  institution,
  sessionType,
  title,
  sessionDate,
  sourceNote,
  communicationAudience = "student",
  emailSubject = "",
  personalMessage = "",
  emailResponseStatuses = [],
  emailRecipientRoles = DEFAULT_ATTENDANCE_EMAIL_RECIPIENT_ROLES,
  invitationEmailSubject = "",
  invitationEmailBody = "",
  invitationMessage = "",
  invitationWhatsAppMessage = "",
  invitationEmailRecipientRoles = DEFAULT_ATTENDANCE_EMAIL_RECIPIENT_ROLES,
  invitationWhatsAppTemplateName = "",
  invitationWhatsAppTemplateLanguage = "he",
  invitationWhatsAppRecipientRoles = ["student"],
  invitationAttachmentObjectKey = "",
  invitationAttachmentFileName = "",
  invitationAttachmentContentType = "",
  invitationAttachmentSizeBytes = 0,
  customStatuses = [],
  institutionFilter = [],
  classFilter = [],
  registrationFilter = [],
  familyStatusFilter = [],
  tagFilter = [],
  manualStudentIds = [],
  rosterMode = "",
  excludedStudentIds = [],
  responsibleUserId = "",
  responsibleUserIds = [],
  visibleToStudents = false,
  autoLockDate = "",
  messagePresetSourceId = "",
  createdByUserId
}) {
  await initDb();
  const sessionId = clean(id);
  const institutionCode = normalizeInstitution(institution);
  const normalizedSessionType = normalizeAttendanceSessionType(sessionType);
  const normalizedDate = normalizeSessionDate(sessionDate);
  const normalizedEmailRecipientRoles = normalizeAttendanceEmailRecipientRoles(emailRecipientRoles);
  const normalizedInvitationEmailRecipientRoles = normalizeAttendanceEmailRecipientRoles(invitationEmailRecipientRoles);
  const storedTitle = clean(title) || ATTENDANCE_SESSION_TYPE_LABELS[normalizedSessionType];
  const storedInvitationMessage = clean(invitationMessage) || clean(invitationEmailBody) || clean(sourceNote);
  const storedInvitationWhatsAppMessage = clean(invitationWhatsAppMessage) || storedInvitationMessage;
  const storedInvitationEmailSubject = clean(invitationEmailSubject) || storedTitle;
  const storedInvitationEmailBody = clean(invitationEmailBody) || storedInvitationMessage;
  const normalizedInvitationWhatsAppRecipientRoles = unique((Array.isArray(invitationWhatsAppRecipientRoles) ? invitationWhatsAppRecipientRoles : [invitationWhatsAppRecipientRoles]).map(clean).filter((value) => ["student", "father", "mother"].includes(value)));
  const normalizedCustomStatuses = normalizeAttendanceCustomStatuses(customStatuses);
  const normalizedEmailResponseStatuses = normalizeAttendanceStatusFilters(emailResponseStatuses, normalizedCustomStatuses);
  const normalizedInstitutionFilter = normalizeInstitutionFilters(institutionFilter);
  const normalizedClassFilter = normalizeClassFilters(classFilter);
  const normalizedRegistrationFilter = normalizeRegistrationFilters(registrationFilter);
  const normalizedFamilyStatusFilter = normalizeFamilyStatusFilters(familyStatusFilter);
  const normalizedTagFilter = unique((Array.isArray(tagFilter) ? tagFilter : [tagFilter]).map(clean).filter(Boolean));
  const normalizedManualStudentIds = unique((Array.isArray(manualStudentIds) ? manualStudentIds : [manualStudentIds]).map(clean).filter(Boolean));
  const normalizedExcludedStudentIds = unique((Array.isArray(excludedStudentIds) ? excludedStudentIds : [excludedStudentIds]).map(clean).filter(Boolean));
  const normalizedRosterMode = ["filters", "manual", "filters_editable"].includes(clean(rosterMode))
    ? clean(rosterMode)
    : (normalizedInstitutionFilter.length || normalizedClassFilter.length ? "filters" : "manual");
  const normalizedResponsibleUserIds = unique([
    ...(Array.isArray(responsibleUserIds) ? responsibleUserIds : [responsibleUserIds]),
    responsibleUserId
  ].map(clean).filter(Boolean));
  const normalizedResponsibleUserId = normalizedResponsibleUserIds[0] || null;
  if (!sessionId) throw new Error("Missing attendance session id.");
  if (!normalizedSessionType) throw new Error("בחר סוג מפגש לפני יצירת מפגש.");
  if (!normalizedDate) throw new Error("בחר תאריך תקין למפגש.");

  const storedInstitution = institutionCode || (normalizedInstitutionFilter.length === 1 ? normalizedInstitutionFilter[0] : "ALL");

  await sql`
    INSERT INTO attendance_sessions (
      id,
      institution,
      session_type,
      title,
      session_date,
      source_note,
      communication_audience,
      email_subject,
      personal_message,
      custom_statuses,
      email_response_statuses,
      email_recipient_roles,
      invitation_email_subject,
      invitation_email_body,
      invitation_message,
      invitation_whatsapp_message,
      invitation_email_recipient_roles,
      invitation_whatsapp_template_name,
      invitation_whatsapp_template_language,
      invitation_whatsapp_recipient_roles,
      invitation_attachment_object_key,
      invitation_attachment_file_name,
      invitation_attachment_content_type,
      invitation_attachment_size_bytes,
      institution_filter,
      class_filter,
      registration_filter,
      family_status_filter,
      tag_filter,
      manual_student_ids,
      roster_mode,
      excluded_student_ids,
      responsible_user_id,
      responsible_user_ids,
      visible_to_students,
      auto_lock_date,
      is_locked,
      locked_at,
      locked_by_user_id,
      created_by_user_id,
      created_at,
      updated_at
    )
    VALUES (
      ${sessionId},
      ${storedInstitution},
      ${normalizedSessionType},
      ${storedTitle},
      ${normalizedDate},
      ${clean(sourceNote)},
      ${normalizeCommunicationAudience(communicationAudience)},
      ${clean(emailSubject)},
      ${clean(personalMessage)},
      ${JSON.stringify(normalizedCustomStatuses)}::jsonb,
      ${normalizedEmailResponseStatuses},
      ${normalizedEmailRecipientRoles},
      ${storedInvitationEmailSubject},
      ${storedInvitationEmailBody},
      ${storedInvitationMessage},
      ${storedInvitationWhatsAppMessage},
      ${normalizeAttendanceEmailRecipientRoles(invitationEmailRecipientRoles)},
      ${clean(invitationWhatsAppTemplateName)},
      ${clean(invitationWhatsAppTemplateLanguage) || "he"},
      ${unique((Array.isArray(invitationWhatsAppRecipientRoles) ? invitationWhatsAppRecipientRoles : []).map(clean).filter((value) => ["student", "father", "mother"].includes(value)))},
      ${clean(invitationAttachmentObjectKey) || null},
      ${clean(invitationAttachmentFileName) || null},
      ${clean(invitationAttachmentContentType) || null},
      ${Number(invitationAttachmentSizeBytes) || null},
      ${normalizedInstitutionFilter},
      ${normalizedClassFilter},
      ${normalizedRegistrationFilter},
      ${normalizedFamilyStatusFilter},
      ${normalizedTagFilter},
      ${normalizedManualStudentIds},
      ${normalizedRosterMode},
      ${normalizedExcludedStudentIds},
      ${normalizedResponsibleUserId},
      ${normalizedResponsibleUserIds},
      ${Boolean(visibleToStudents)},
      ${validLockDate(autoLockDate)},
      FALSE,
      NULL,
      NULL,
      ${clean(createdByUserId) || null},
      NOW(),
      NOW()
    )
  `;

  if(messagePresetSourceId) {
    const {ensureAttendanceCalls}=await import('./attendance-calls');
    await ensureAttendanceCalls();
    await sql`INSERT INTO attendance_call_teams(session_id,student_ids)
      SELECT ${sessionId},student_ids FROM attendance_call_teams WHERE session_id=${messagePresetSourceId} ON CONFLICT DO NOTHING`;
  }
  if (messagePresetSourceId) await sql`INSERT INTO attendance_message_presets(id,session_id,channel,payload,fingerprint,created_at,last_used_at)
    SELECT gen_random_uuid()::text,${sessionId},channel,payload,fingerprint,created_at,last_used_at FROM attendance_message_presets
    WHERE session_id=${messagePresetSourceId} ON CONFLICT DO NOTHING`;
  const session = await getAttendanceSessionById(sessionId);
  let launchResult;
  try {
    const [{ ensureAttendanceCalls }, { sendTelegramMessage }] = await Promise.all([
      import('./attendance-calls'), import('./telegram')
    ]);
    const configuredBase = clean(process.env.CRM_BASE_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL || 'crm-cy-nu.vercel.app');
    launchResult = await launchNewMeeting({ session, sql, ensureCalls: ensureAttendanceCalls,
      send: (chatId, text) => sendTelegramMessage(chatId, text, {timeoutMs: 10000, disableLinkPreview: true}),
      baseUrl: configuredBase.startsWith('https://') ? configuredBase : `https://${configuredBase}` });
  } catch { launchResult = {status:'failed'}; }
  await sql`UPDATE attendance_sessions SET launch_result=${JSON.stringify(launchResult)}::jsonb WHERE id=${sessionId}`;
  await syncAttendanceNetworkPresence(sessionId, createdByUserId);
  return getAttendanceSessionById(sessionId);
}

export async function getAttendanceSessionById(sessionId) {
  await initDb();
  const rows = await sql`
    SELECT
      s.id,
      s.institution,
      s.session_type,
      s.title,
      s.session_date,
      s.source_note,
      s.communication_audience,
      s.email_subject,
      s.personal_message,
      s.custom_statuses,
      s.email_response_statuses,
      s.email_recipient_roles,
      s.invitation_email_subject,
      s.invitation_email_body,
      s.invitation_message,
      s.invitation_whatsapp_message,
      s.invitation_email_recipient_roles,
      s.invitation_whatsapp_template_name,
      s.invitation_whatsapp_template_language,
      s.invitation_whatsapp_recipient_roles,
      s.invitation_attachment_object_key,
      s.invitation_attachment_file_name,
      s.invitation_attachment_content_type,
      s.invitation_attachment_size_bytes,
      s.institution_filter,
      s.class_filter,
      s.registration_filter,
      s.family_status_filter,
      s.tag_filter,
      s.manual_student_ids,
      s.roster_mode,
      s.excluded_student_ids,
      s.responsible_user_id,
      s.responsible_user_ids,
      s.visible_to_students,
      NOT attendance_session_is_open(s.is_locked, s.auto_lock_date, s.session_date) AS is_locked,
      s.is_locked AS manually_locked, s.auto_lock_date, s.presence_synced_at, s.presence_sync_result, s.presence_auto_until, s.presence_auto_next_at, s.launch_result,
      s.locked_at,
      s.locked_by_user_id,
      s.created_by_user_id,
      s.created_at,
      s.updated_at,
      u.display_name AS created_by_display_name,
      lu.display_name AS locked_by_display_name,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object('value', au.clerk_user_id, 'label', COALESCE(NULLIF(au.display_name, ''), au.email, au.clerk_user_id), 'email', au.email) ORDER BY au.display_name, au.email)
        FROM app_users au
        WHERE au.clerk_user_id = ANY(COALESCE(s.responsible_user_ids, ARRAY[]::TEXT[]))
           OR (COALESCE(array_length(s.responsible_user_ids, 1), 0) = 0 AND au.clerk_user_id = s.responsible_user_id)
      ), '[]'::jsonb) AS responsible_user_options,
      COALESCE((
        SELECT jsonb_agg(jsonb_build_object('value', t.id, 'label', t.name) ORDER BY t.name)
        FROM student_tags t
        WHERE t.id = ANY(COALESCE(s.tag_filter, ARRAY[]::TEXT[]))
      ), '[]'::jsonb) AS tag_filter_options
    FROM attendance_sessions s
    LEFT JOIN app_users u
      ON u.clerk_user_id = s.created_by_user_id
    LEFT JOIN app_users lu
      ON lu.clerk_user_id = s.locked_by_user_id
    WHERE s.id = ${clean(sessionId)}
    LIMIT 1
  `;
  return mapSessionRow(rows[0] || null);
}

export async function listAttendanceSessions({
  institution = "",
  dateFrom = "",
  dateTo = "",
  responsibleUserIds = [],
  lockState = "",
  query = "",
  institutionFilters = [],
  classFilters = [],
  registrationFilters = [],
  familyStatusFilters = [],
  tagFilters = [],
  limit = 12
} = {}) {
  await initDb();
  const institutionCode = normalizeInstitution(institution);
  const normalizedDateFrom = normalizeSessionDate(dateFrom);
  const normalizedDateTo = normalizeSessionDate(dateTo);
  const normalizedResponsibleUserIds = unique((Array.isArray(responsibleUserIds) ? responsibleUserIds : [responsibleUserIds]).map(clean).filter(Boolean));
  const normalizedQuery = clean(query);
  const normalizedInstitutionFilters = normalizeInstitutionFilters(institutionFilters);
  const normalizedClassFilters = normalizeClassFilters(classFilters);
  const normalizedRegistrationFilters = normalizeRegistrationFilters(registrationFilters);
  const normalizedFamilyStatusFilters = normalizeFamilyStatusFilters(familyStatusFilters);
  const normalizedTagFilters = unique((Array.isArray(tagFilters) ? tagFilters : [tagFilters]).map(clean).filter(Boolean));
  const safeLimit = Math.max(1, Math.min(1000, Number(limit) || 12));
  const rows = await sql(
    `
      SELECT
        s.id,
        s.institution,
        s.session_type,
        s.title,
        s.session_date,
        s.source_note,
        s.communication_audience,
        s.email_subject,
        s.personal_message,
        s.custom_statuses,
        s.email_response_statuses,
        s.email_recipient_roles,
        s.invitation_email_subject,
        s.invitation_email_body,
        s.invitation_message,
        s.invitation_whatsapp_message,
        s.invitation_email_recipient_roles,
        s.invitation_whatsapp_template_name,
        s.invitation_whatsapp_template_language,
        s.invitation_whatsapp_recipient_roles,
        s.invitation_attachment_object_key,
        s.invitation_attachment_file_name,
        s.invitation_attachment_content_type,
        s.invitation_attachment_size_bytes,
        s.institution_filter,
        s.class_filter,
        s.registration_filter,
        s.family_status_filter,
        s.tag_filter,
        s.manual_student_ids,
        s.roster_mode,
        s.excluded_student_ids,
        s.responsible_user_id,
        s.responsible_user_ids,
        s.visible_to_students,
        NOT attendance_session_is_open(s.is_locked, s.auto_lock_date, s.session_date) AS is_locked,
      s.is_locked AS manually_locked, s.auto_lock_date, s.presence_synced_at, s.presence_sync_result, s.presence_auto_until, s.presence_auto_next_at, s.launch_result,
        s.locked_at,
        s.locked_by_user_id,
        s.created_by_user_id,
        s.created_at,
        s.updated_at,
        u.display_name AS created_by_display_name,
        lu.display_name AS locked_by_display_name,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('value', au.clerk_user_id, 'label', COALESCE(NULLIF(au.display_name, ''), au.email, au.clerk_user_id), 'email', au.email) ORDER BY au.display_name, au.email)
          FROM app_users au
          WHERE au.clerk_user_id = ANY(COALESCE(s.responsible_user_ids, ARRAY[]::TEXT[]))
             OR (COALESCE(array_length(s.responsible_user_ids, 1), 0) = 0 AND au.clerk_user_id = s.responsible_user_id)
        ), '[]'::jsonb) AS responsible_user_options,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('value', t.id, 'label', t.name) ORDER BY t.name)
          FROM student_tags t
          WHERE t.id = ANY(COALESCE(s.tag_filter, ARRAY[]::TEXT[]))
        ), '[]'::jsonb) AS tag_filter_options
      FROM attendance_sessions s
      LEFT JOIN app_users u
        ON u.clerk_user_id = s.created_by_user_id
      LEFT JOIN app_users lu
        ON lu.clerk_user_id = s.locked_by_user_id
      WHERE (
        $1 = ''
        OR s.institution = $1
        OR s.institution = 'ALL'
        OR $1 = ANY(COALESCE(s.institution_filter, ARRAY[]::TEXT[]))
      )
        AND (NULLIF($2, '') IS NULL OR s.session_date >= NULLIF($2, '')::date)
        AND (NULLIF($3, '') IS NULL OR s.session_date <= NULLIF($3, '')::date)
        AND (
          cardinality($4::TEXT[]) = 0
          OR COALESCE(s.responsible_user_ids, ARRAY[]::TEXT[]) && $4::TEXT[]
          OR s.responsible_user_id = ANY($4::TEXT[])
        )
        AND (
          $5 = ''
          OR s.title ILIKE '%' || $5 || '%'
          OR s.source_note ILIKE '%' || $5 || '%'
          OR s.id::TEXT ILIKE '%' || $5 || '%'
          OR s.session_type ILIKE '%' || $5 || '%'
        )
        AND (
          cardinality($6::TEXT[]) = 0
          OR s.institution = ANY($6::TEXT[])
          OR COALESCE(s.institution_filter, ARRAY[]::TEXT[]) && $6::TEXT[]
        )
        AND (
          cardinality($7::TEXT[]) = 0
          OR COALESCE(s.class_filter, ARRAY[]::TEXT[]) && $7::TEXT[]
        )
        AND (
          cardinality($8::TEXT[]) = 0
          OR COALESCE(s.registration_filter, ARRAY[]::TEXT[]) && $8::TEXT[]
        )
        AND (
          cardinality($9::TEXT[]) = 0
          OR COALESCE(s.family_status_filter, ARRAY[]::TEXT[]) && $9::TEXT[]
        )
        AND (
          cardinality($10::TEXT[]) = 0
          OR COALESCE(s.tag_filter, ARRAY[]::TEXT[]) && $10::TEXT[]
        )
        AND ($11 = '' OR ($11 = 'active' AND attendance_session_is_open(s.is_locked, s.auto_lock_date, s.session_date))
          OR ($11 = 'archived' AND NOT attendance_session_is_open(s.is_locked, s.auto_lock_date, s.session_date)))
      ORDER BY s.session_date DESC, s.created_at DESC
      LIMIT ${safeLimit}
    `,
    [
      institutionCode,
      normalizedDateFrom,
      normalizedDateTo,
      normalizedResponsibleUserIds,
      normalizedQuery,
      normalizedInstitutionFilters,
      normalizedClassFilters,
      normalizedRegistrationFilters,
      normalizedFamilyStatusFilters,
      normalizedTagFilters,
      ["active", "archived"].includes(lockState) ? lockState : ""
    ]
  );
  return rows.map(mapSessionRow).filter(Boolean);
}

export async function listAttendanceResponsibleUsers() {
  await initDb();
  const rows = await sql`
    SELECT clerk_user_id, display_name, email, role, linked_student_class, linked_student_id, can_call_attendance
    FROM app_users
    WHERE access_status = 'approved'
      AND (
        LOWER(COALESCE(role, '')) IN ('editor', 'admin', 'super_admin')
        OR UPPER(COALESCE(linked_student_class, '')) = 'TEAM'
        OR NULLIF(BTRIM(COALESCE(linked_student_id, '')), '') IS NOT NULL
        OR COALESCE(can_call_attendance, FALSE) = TRUE
      )
    ORDER BY display_name ASC, email ASC
  `;
  return rows.map((row) => ({
    id: clean(row.clerk_user_id),
    displayName: clean(row.display_name) || clean(row.email) || clean(row.clerk_user_id),
    email: clean(row.email),
    role: clean(row.role),
    linkedStudentClass: clean(row.linked_student_class),
    linkedStudentId: clean(row.linked_student_id),
    canCallAttendance: ["editor", "admin", "super_admin"].includes(clean(row.role).toLowerCase())
      || clean(row.linked_student_class).toUpperCase() === "TEAM"
      || Boolean(row.can_call_attendance)
  })).filter((user) => user.id);
}

export async function getAttendanceSummaryReport({
  institution = "",
  dateFrom = "",
  dateTo = "",
  sort = "class_name"
} = {}) {
  await initDb();
  const institutionCode = normalizeInstitution(institution);
  const normalizedDateFrom = normalizeSessionDate(dateFrom);
  const normalizedDateTo = normalizeSessionDate(dateTo);

  if (!institutionCode || !normalizedDateFrom || !normalizedDateTo) {
    return null;
  }

  const [students, sessions, records] = await Promise.all([
    listStudentsForAttendanceInstitution(institutionCode),
    sql(
      `
        SELECT id, session_type, session_date
        FROM attendance_sessions
        WHERE institution = $1
          AND session_date >= $2::date
          AND session_date <= $3::date
        ORDER BY session_date ASC, created_at ASC
      `,
      [institutionCode, normalizedDateFrom, normalizedDateTo]
    ),
    sql(
      `
        SELECT
          r.session_id,
          r.student_id,
          r.status
        FROM attendance_records r
        INNER JOIN attendance_sessions s
          ON s.id = r.session_id
        WHERE s.institution = $1
          AND s.session_date >= $2::date
          AND s.session_date <= $3::date
      `,
      [institutionCode, normalizedDateFrom, normalizedDateTo]
    )
  ]);
  const summarySessions = (sessions || []).filter((session) => isSummaryAttendanceSessionType(session.session_type));

  const sessionsByType = Object.fromEntries(
    ATTENDANCE_SESSION_TYPE_ORDER.map((sessionType) => [
      sessionType,
      {
        sessionType,
        label: ATTENDANCE_SESSION_TYPE_LABELS[sessionType],
        totalSessions: 0
      }
    ])
  );

  for (const session of summarySessions) {
    const sessionType = normalizeAttendanceSessionType(session.session_type);
    if (!sessionType || !sessionsByType[sessionType]) continue;
    sessionsByType[sessionType].totalSessions += 1;
  }

  const recordMap = new Map(
    (records || []).map((record) => [
      `${clean(record.student_id)}:${clean(record.session_id)}`,
      normalizeAttendanceStatus(record.status)
    ])
  );

  const rows = (students || []).map((student) => {
    const byType = Object.fromEntries(
      ATTENDANCE_SESSION_TYPE_ORDER.map((sessionType) => [
        sessionType,
        {
          attended: 0,
          total: sessionsByType[sessionType]?.totalSessions || 0,
          percent: 0,
          displayValue: "0/0"
        }
      ])
    );

    let attendedSessions = 0;

    for (const session of summarySessions) {
      const sessionType = normalizeAttendanceSessionType(session.session_type);
      if (!sessionType || !byType[sessionType]) continue;
      const status = recordMap.get(`${student.id}:${clean(session.id)}`) || "missing";
      if (isAttendedStatus(status)) {
        byType[sessionType].attended += 1;
        attendedSessions += 1;
      }
    }

    for (const sessionType of ATTENDANCE_SESSION_TYPE_ORDER) {
      const cell = byType[sessionType];
      cell.percent = cell.total ? Math.round((cell.attended / cell.total) * 1000) / 10 : 0;
      cell.displayValue = `${cell.attended}/${cell.total}`;
    }

    const totalSessions = summarySessions.length;
    const overallPercent = totalSessions
      ? Math.round((attendedSessions / totalSessions) * 1000) / 10
      : 0;

    return {
      id: student.id,
      label: student.label,
      class: student.class,
      classLabel: student.classLabel,
      firstName: student.firstName,
      lastName: student.lastName,
      byType,
      overall: {
        attended: attendedSessions,
        total: totalSessions,
        percent: overallPercent,
        displayValue: `${attendedSessions}/${totalSessions}`
      }
    };
  }).sort((left, right) => (
    (clean(sort).toLowerCase() === "absence_rate"
      ? Number(left.overall?.percent ?? 0) - Number(right.overall?.percent ?? 0)
      : 0)
    || classSortValue(left.class) - classSortValue(right.class)
    || clean(left.lastName).localeCompare(clean(right.lastName), "he")
    || clean(left.firstName).localeCompare(clean(right.firstName), "he")
    || clean(left.label).localeCompare(clean(right.label), "he")
  ));

  return {
    institution: institutionCode,
    institutionLabel: INSTITUTIONS[institutionCode] || institutionCode || "-",
    dateFrom: normalizedDateFrom,
    dateTo: normalizedDateTo,
    totalStudents: rows.length,
    totalSessions: summarySessions.length,
    sessionTypeTotals: ATTENDANCE_SESSION_TYPE_ORDER.map((sessionType) => sessionsByType[sessionType]),
    rows
  };
}

export async function listStudentsForAttendanceInstitution(input) {
  const institutionCode = typeof input === "string"
    ? normalizeInstitution(input)
    : normalizeInstitution(input?.institution);
  const institutionFilter = typeof input === "object"
    ? normalizeInstitutionFilters(input?.institutionFilter)
    : [];
  const manualStudentIds = typeof input === "object"
    ? unique((Array.isArray(input?.manualStudentIds) ? input.manualStudentIds : [input?.manualStudentIds]).map(clean).filter(Boolean))
    : [];
  const rosterMode = typeof input === "object" && ["filters", "manual", "filters_editable"].includes(clean(input?.rosterMode))
    ? clean(input.rosterMode)
    : (institutionFilter.length || institutionCode ? "filters" : "manual");
  const excludedStudentIds = typeof input === "object"
    ? unique((Array.isArray(input?.excludedStudentIds) ? input.excludedStudentIds : [input?.excludedStudentIds]).map(clean).filter(Boolean))
    : [];
  if (rosterMode === "manual" && !manualStudentIds.length) return [];
  if (rosterMode !== "manual" && !institutionCode && !institutionFilter.length && !manualStudentIds.length) return [];
  const classFilter = typeof input === "object" ? normalizeClassFilters(input?.classFilter) : [];
  const registrationFilter = typeof input === "object" ? normalizeRegistrationFilters(input?.registrationFilter) : [];
  const familyStatusFilter = typeof input === "object" ? normalizeFamilyStatusFilters(input?.familyStatusFilter) : [];
  const tagFilter = typeof input === "object"
    ? unique((Array.isArray(input?.tagFilter) ? input.tagFilter : [input?.tagFilter]).map(clean).filter(Boolean))
    : [];
  const hasAudienceFilter = rosterMode !== "manual" && Boolean(
    institutionFilter.length
    || (institutionCode && institutionCode !== "ALL")
    || classFilter.length
    || registrationFilter.length
    || familyStatusFilter.length
    || tagFilter.length
  );
  let students = rosterMode === "manual"
    ? await listNeonStudentsByFilters({ studentIds: manualStudentIds, attendanceProjection: true })
    : (hasAudienceFilter
      ? await listNeonStudentsByFilters({
          attendanceProjection: true,
          institution: institutionFilter.length ? institutionFilter : (institutionCode && institutionCode !== "ALL" ? [institutionCode] : []),
          class: classFilter,
          registration: registrationFilter,
          famliystatus: familyStatusFilter
        })
      : []);
  if (tagFilter.length && students.length) {
    const rows = await sql`
      SELECT DISTINCT student_id
      FROM student_tag_assignments
      WHERE tag_id = ANY(${tagFilter})
    `;
    const allowedStudentIds = new Set(rows.map((row) => clean(row.student_id)).filter(Boolean));
    students = students.filter((student) => allowedStudentIds.has(clean(student?.id)));
  }
  if (manualStudentIds.length && rosterMode !== "manual") {
    const manualStudents = await listNeonStudentsByFilters({ studentIds: manualStudentIds, attendanceProjection: true });
    const existingIds = new Set(students.map((student) => clean(student?.id)));
    for (const student of manualStudents) {
      if (!existingIds.has(clean(student?.id))) students.push(student);
    }
  }
  if (excludedStudentIds.length) {
    const excluded = new Set(excludedStudentIds);
    students = students.filter((student) => !excluded.has(clean(student?.id)));
  }
  return students.map((student) => {
    const classCode = clean(student?.class).toUpperCase();
    return {
      id: clean(student?.id),
      label: clean(student?.label) || clean(student?.name) || "ללא שם",
      firstName: clean(student?.fullName?.firstName),
      lastName: clean(student?.fullName?.lastName) || getLastName(student),
      class: classCode,
      classLabel: CLASS_LABELS[classCode] || classCode || "-",
      macAddress: clean(student?.macAddress),
      email: student?.email || null,
      fatherName: clean(student?.shmHb),
      motherName: clean(student?.shmHm),
      fatherEmail: student?.fatherEmail || null,
      motherEmail: student?.motherEmail || null,
      phone: student?.phone || null,
      dadPhone: student?.dadPhone || null,
      momPhone: student?.momPhone || null
    };
  }).filter((student) => student.id).sort((left, right) => (
    classSortValue(left.class) - classSortValue(right.class)
    || clean(left.lastName).localeCompare(clean(right.lastName), "he")
    || clean(left.firstName).localeCompare(clean(right.firstName), "he")
    || clean(left.label).localeCompare(clean(right.label), "he")
  ));
}

export async function updateAttendanceSessionManualStudents(sessionId, manualStudentIds = []) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  if (!normalizedSessionId) throw new Error("Missing attendance session id.");
  const session = await getAttendanceSessionById(normalizedSessionId);
  if (!session) throw new Error("Attendance session not found.");
  if (session.isLocked) throw new Error("המפגש נעול. יש להאריך את מועד הנעילה לפני שינוי הרשימה.");
  const normalizedManualStudentIds = unique(
    (Array.isArray(manualStudentIds) ? manualStudentIds : [manualStudentIds])
      .map(clean)
      .filter(Boolean)
  );

  const hasFilters = Boolean(session.institutionFilter?.length || session.classFilter?.length || session.registrationFilter?.length || session.familyStatusFilter?.length || (session.institution && session.institution !== "ALL"));
  const nextRosterMode = session.rosterMode === "manual"
    ? "manual"
    : (hasFilters ? "filters_editable" : "manual");
  await sql`
    UPDATE attendance_sessions
    SET manual_student_ids = ${normalizedManualStudentIds},
        roster_mode = ${nextRosterMode},
        excluded_student_ids = ARRAY[]::TEXT[],
        updated_at = NOW()
    WHERE id = ${normalizedSessionId}
  `;

  return getAttendanceRoster(normalizedSessionId);
}

export async function setAttendanceSessionManualStudent(sessionId, studentId, selected) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  const normalizedStudentId = clean(studentId);
  if (!normalizedSessionId || !normalizedStudentId) throw new Error("Missing attendance student selection.");

  const session = await getAttendanceSessionById(normalizedSessionId);
  if (!session) throw new Error("Attendance session not found.");
  if (session.isLocked) throw new Error("המפגש נעול. יש להאריך את מועד הנעילה לפני שינוי הרשימה.");
  const hasFilters = Boolean(session.institutionFilter?.length || session.classFilter?.length || session.registrationFilter?.length || session.familyStatusFilter?.length || (session.institution && session.institution !== "ALL"));
  const nextMode = selected && hasFilters && session.rosterMode === "filters" ? "filters_editable" : (session.rosterMode || (hasFilters ? "filters_editable" : "manual"));
  await sql`
    UPDATE attendance_sessions
    SET manual_student_ids = CASE
      WHEN ${Boolean(selected)} THEN ARRAY(
        SELECT DISTINCT value
        FROM unnest(COALESCE(manual_student_ids, ARRAY[]::TEXT[]) || ARRAY[${normalizedStudentId}]::TEXT[]) AS value
        WHERE value <> ''
        ORDER BY value
      )
      ELSE array_remove(COALESCE(manual_student_ids, ARRAY[]::TEXT[]), ${normalizedStudentId})
    END,
    excluded_student_ids = CASE
      WHEN ${Boolean(selected)} THEN array_remove(COALESCE(excluded_student_ids, ARRAY[]::TEXT[]), ${normalizedStudentId})
      WHEN ${hasFilters} THEN ARRAY(
        SELECT DISTINCT value
        FROM unnest(COALESCE(excluded_student_ids, ARRAY[]::TEXT[]) || ARRAY[${normalizedStudentId}]::TEXT[]) AS value
        WHERE value <> ''
        ORDER BY value
      )
      ELSE COALESCE(excluded_student_ids, ARRAY[]::TEXT[])
    END,
    roster_mode = ${nextMode},
    updated_at = NOW()
    WHERE id = ${normalizedSessionId}
  `;

  return getAttendanceSessionById(normalizedSessionId);
}

export async function listAttendanceRecordsBySessionId(sessionId) {
  await initDb();
  const session = await getAttendanceSessionById(sessionId);
  const statusLabels = buildAttendanceStatusLabels(session?.customStatuses || []);
  const rows = await sql`
    SELECT
      session_id,
      student_id,
      student_name,
      student_class,
      status,
      note_text,
      presence_source, network_marked_at,
      first_response_text,
      first_response_at,
      first_response_channel,
      marked_by_user_id,
      marked_at,
      created_at,
      updated_at
    FROM attendance_records
    WHERE session_id = ${clean(sessionId)}
    ORDER BY student_name ASC
  `;
  return rows.map((row) => mapRecordRow(row, statusLabels)).filter(Boolean);
}

// Live attendance screens refresh frequently. Keep this query independent from
// getAttendanceRoster(): rebuilding that roster reads every matching student
// (including JSON payload fields) from Neon on every poll.
export async function getAttendanceRosterLiveState(sessionId) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  const sessions = await sql`
    SELECT
      id,
      custom_statuses,
      NOT attendance_session_is_open(is_locked, auto_lock_date, session_date) AS is_locked,
      updated_at
    FROM attendance_sessions
    WHERE id = ${normalizedSessionId}
    LIMIT 1
  `;
  const session = sessions[0];
  if (!session) return null;
  const statusLabels = buildAttendanceStatusLabels(session.custom_statuses || []);
  const rows = await sql`
    SELECT
      session_id, student_id, status, note_text, presence_source,
      network_marked_at, updated_at
    FROM attendance_records
    WHERE session_id = ${normalizedSessionId}
  `;
  return {
    sessionId: clean(session.id),
    isLocked: session.is_locked === true,
    sessionUpdatedAt: session.updated_at || null,
    records: rows.map((row) => {
      const record = mapRecordRow(row, statusLabels);
      return {
        id: record.studentId,
        status: record.status,
        statusLabel: record.statusLabel,
        noteText: record.noteText,
        presenceSource: record.presenceSource,
        networkMarkedAt: record.networkMarkedAt,
        updatedAt: record.updatedAt
      };
    }).filter((record) => record.id)
  };
}

export async function listAttendanceHistoryForStudent(studentId, { limit = 12 } = {}) {
  await initDb();
  const normalizedStudentId = clean(studentId);
  if (!normalizedStudentId) return [];
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 12));
  const rows = await sql(
    `
      SELECT
        r.session_id,
        r.student_id,
        r.student_name,
        r.student_class,
        r.status,
        r.note_text,
        r.marked_by_user_id,
        r.marked_at,
        r.created_at,
        r.updated_at,
        s.institution,
        s.session_type,
        s.title,
        s.session_date,
        s.custom_statuses
      FROM attendance_records r
      INNER JOIN attendance_sessions s
        ON s.id = r.session_id
      WHERE r.student_id = $1
      ORDER BY s.session_date DESC, r.updated_at DESC
      LIMIT ${safeLimit}
    `,
    [normalizedStudentId]
  );

  return rows.map((row) => {
    const statusLabels = buildAttendanceStatusLabels(row.custom_statuses);
    const record = mapRecordRow(row, statusLabels);
    const institution = normalizeInstitution(row.institution);
    return {
      ...record,
      institution,
      institutionLabel: INSTITUTIONS[institution] || institution || "-",
      sessionType: normalizeAttendanceSessionType(row.session_type),
      sessionTitle: clean(row.title) || ATTENDANCE_SESSION_TYPE_LABELS[normalizeAttendanceSessionType(row.session_type)] || "מפגש נוכחות",
      sessionDate: normalizeSessionDate(row.session_date)
    };
  }).filter(Boolean);
}

export async function listOpenAttendanceSessionsForStudent(studentId, { limit = 8, scanLimit = 120 } = {}) {
  await initDb();
  const normalizedStudentId = clean(studentId);
  if (!normalizedStudentId) return [];
  const safeLimit = Math.max(1, Math.min(20, Number(limit) || 8));
  const safeScanLimit = Math.max(safeLimit, Math.min(300, Number(scanLimit) || 120));
  const sessions = await listAttendanceSessions({ limit: safeScanLimit });
  const openSessions = [];

  for (const session of sessions) {
    if (session.isLocked) continue;
    if (!session.visibleToStudents) continue;
    const roster = await getAttendanceRoster(session.id);
    const student = roster?.students?.find((item) => clean(item.id) === normalizedStudentId);
    if (!student) continue;
    openSessions.push({
      session: roster.session,
      student
    });
    if (openSessions.length >= safeLimit) break;
  }

  return openSessions;
}

export async function saveOpenAttendanceRecordForStudent({ sessionId, studentId, status, noteText, markedByUserId }) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  const normalizedStudentId = clean(studentId);
  if (!normalizedSessionId) throw new Error("Missing attendance session id.");
  if (!normalizedStudentId) throw new Error("Missing student id.");
  const roster = await getAttendanceRoster(normalizedSessionId);
  if (!roster) throw new Error("Attendance session not found.");
  if (roster.session.isLocked) throw new Error("המפגש נעול. מנהל צריך לפתוח את הנעילה לפני עדכון סטטוסים.");
  if (!roster.session.visibleToStudents) throw new Error("המפגש לא גלוי לעדכון תלמידים.");
  const student = roster.students.find((item) => clean(item.id) === normalizedStudentId);
  if (!student) throw new Error("המפגש לא פתוח לתלמיד הזה.");

  await saveAttendanceRecord({
    sessionId: normalizedSessionId,
    record: {
      studentId: student.id,
      studentName: student.label,
      studentClass: student.class,
      status,
      noteText
    },
    markedByUserId
  });
}

export async function getAttendanceSummaryForStudent(studentId) {
  await initDb();
  const normalizedStudentId = clean(studentId);
  if (!normalizedStudentId) {
    return {
      totalSessions: 0,
      attendedSessions: 0,
      found: 0,
      available: 0,
      missing: 0,
      onTheWay: 0,
      unavailable: 0,
      attendancePercent: 0
    };
  }

  const rows = await sql`
    SELECT
      COUNT(*)::int AS total_sessions,
      COUNT(*) FILTER (WHERE status = 'found')::int AS found_count,
      COUNT(*) FILTER (WHERE status = 'available')::int AS available_count,
      COUNT(*) FILTER (WHERE status = 'missing')::int AS missing_count,
      COUNT(*) FILTER (WHERE status = 'on_the_way')::int AS on_the_way_count,
      COUNT(*) FILTER (WHERE status = 'unavailable')::int AS unavailable_count
    FROM attendance_records
    WHERE student_id = ${normalizedStudentId}
  `;

  const row = rows[0] || {};
  const totalSessions = Number(row.total_sessions || 0);
  const found = Number(row.found_count || 0);
  const available = Number(row.available_count || 0);
  const missing = Number(row.missing_count || 0);
  const onTheWay = Number(row.on_the_way_count || 0);
  const unavailable = Number(row.unavailable_count || 0);
  const attendedSessions = found + available + onTheWay;
  const attendancePercent = totalSessions
    ? Math.round((attendedSessions / totalSessions) * 1000) / 10
    : 0;

  return {
    totalSessions,
    attendedSessions,
    found,
    available,
    missing,
    onTheWay,
    unavailable,
    attendancePercent
  };
}

export async function getAttendanceRoster(sessionId) {
  const session = await getAttendanceSessionById(sessionId);
  if (!session) return null;
  const statusLabels = buildAttendanceStatusLabels(session.customStatuses);
  const [students, records] = await Promise.all([
    listStudentsForAttendanceInstitution({
      institution: session.institution,
      institutionFilter: session.institutionFilter,
      classFilter: session.classFilter,
      registrationFilter: session.registrationFilter,
      familyStatusFilter: session.familyStatusFilter,
      tagFilter: session.tagFilter,
      manualStudentIds: session.manualStudentIds,
      rosterMode: session.rosterMode,
      excludedStudentIds: session.excludedStudentIds
    }),
    listAttendanceRecordsBySessionId(session.id)
  ]);
  const recordMap = new Map(records.map((record) => [record.studentId, record]));
  const rosterStudents = students.map((student) => {
    const existing = recordMap.get(student.id);
    const status = normalizeAttendanceStatus(existing?.status || "missing");
    return {
      ...student,
      status,
      statusLabel: statusLabels[status] || status,
      noteText: clean(existing?.noteText),
      presenceSource: existing?.presenceSource || "",
      networkMarkedAt: existing?.networkMarkedAt || null,
      hasSavedRecord: Boolean(existing)
    };
  });
  return {
    session,
    students: rosterStudents,
    stats: buildAttendanceStats(rosterStudents, students.length, statusLabels)
  };
}

export async function listTodayAttendanceSessionsForAgent({ date = "" } = {}) {
  const targetDate = normalizeSessionDate(date) || new Date().toISOString().slice(0, 10);
  const sessions = await listAttendanceSessions({
    dateFrom: targetDate,
    dateTo: targetDate,
    limit: 24
  });

  const items = [];
  for (const session of sessions) {
    const roster = await getAttendanceRoster(session.id);
    if (!roster) continue;

    const recentFoundRows = await sql`
      SELECT student_name
      FROM attendance_records
      WHERE session_id = ${session.id}
        AND status = 'found'
        AND updated_at::date = ${targetDate}::date
      ORDER BY updated_at DESC
      LIMIT 8
    `;

    const totalStudents = Number(roster.stats?.totalStudents || roster.students.length || 0);
    const foundCount = Number(roster.stats?.found || 0);
    const missingCount = Number(roster.stats?.missing || 0);
    const missingPercent = totalStudents
      ? Math.round((missingCount / totalStudents) * 100)
      : 0;

    items.push({
      id: session.id,
      title: session.displayTitle || session.title || session.sessionTypeLabel || "מפגש נוכחות",
      sessionTypeLabel: session.sessionTypeLabel || "",
      sessionDate: session.sessionDate,
      institutionLabel: session.institutionLabel,
      foundCount,
      totalStudents,
      missingCount,
      missingPercent,
      recentFoundNames: recentFoundRows.map((row) => clean(row.student_name)).filter(Boolean),
      sessionUrl: `/attendance/${encodeURIComponent(session.id)}`,
      pdfUrls: {
        className: `/api/attendance/${encodeURIComponent(session.id)}/pdf?sort=class_name`,
        status: `/api/attendance/${encodeURIComponent(session.id)}/pdf?sort=status`
      }
    });
  }

  return items;
}

export function buildAttendanceStats(records, totalStudents = 0, statusLabels = ATTENDANCE_STATUS_LABELS) {
  const counts = {
    totalStudents: Math.max(0, Number(totalStudents) || 0),
    filledRecords: 0,
    found: 0,
    available: 0,
    missing: 0,
    on_the_way: 0,
    unavailable: 0,
    customStatuses: []
  };
  const customCounts = new Map();

  for (const record of records || []) {
    const status = normalizeAttendanceStatus(record?.status);
    counts.filledRecords += 1;
    if (Object.prototype.hasOwnProperty.call(counts, status)) {
      counts[status] = (counts[status] || 0) + 1;
    } else {
      customCounts.set(status, (customCounts.get(status) || 0) + 1);
    }
  }

  counts.customStatuses = Array.from(customCounts.entries()).map(([value, count]) => ({
    value,
    label: statusLabels[value] || value,
    count
  }));

  return counts;
}

export async function syncAttendanceSessionStudents(sessionId) {
  await initDb();
  const session = await getAttendanceSessionById(sessionId);
  if (!session) throw new Error("Attendance session not found.");
  if (session.isLocked) throw new Error("המפגש נעול. יש להאריך את מועד הנעילה לפני שינוי הרשימה.");

  const students = await listStudentsForAttendanceInstitution({
    institution: session.institution,
    institutionFilter: session.institutionFilter,
    classFilter: session.classFilter,
    registrationFilter: session.registrationFilter,
    familyStatusFilter: session.familyStatusFilter,
    tagFilter: session.tagFilter,
    manualStudentIds: session.manualStudentIds,
    rosterMode: session.rosterMode,
    excludedStudentIds: session.excludedStudentIds
  });
  const studentIds = unique(students.map((student) => clean(student.id)));

  if (studentIds.length) {
    await sql`
      DELETE FROM attendance_records
      WHERE session_id = ${session.id}
        AND NOT (student_id = ANY(${studentIds}))
    `;
  } else {
    await sql`
      DELETE FROM attendance_records
      WHERE session_id = ${session.id}
    `;
  }

  await sql`
    UPDATE attendance_sessions
    SET updated_at = NOW()
    WHERE id = ${session.id}
  `;

  return getAttendanceRoster(session.id);
}

export async function updateAttendanceSessionMessaging(sessionId, {
  emailSubject = "",
  personalMessage = "",
  emailResponseStatuses = [],
  emailRecipientRoles = DEFAULT_ATTENDANCE_EMAIL_RECIPIENT_ROLES
} = {}) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  if (!normalizedSessionId) throw new Error("Missing attendance session id.");
  const current = await getAttendanceSessionById(normalizedSessionId);
  const currentCustomStatuses = current?.customStatuses || [];

  await sql`
    UPDATE attendance_sessions
    SET
      email_subject = ${clean(emailSubject)},
      personal_message = ${clean(personalMessage)},
      email_response_statuses = ${normalizeAttendanceStatusFilters(emailResponseStatuses, currentCustomStatuses)},
      email_recipient_roles = ${normalizeAttendanceEmailRecipientRoles(emailRecipientRoles)},
      updated_at = NOW()
    WHERE id = ${normalizedSessionId}
  `;

  return getAttendanceSessionById(normalizedSessionId);
}

export async function updateAttendanceSessionInvitation(sessionId, {
  title = "",
  invitationMessage = "",
  invitationWhatsAppMessage = "",
  emailSubject = "",
  emailBody = "",
  emailRecipientRoles = DEFAULT_ATTENDANCE_EMAIL_RECIPIENT_ROLES,
  whatsappTemplateName = "",
  whatsappTemplateLanguage = "he",
  whatsappRecipientRoles = ["student"],
  attachment = null,
  removeAttachment = false
} = {}) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  if (!normalizedSessionId) throw new Error("Missing attendance session id.");
  const current = await getAttendanceSessionById(normalizedSessionId);
  if (!current) throw new Error("Attendance session not found.");
  const nextTitle = clean(title) || clean(current.title) || clean(current.displayTitle);
  const nextInvitationMessage = clean(invitationMessage) || clean(current.invitationMessage || current.invitationEmailBody || current.sourceNote);
  const nextWhatsAppMessage = clean(invitationWhatsAppMessage) || clean(current.invitationWhatsAppMessage) || nextInvitationMessage;
  const nextEmailSubject = clean(emailSubject) || clean(current.invitationEmailSubject) || nextTitle;
  const nextEmailBody = clean(invitationMessage) || clean(emailBody) || nextInvitationMessage;
  const roles = unique((Array.isArray(whatsappRecipientRoles) ? whatsappRecipientRoles : [whatsappRecipientRoles]).map(clean).filter((value) => ["student", "father", "mother"].includes(value)));
  const attachmentValues = attachment && clean(attachment.objectKey)
    ? {
        objectKey: clean(attachment.objectKey),
        fileName: clean(attachment.fileName),
        contentType: clean(attachment.contentType),
        sizeBytes: Number(attachment.sizeBytes) || 0
      }
    : null;
  if (removeAttachment) {
    await sql`
      UPDATE attendance_sessions
      SET title = ${nextTitle},
          invitation_email_subject = ${nextEmailSubject},
          invitation_email_body = ${nextEmailBody},
          invitation_message = ${nextInvitationMessage},
          invitation_whatsapp_message = ${nextWhatsAppMessage},
          source_note = ${nextInvitationMessage},
          invitation_email_recipient_roles = ${normalizeAttendanceEmailRecipientRoles(emailRecipientRoles)},
          invitation_whatsapp_template_name = ${clean(whatsappTemplateName)},
          invitation_whatsapp_template_language = ${clean(whatsappTemplateLanguage) || "he"},
          invitation_whatsapp_recipient_roles = ${roles},
          invitation_attachment_object_key = NULL,
          invitation_attachment_file_name = NULL,
          invitation_attachment_content_type = NULL,
          invitation_attachment_size_bytes = NULL,
          updated_at = NOW()
      WHERE id = ${normalizedSessionId}
    `;
  } else if (attachmentValues) {
    await sql`
      UPDATE attendance_sessions
      SET title = ${nextTitle},
          invitation_email_subject = ${nextEmailSubject},
          invitation_email_body = ${nextEmailBody},
          invitation_message = ${nextInvitationMessage},
          invitation_whatsapp_message = ${nextWhatsAppMessage},
          source_note = ${nextInvitationMessage},
          invitation_email_recipient_roles = ${normalizeAttendanceEmailRecipientRoles(emailRecipientRoles)},
          invitation_whatsapp_template_name = ${clean(whatsappTemplateName)},
          invitation_whatsapp_template_language = ${clean(whatsappTemplateLanguage) || "he"},
          invitation_whatsapp_recipient_roles = ${roles},
          invitation_attachment_object_key = ${attachmentValues.objectKey},
          invitation_attachment_file_name = ${attachmentValues.fileName},
          invitation_attachment_content_type = ${attachmentValues.contentType},
          invitation_attachment_size_bytes = ${attachmentValues.sizeBytes},
          updated_at = NOW()
      WHERE id = ${normalizedSessionId}
    `;
  } else {
    await sql`
      UPDATE attendance_sessions
      SET title = ${nextTitle},
          invitation_email_subject = ${nextEmailSubject},
          invitation_email_body = ${nextEmailBody},
          invitation_message = ${nextInvitationMessage},
          invitation_whatsapp_message = ${nextWhatsAppMessage},
          source_note = ${nextInvitationMessage},
          invitation_email_recipient_roles = ${normalizeAttendanceEmailRecipientRoles(emailRecipientRoles)},
          invitation_whatsapp_template_name = ${clean(whatsappTemplateName)},
          invitation_whatsapp_template_language = ${clean(whatsappTemplateLanguage) || "he"},
          invitation_whatsapp_recipient_roles = ${roles},
          updated_at = NOW()
      WHERE id = ${normalizedSessionId}
    `;
  }
  return getAttendanceSessionById(normalizedSessionId);
}

export async function updateAttendanceSessionDetails(sessionId, {
  title,
  sourceNote,
  communicationAudience,
  sessionType,
  sessionDate,
  autoLockDate,
  responsibleUserId,
  responsibleUserIds,
  visibleToStudents,
  tagFilter
} = {}) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  if (!normalizedSessionId) throw new Error("Missing attendance session id.");
  const current = await getAttendanceSessionById(normalizedSessionId);
  if (!current) throw new Error("Attendance session not found.");

  const nextSessionType = sessionType === undefined
    ? current.sessionType
    : normalizeAttendanceSessionType(sessionType);
  if (!nextSessionType) throw new Error("בחר סוג מפגש תקין.");

  const nextSessionDate = sessionDate === undefined
    ? current.sessionDate
    : normalizeSessionDate(sessionDate);
  if (!nextSessionDate) throw new Error("בחר תאריך תקין למפגש.");

  const nextTitle = title === undefined ? current.title : clean(title);
  const nextSourceNote = sourceNote === undefined ? current.sourceNote : clean(sourceNote);
  const nextCommunicationAudience = communicationAudience === undefined
    ? current.communicationAudience
    : normalizeCommunicationAudience(communicationAudience);
  const nextResponsibleUserIds = responsibleUserIds === undefined && responsibleUserId === undefined
    ? current.responsibleUserIds || []
    : unique([
      ...(Array.isArray(responsibleUserIds) ? responsibleUserIds : [responsibleUserIds]),
      responsibleUserId
    ].map(clean).filter(Boolean));
  const nextResponsibleUserId = nextResponsibleUserIds[0] || null;
  const nextVisibleToStudents = visibleToStudents === undefined
    ? Boolean(current.visibleToStudents)
    : Boolean(visibleToStudents);
  const nextTagFilter = tagFilter === undefined
    ? current.tagFilter || []
    : unique((Array.isArray(tagFilter) ? tagFilter : [tagFilter]).map(clean).filter(Boolean));

  await sql`
    UPDATE attendance_sessions
    SET
      title = ${nextTitle || ATTENDANCE_SESSION_TYPE_LABELS[nextSessionType]},
      source_note = ${nextSourceNote},
      communication_audience = ${nextCommunicationAudience},
      session_type = ${nextSessionType},
      session_date = ${nextSessionDate},
      auto_lock_date = ${autoLockDate === undefined ? current.customLockDate || null : validLockDate(autoLockDate)},
      responsible_user_id = ${nextResponsibleUserId},
      responsible_user_ids = ${nextResponsibleUserIds},
      visible_to_students = ${nextVisibleToStudents},
      tag_filter = ${nextTagFilter},
      updated_at = NOW()
    WHERE id = ${normalizedSessionId}
  `;

  return getAttendanceSessionById(normalizedSessionId);
}

export async function updateAttendanceSessionCustomStatuses(sessionId, { customStatuses = [] } = {}) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  if (!normalizedSessionId) throw new Error("Missing attendance session id.");
  const normalizedCustomStatuses = normalizeAttendanceCustomStatuses(customStatuses);
  const current = await getAttendanceSessionById(normalizedSessionId);
  if (!current) throw new Error("Attendance session not found.");

  await sql`
    UPDATE attendance_sessions
    SET
      custom_statuses = ${JSON.stringify(normalizedCustomStatuses)}::jsonb,
      email_response_statuses = ${normalizeAttendanceStatusFilters(current.emailResponseStatuses, normalizedCustomStatuses)},
      updated_at = NOW()
    WHERE id = ${normalizedSessionId}
  `;

  return getAttendanceSessionById(normalizedSessionId);
}

export async function setAttendanceSessionLocked(sessionId, { locked = false, lockedByUserId = "" } = {}) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  if (!normalizedSessionId) throw new Error("Missing attendance session id.");
  const current = await getAttendanceSessionById(normalizedSessionId);
  if (!current) throw new Error("Attendance session not found.");
  const shouldLock = Boolean(locked);
  const validLockedByUserId = shouldLock ? await resolveMarkedByUserId(lockedByUserId) : null;

  await sql`
    UPDATE attendance_sessions
    SET
      auto_lock_date = CASE WHEN NOT ${shouldLock} AND COALESCE(auto_lock_date, session_date + 3) <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jerusalem')::date
        THEN (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Jerusalem')::date + 3 ELSE auto_lock_date END,
      is_locked = ${shouldLock},
      locked_at = ${shouldLock ? new Date() : null},
      locked_by_user_id = ${validLockedByUserId},
      updated_at = NOW()
    WHERE id = ${normalizedSessionId}
  `;

  return getAttendanceSessionById(normalizedSessionId);
}

export async function saveAttendanceRecord({ sessionId, record, markedByUserId }) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  if (!normalizedSessionId) throw new Error("Missing attendance session id.");
  const session = await getAttendanceSessionById(normalizedSessionId);
  if (!session) throw new Error("Attendance session not found.");
  if (session.isLocked) throw new Error("המפגש נעול. מנהל צריך לפתוח את הנעילה לפני עדכון סטטוסים.");
  const studentId = clean(record?.studentId);
  if (!studentId) throw new Error("Missing student id.");
  const status = normalizeAttendanceStatus(record?.status);
  const studentName = clean(record?.studentName) || "ללא שם";
  const studentClass = clean(record?.studentClass).toUpperCase();
  const noteText = clean(record?.noteText);
  const validMarkedByUserId = await resolveMarkedByUserId(markedByUserId);

  await sql`
    INSERT INTO attendance_records (
      session_id,
      student_id,
      student_name,
      student_class,
      status,
      note_text,
      marked_by_user_id,
      marked_at,
      created_at,
      updated_at
    )
    VALUES (
      ${normalizedSessionId},
      ${studentId},
      ${studentName},
      ${studentClass},
      ${status},
      ${noteText},
      ${validMarkedByUserId},
      NOW(),
      NOW(),
      NOW()
    )
    ON CONFLICT (session_id, student_id)
    DO UPDATE SET
      student_name = EXCLUDED.student_name,
      student_class = EXCLUDED.student_class,
      presence_source = CASE WHEN attendance_records.status IS DISTINCT FROM EXCLUDED.status THEN 'manual' ELSE attendance_records.presence_source END,
      status = EXCLUDED.status,
      note_text = EXCLUDED.note_text,
      marked_by_user_id = EXCLUDED.marked_by_user_id,
      marked_at = NOW(),
      updated_at = NOW()
  `;

  await sql`
    UPDATE attendance_sessions
    SET updated_at = NOW()
    WHERE id = ${normalizedSessionId}
  `;
}

export async function saveAttendanceRecords({ sessionId, records, markedByUserId }) {
  for (const record of records || []) {
    const studentId = clean(record?.studentId);
    if (!studentId) continue;
    await saveAttendanceRecord({ sessionId, record, markedByUserId });
  }
}

export async function deleteAttendanceSession(sessionId) {
  await initDb();
  const normalizedSessionId = clean(sessionId);
  if (!normalizedSessionId) throw new Error("Missing attendance session id.");

  await sql`
    DELETE FROM attendance_sessions
    WHERE id = ${normalizedSessionId}
  `;
}

export async function syncAttendanceNetworkPresence(sessionId, markedByUserId = "", automatic = false) {
  await initDb();
  const actor = await resolveMarkedByUserId(markedByUserId);
  return syncNetworkPresence({ sessionId: clean(sessionId), sql, loadRoster: getAttendanceRoster, markedByUserId: actor, automatic });
}

export async function setAttendancePresenceAutomatic(sessionId, enabled) {
  await initDb();
  return setAutomaticPresence({ sql, sessionId: clean(sessionId), enabled });
}

export async function runAttendancePresenceAutomatic(sessionId = null) {
  await initDb();
  return runAutomaticPresence({ sql, sessionId, sync: sessionId => syncAttendanceNetworkPresence(sessionId, "", true) });
}

export async function listAttendanceMessagePresets(sessionId) {
  await initDb();
  return sql`SELECT id,channel,payload,created_at,last_used_at FROM attendance_message_presets
    WHERE session_id=${clean(sessionId)} ORDER BY last_used_at DESC,id DESC LIMIT 100`;
}
export async function getAttendanceMessagePreset(sessionId,id) {
  await initDb();
  const rows=await sql`SELECT id,channel,payload FROM attendance_message_presets WHERE session_id=${clean(sessionId)} AND id=${clean(id)}`;
  return rows[0]||null;
}
export async function recordAttendanceMessagePreset(sessionId,channel,payload) {
  await initDb();
  return saveMessagePreset(sql,clean(sessionId),channel,payload);
}
