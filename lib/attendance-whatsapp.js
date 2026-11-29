import { verifiedAttendanceTemplateSnapshot } from "./attendance-template-snapshot.mjs";
import { cachedWhatsAppTemplates, templateRetrySeconds } from "./whatsapp-template-cache.js";
import { randomUUID } from "node:crypto";
import { ensureDbFeature, sql } from "./db";
import {
  buildAttendanceStatusLabels,
  getAttendanceRoster,
  normalizeAttendanceStatus,
  saveAttendanceRecord
} from "./attendance";
import { getNeonStudentById } from "./neon-students";
import { coexistenceWhatsAppConfig } from "./whatsapp-channel-config.mjs";
import { attendanceReplyDate, linkAttendanceWhatsAppMessage, resolveAttendanceWhatsAppText, saveAttendanceWhatsAppReply } from "./attendance-whatsapp-replies.js";

const TEMPLATE_NAME = "attendance_status_update_v1";
const PARENT_TEMPLATE_NAME = "attendance_parent_status_update_v1";
const PARENT_MEETING_TEMPLATE_NAME = "parent_meeting_response_v1";
const PARENT_MEETING_IMAGE_TEMPLATE_NAME = "parent_meeting_image_response_v1";
const GENERAL_TEMPLATE_NAME = "general_person_response_v1";
const GENERAL_IMAGE_TEMPLATE_NAME = "general_person_image_response_v1";
const TEMPLATE_LANGUAGE = "he";

function clean(value) {
  return String(value || "").trim();
}

function isInvitationTemplateName(value) {
  const name = clean(value).toLowerCase();
  return name.startsWith("general_meeting_invitation") || name.includes("meeting_invitation");
}

export function templateHeaderMediaType(template) {
  const format = clean(
    template?.headerFormat ||
      template?.header?.format ||
      template?.header?.mediaType ||
      template?.mediaType,
  ).toUpperCase();
  if (format === "IMAGE") return "image";
  if (format === "DOCUMENT") return "document";

  // Some Dualhook responses only expose the approved template name. Keep the
  // fallback here so a media template can never be sent with an UNKNOWN header.
  const name = clean(template?.name || template?.templateName).toLowerCase();
  if (name.includes("image")) return "image";
  if (name.includes("document") || name.includes("pdf")) return "document";

  return "";
}

function unique(values) {
  return Array.from(new Set((Array.isArray(values) ? values : [values]).map(clean).filter(Boolean)));
}

function normalizePhone(value, callingCode = "", international = false) {
  const raw = clean(value);
  let digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  const explicitInternational = raw.startsWith("+") || digits.startsWith("00");
  if (digits.startsWith("00")) digits = digits.slice(2);
  const country = clean(callingCode).replace(/\D/g, "").replace(/^00/, "");
  if (country && !/^[1-9]\d{0,2}$/.test(country)) return "";

  if (!explicitInternational && country) {
    if (country === "972") {
      if (digits.startsWith("972")) digits = digits.slice(3);
      digits = `972${digits.replace(/^0/, "")}`;
    } else {
      // The country code is stored separately from the national number.
      // Also accept an already international value without adding it twice.
      const alreadyPrefixed = digits.startsWith(country)
        && (country === "1" ? digits.length === 11 : digits.length > 10);
      if (!alreadyPrefixed) digits = `${country}${digits}`;
    }
  } else if (!explicitInternational && !international) {
    if (digits.startsWith("0")) digits = `972${digits.slice(1)}`;
    else if (!digits.startsWith("972") && [8, 9].includes(digits.length)) digits = `972${digits}`;
  } else if (international && !explicitInternational && digits.startsWith("0")) {
    // Keep local Israeli inputs accepted by older callers and response tests.
    digits = `972${digits.slice(1)}`;
  }
  // A UI may store +972 alongside a local 0, or +972 (0) in one string.
  if (digits.startsWith("9720")) digits = `972${digits.slice(4)}`;
  if (digits.startsWith("972")) return /^972[1-9]\d{7,8}$/.test(digits) ? digits : "";
  return /^[1-9]\d{7,14}$/.test(digits) ? digits : "";
}

function phoneValue(field) {
  if (!field) return "";
  if (typeof field === "string" || typeof field === "number") return normalizePhone(field);
  return normalizePhone(
    field.primaryPhoneNumber || field.number,
    field.primaryPhoneCallingCode || field.callingCode
  );
}

export function recipientPhones(student, roles) {
  const options = {
    student: { value: phoneValue(student?.phone || student?.studentPhone), label: [clean(student?.title), clean(student?.label)].filter(Boolean).join(" "), role: "student" },
    father: { value: phoneValue(student?.dadPhone || student?.fatherPhone), label: [clean(student?.fatherTitle), clean(student?.shmHb || student?.fatherName)].filter(Boolean).join(" "), role: "father" },
    mother: { value: phoneValue(student?.momPhone || student?.motherPhone), label: [clean(student?.motherTitle), clean(student?.shmHm || student?.motherName)].filter(Boolean).join(" "), role: "mother" }
  };
  const seen = new Set();
  return unique(roles).map((role) => options[role]).filter((item) => {
    if (!item?.value || seen.has(item.value)) return false;
    seen.add(item.value);
    return true;
  });
}

export function countAttendanceWhatsAppRecipients(students, roles) {
  const recipients = new Set();
  for (const student of Array.isArray(students) ? students : []) {
    for (const recipient of recipientPhones(student, roles)) recipients.add(recipient.value);
  }
  return recipients.size;
}

let tokenTableReady;
async function ensureTokenTable() {
  if (!tokenTableReady) tokenTableReady = ensureDbFeature("attendance-whatsapp-tokens","20261027_1",async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS attendance_whatsapp_response_tokens (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
        student_id TEXT NOT NULL,
        recipient_phone TEXT NOT NULL,
        recipient_role TEXT,
        status TEXT NOT NULL,
        created_by_user_id TEXT REFERENCES app_users(clerk_user_id),
        dispatch_id TEXT,
        message_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        used_at TIMESTAMPTZ
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_attendance_wa_tokens_session ON attendance_whatsapp_response_tokens (session_id, created_at DESC)`;
    await sql`ALTER TABLE attendance_whatsapp_response_tokens ADD COLUMN IF NOT EXISTS dispatch_id TEXT`;
    await sql`ALTER TABLE attendance_whatsapp_response_tokens ADD COLUMN IF NOT EXISTS message_id TEXT`;
    await sql`CREATE INDEX IF NOT EXISTS idx_attendance_wa_tokens_message ON attendance_whatsapp_response_tokens (message_id, recipient_phone)`;
  });
  try { await tokenTableReady; } catch (error) { tokenTableReady = null; throw error; }
}

async function createResponseToken({ sessionId, studentId, phone, role, status, createdByUserId, dispatchId = "" }) {
  await ensureTokenTable();
  const id = randomUUID();
  await sql`
    INSERT INTO attendance_whatsapp_response_tokens
      (id, session_id, student_id, recipient_phone, recipient_role, status, created_by_user_id, dispatch_id)
    VALUES
      (${id}, ${clean(sessionId)}, ${clean(studentId)}, ${clean(phone)}, ${clean(role)}, ${normalizeAttendanceStatus(status)}, ${clean(createdByUserId) || null}, ${dispatchId || null})
  `;
  return `attendance:${id}`;
}

export async function sendTemplate(payload) {
  const config = coexistenceWhatsAppConfig();
  const response = await fetch(config.messagesUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const details = data?.error?.error_data?.details || data?.error?.error_user_msg;
    throw new Error([clean(data?.error?.message), clean(details)].filter(Boolean).join(" — ") || `WhatsApp send failed (${response.status})`);
  }
  if (!clean(data?.messages?.[0]?.id)) throw new Error("ספק WhatsApp לא החזיר מזהה הודעה. השליחה לא אושרה.");
  return data;
}

export async function uploadAttendanceWhatsAppImage(file) {
  if (!file || typeof file.arrayBuffer !== "function" || !file.size) return "";
  const config = coexistenceWhatsAppConfig();
  const mimeType = clean(file.type).toLowerCase();
  if (!["image/jpeg", "image/png", "application/pdf"].includes(mimeType)) throw new Error("אפשר לצרף תמונת JPG, PNG או PDF בלבד.");
  if (file.size > 30 * 1024 * 1024) throw new Error("גודל הקובץ המרבי הוא 30MB.");
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("file", file, clean(file.name) || "attendance-image");
  const response = await fetch(`${config.baseUrl}/${config.version}/${config.phoneNumberId}/media`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.accessToken}` },
    body: form
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !clean(data?.id)) throw new Error(clean(data?.error?.message) || "העלאת הקובץ ל-WhatsApp נכשלה.");
  return clean(data.id);
}

export async function sendAttendanceSessionWhatsApp({
  sessionId,
  personalMessage = "",
  responseStatuses = [],
  targetStatuses = [],
  recipientRoles = [],
  testPhone = "",
  testStudentId = "",
  imageUrl = "",
  imageId = "",
  useGenericTemplate = false,
  createdByUserId = ""
}) {
  const roster = await getAttendanceRoster(sessionId);
  if (!roster) throw new Error("המפגש לא נמצא.");
  const labels = buildAttendanceStatusLabels(roster.session.customStatuses);
  const isParentAudience = ["parents", "parent_meeting"].includes(roster.session.communicationAudience);
  const isDirectParentMeeting = roster.session.communicationAudience === "parent_meeting";
  const hasImage = Boolean(clean(imageId) || clean(imageUrl));
  if (hasImage && !useGenericTemplate && !isDirectParentMeeting) {
    throw new Error("תמונה נתמכת בתבנית הכללית או בתבנית פגישה ישירה עם ההורים.");
  }
  const statuses = unique(responseStatuses).map(normalizeAttendanceStatus).filter((value) => labels[value]);
  if (statuses.length !== 2) throw new Error("לשליחת WhatsApp יש לבחור בדיוק שני סטטוסים לעדכון.");
  const sendStatuses = unique(targetStatuses).map(normalizeAttendanceStatus).filter((value) => labels[value]);
  let students = roster.students.filter((student) => !sendStatuses.length || sendStatuses.includes(normalizeAttendanceStatus(student.status)));
  if (clean(testStudentId)) students = students.filter((student) => clean(student.id) === clean(testStudentId));
  if (!students.length) throw new Error("לא נמצאו תלמידים מתאימים לשליחה.");

  const templateName = useGenericTemplate
    ? (hasImage ? GENERAL_IMAGE_TEMPLATE_NAME : GENERAL_TEMPLATE_NAME)
    : isDirectParentMeeting
      ? (hasImage ? PARENT_MEETING_IMAGE_TEMPLATE_NAME : PARENT_MEETING_TEMPLATE_NAME)
      : (isParentAudience ? PARENT_TEMPLATE_NAME : TEMPLATE_NAME);
  const templates = await listWhatsAppCoexistenceApprovedTemplates();
  const template = templates.find((item) => item.name === templateName && item.language === TEMPLATE_LANGUAGE);
  if (!template) throw new Error(`תבנית WhatsApp מאושרת אינה זמינה: ${templateName}. ניתן לבחור תבנית באזור השליחה הנפרדת.`);
  if (!template.bodyText) throw new Error("הספק לא החזיר את גוף התבנית המאושרת. רענן את התבניות לפני השליחה.");
  const buttons = template.buttons.filter((button) => ["QUICK_REPLY", "QUICK_REPLY_BUTTON"].includes(button.type));
  if (buttons.length !== 2) throw new Error("התבנית המאושרת אינה כוללת בדיוק שני כפתורי עדכון. יש להשתמש בשליחה הנפרדת לפי תבנית.");
  if (Boolean(template.requiresMedia) !== hasImage || (hasImage && templateHeaderMediaType(template) !== "image")) {
    throw new Error("התמונה אינה תואמת לכותרת התבנית המאושרת.");
  }
  const errors = [];
  let sent = 0;
  let failed = 0;
  let missingPhones = 0;
  for (const rosterStudent of students) {
    const student = await getNeonStudentById(rosterStudent.id);
    if (!student) continue;
    const effectiveRoles = isParentAudience ? ["father", "mother"] : ["student"];
    const recipients = clean(testPhone)
      ? [{ value: normalizePhone(testPhone), label: "בדיקה", role: "test" }]
      : recipientPhones(student, effectiveRoles);
    if (!recipients.length) { missingPhones += 1; continue; }
    for (const recipient of recipients) {
      try {
        const payloads = await Promise.all(statuses.map((status) => createResponseToken({
          sessionId: roster.session.id,
          studentId: student.id,
          phone: recipient.value,
          role: recipient.role,
          status,
          createdByUserId
        })));
        const bodyParameters = templateParameters(template, {
          recipient,
          student: { ...student, label: clean(student.label) || clean(rosterStudent.label) },
          session: roster.session,
          responseStatusLabels: statuses.map((status) => labels[status])
        }, template.parameterDefinitions.map((definition) => {
          const source = clean(definition.source);
          return source === "free"
            ? { source: "literal", value: clean(personalMessage) || "נשמח לעדכון הסטטוס." }
            : { source };
        }));
        const components = [{
          type: "body",
          parameters: templateBodyParameters(template, bodyParameters)
        }];
        if (hasImage) {
          components.unshift({
            type: "header",
            parameters: [{ type: "image", image: clean(imageId) ? { id: clean(imageId) } : { link: clean(imageUrl) } }]
          });
        }
        components.push(
          { type: "button", sub_type: "quick_reply", index: String(buttons[0].index), parameters: [{ type: "payload", payload: payloads[0] }] },
          { type: "button", sub_type: "quick_reply", index: String(buttons[1].index), parameters: [{ type: "payload", payload: payloads[1] }] }
        );
        const sentMessage = await sendTemplate({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: recipient.value,
          type: "template",
          template: {
            name: template.name,
            language: { code: template.language },
            components
          }
        });
        const messageId = clean(sentMessage?.messages?.[0]?.id);
        await linkAttendanceWhatsAppMessage({ messageId, sessionId: roster.session.id, studentId: student.id, phone: recipient.value });
        await sql`UPDATE attendance_whatsapp_response_tokens SET message_id = ${messageId} WHERE id = ANY(${payloads.map((payload) => payload.replace(/^attendance:/, ""))})`;
        sent += 1;
      } catch (error) {
        failed += 1;
        const message = clean(error?.message) || "שליחת WhatsApp נכשלה.";
        if (errors.length < 3 && !errors.includes(message)) errors.push(message);
        console.error("Attendance WhatsApp send failed", { sessionId, studentId: student.id, error: clean(error?.message) });
      }
    }
  }
  return { sent, failed, missingPhones, matchedStudents: students.length, errors };
}

function formatIsraeliDate(value) {
  const match = clean(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : clean(value);
}

function mappedTemplateValue(mapping, { recipient, student, session, statusLabel, responseStatusLabels = [] }) {
  const source = clean(mapping?.source).toLowerCase();
  if (["recipient_name", "recipient"].includes(source)) return clean(recipient?.label) || "נמען";
  if (["student_name", "student"].includes(source)) return clean(student?.label) || "תלמיד";
  if (source === "class") return clean(student?.class) || "-";
  if (["meeting_title", "session"].includes(source)) return clean(session?.displayTitle || session?.title || session?.sessionTypeLabel) || "מפגש";
  if (["meeting_message", "invitation_message", "message", "free_text", "free"].includes(source)) return clean(session?.invitationWhatsAppMessage || session?.invitationMessage || session?.invitationEmailBody || session?.personalMessage) || "-";
  if (["meeting_date", "date"].includes(source)) return formatIsraeliDate(session?.sessionDate) || "-";
  if (["attendance_status", "status"].includes(source)) return clean(statusLabel) || "-";
  if (["response_status_1", "responsestatus:1"].includes(source)) return clean(responseStatusLabels[0]) || "-";
  if (["response_status_2", "responsestatus:2"].includes(source)) return clean(responseStatusLabels[1]) || "-";
  if (source === "institution") return clean(session?.institutionLabel) || "-";
  return clean(mapping?.value) || "-";
}

function templateParameters(template, context, parameterMappings = []) {
  const count = templateBodyParameterCount(template);
  return Array.from({ length: count }, (_, offset) => mappedTemplateValue(parameterMappings[offset], context));
}

export function templateBodyParameters(template, values) {
  // Meta rejects template variables containing newlines, tabs or long runs of spaces (#132018).
  // Normalize the outbound values only; keep the saved message formatting intact.
  const parameters = (Array.isArray(values) ? values : []).map((value) => clean(value).replace(/\s+/gu, " ") || "-");
  if (template?.parameterFormat !== "named") {
    return parameters.map((text) => ({ type: "text", text }));
  }

  const definitions = Array.isArray(template?.parameterDefinitions) ? template.parameterDefinitions : [];
  return parameters.map((text, index) => {
    const parameterName = clean(definitions[index]?.parameterName || definitions[index]?.name);
    if (!parameterName) {
      throw new Error("לתבנית המאושרת חסר שם של משתנה בגוף ההודעה.");
    }
    return { type: "text", parameter_name: parameterName, text };
  });
}

export async function sendWhatsAppTemplateTest({ template, phone, values = [], mediaId = "" }) {
  const recipient = clean(phone).replace(/\D/g, "");
  if (!/^\d{8,15}$/.test(recipient)) throw new Error("יש להזין מספר WhatsApp תקין לבדיקה.");
  const expectedCount = templateBodyParameterCount(template);
  const bodyValues = Array.from({ length: expectedCount }, (_, index) => clean(values[index]) || "-");
  const headerMediaType = templateHeaderMediaType(template);
  if (headerMediaType && !clean(mediaId)) throw new Error("התבנית דורשת קובץ בכותרת. יש להעלות קובץ בדיקה.");
  const quickReplyButtons = (Array.isArray(template?.buttons) ? template.buttons : [])
    .filter((button) => ["QUICK_REPLY", "QUICK_REPLY_BUTTON"].includes(clean(button?.type || button?.subType).toUpperCase()));
  const components = [];
  if (headerMediaType) {
    components.push({ type: "header", parameters: [{ type: headerMediaType, [headerMediaType]: { id: clean(mediaId) } }] });
  }
  if (expectedCount > 0) components.push({ type: "body", parameters: templateBodyParameters(template, bodyValues) });
  quickReplyButtons.forEach((button, index) => components.push({
    type: "button",
    sub_type: "quick_reply",
    index: String(button.index ?? index),
    parameters: [{ type: "payload", payload: `template-test:${template.name}:${index + 1}` }]
  }));
  return sendTemplate({
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: recipient,
    type: "template",
    template: { name: template.name, language: { code: template.language || "he" }, components }
  });
}

export async function sendAttendanceSessionWhatsAppApprovedTemplate({
  sessionId,
  templateName,
  templateLanguage = "he",
  recipientRoles = ["student"],
  responseStatuses = [],
  targetStatuses = [],
  templates = [],
  parameterMappings = [],
  parameterOverrides = {},
  imageId = "",
  mediaType = "image",
  studentId = "",
  invitation = false,
  createdByUserId = ""
}) {
  const roster = await getAttendanceRoster(sessionId);
  if (!roster) throw new Error("המפגש לא נמצא.");
  const availableTemplates = Array.isArray(templates) ? templates : [];
  const template = availableTemplates.find((item) =>
    clean(item?.name) === clean(templateName)
    && clean(item?.language || templateLanguage || "he").toLowerCase() === clean(templateLanguage || "he").toLowerCase()
  ) || availableTemplates.find((item) => clean(item?.name) === clean(templateName));
  if (!template) throw new Error("יש לבחור תבנית WhatsApp מאושרת.");
  if (!template.components?.some((component) => componentType(component) === "body") && !clean(template.bodyText)) {
    throw new Error("הספק לא החזיר את הגדרת התבנית המלאה. רענן את התבניות לפני השליחה.");
  }
  const namedInvitationTemplate = isInvitationTemplateName(template.name);
  const invitationRoute = Boolean(invitation);
  if (namedInvitationTemplate && !invitationRoute) {
    throw new Error("תבנית הזמנה נשלחת רק מתוך אזור ההזמנה של המפגש.");
  }
  const headerMediaType = templateHeaderMediaType(template);
  const requiresMedia = Boolean(headerMediaType || template.requiresMedia);
  if (requiresMedia && !headerMediaType) {
    throw new Error("לתבנית WhatsApp חסר סוג מדיה בכותרת.");
  }
  if (requiresMedia && !clean(imageId)) throw new Error("התבנית שנבחרה דורשת קובץ בכותרת.");
  const labels = buildAttendanceStatusLabels(roster.session.customStatuses);
  const quickReplyButtons = (Array.isArray(template.buttons) ? template.buttons : [])
    .filter((button) => ["QUICK_REPLY", "QUICK_REPLY_BUTTON"].includes(clean(button?.type || button?.subType).toUpperCase()));
  // Invitation templates are informational messages. They must never create
  // attendance response tokens or quick-reply components, even if stale UI
  // state still contains response statuses.
  const statuses = invitationRoute
    ? []
    : unique(responseStatuses).map(normalizeAttendanceStatus).filter((value) => labels[value]);
  if (invitationRoute && quickReplyButtons.length) throw new Error("תבנית הזמנה צריכה להיות ללא כפתורי עדכון.");
  if (!invitationRoute && statuses.length !== quickReplyButtons.length) {
    throw new Error(quickReplyButtons.length
      ? `יש לבחור בדיוק ${quickReplyButtons.length} סטטוסים לעדכון מצב הנוכחות מתוך WhatsApp.`
      : "לתבנית שנבחרה אין כפתורי עדכון סטטוס.");
  }
  const allowedStatuses = new Set(unique(targetStatuses).map(normalizeAttendanceStatus));
  const effectiveMappings = invitationRoute
    ? Array.from({ length: templateBodyParameterCount(template) }, (_, index) => ({ index: index + 1, source: ["recipient", "session", "free"][index] || "free" }))
    : parameterMappings.length
    ? parameterMappings
    : (Array.isArray(template.parameterDefinitions) ? template.parameterDefinitions : []).map((definition) => ({
      source: clean(definition.source).replace(/^responseStatus:/, "response_status_").replace(/^free$/, "free_text"),
      value: parameterOverrides[String(definition.index)] || ""
    }));
  const students = roster.students.filter((student) =>
    (!clean(studentId) || clean(student.id) === clean(studentId))
    && (invitationRoute || !allowedStatuses.size || allowedStatuses.has(normalizeAttendanceStatus(student.status)))
  );
  if (!students.length) throw new Error("לא נמצאו תלמידים מתאימים לשליחה.");
  let sentMessages = 0;
  let failedMessages = 0;
  let missingRecipients = 0;
  const errors = [];
  for (const rosterStudent of students) {
    const student = await getNeonStudentById(rosterStudent.id);
    if (!student) continue;
    const recipients = recipientPhones(student, recipientRoles);
    if (!recipients.length) {
      missingRecipients += 1;
      continue;
    }
    for (const recipient of recipients) {
      try {
        const dispatchId = randomUUID();
        const responsePayloads = await Promise.all(statuses.map((status) => createResponseToken({
          sessionId: roster.session.id,
          studentId: student.id,
          phone: recipient.value,
          role: recipient.role,
          status,
          createdByUserId,
          dispatchId
        })));
        const bodyParameters = templateParameters(template, {
          recipient,
          student,
          session: roster.session,
          statusLabel: labels[normalizeAttendanceStatus(rosterStudent.status)] || normalizeAttendanceStatus(rosterStudent.status),
          responseStatusLabels: statuses.map((status) => labels[status])
        }, effectiveMappings);
        const expectedBodyParameterCount = templateBodyParameterCount(template);
        if (bodyParameters.length !== expectedBodyParameterCount) {
          throw new Error(`מספר משתני התבנית אינו תואם להגדרה המאושרת (${bodyParameters.length}/${expectedBodyParameterCount}).`);
        }
        console.info("Attendance WhatsApp template payload prepared", {
          sessionId,
          templateName: template.name,
          bodyParameterCount: bodyParameters.length,
          quickReplyCount: responsePayloads.length,
          hasHeaderMedia: requiresMedia,
          headerMediaType,
          hasHeaderMediaId: Boolean(clean(imageId))
        });
        const sent = await sendTemplate({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: recipient.value,
          type: "template",
          template: {
            name: template.name,
            language: { code: templateLanguage || template.language || "he" },
            components: [
            ...(requiresMedia ? [{
              type: "header",
              parameters: [{
                type: headerMediaType,
                [headerMediaType]: { id: clean(imageId) }
              }]
            }] : []),
            ...(expectedBodyParameterCount > 0 ? [{
              type: "body",
              parameters: templateBodyParameters(template, bodyParameters)
            }] : []),
            ...responsePayloads.map((payload, index) => ({
              type: "button",
              sub_type: "quick_reply",
              index: String(quickReplyButtons[index]?.index ?? index),
              parameters: [{ type: "payload", payload }]
            }))
            ]
          }
        });
        const messageId = clean(sent?.messages?.[0]?.id);
        await linkAttendanceWhatsAppMessage({ messageId, sessionId: roster.session.id, studentId: student.id, phone: recipient.value, templateName: template.name });
        if (responsePayloads.length) await sql`UPDATE attendance_whatsapp_response_tokens SET message_id = ${messageId} WHERE dispatch_id = ${dispatchId}`;
        sentMessages += 1;
      } catch (error) {
        failedMessages += 1;
        const message = clean(error?.message) || "שגיאה לא ידועה בשליחת WhatsApp.";
        if (errors.length < 3 && !errors.includes(message)) errors.push(message);
        console.error("Attendance approved WhatsApp template failed", {
          sessionId,
          studentId: rosterStudent.id,
          recipientRole: recipient.role,
          templateName: template.name,
          parameterFormat: template.parameterFormat,
          bodyParameterCount: template.bodyParameterCount ?? template.parameterCount,
          quickReplyCount: quickReplyButtons.length,
          error: message
        });
      }
    }
  }
  return { sentMessages, failedMessages, missingRecipients, matchedStudents: students.length, errors };
}

function componentType(component) {
  return clean(component?.type || component?.componentType).toLowerCase();
}

function componentText(component) {
  const direct = component?.text || component?.bodyText || component?.body_text;
  return clean(direct);
}

function normalizedHeaderFormat(row, header) {
  const candidates = [
    header?.format,
    header?.format_type,
    header?.headerFormat,
    header?.header_format,
    header?.type,
    header?.type === "HEADER" ? header?.mediaType : "",
    header?.type === "HEADER" ? header?.media_type : "",
    header?.type === "HEADER" ? header?.format?.type : "",
    header?.type === "HEADER" ? header?.format?.format : "",
    row?.headerFormat,
    row?.header_format,
    row?.headerType,
    row?.template?.headerFormat,
    row?.template?.header_format,
    row?.template?.headerType
  ];
  const direct = candidates.map((value) => clean(value).toUpperCase()).find((value) => ["TEXT", "IMAGE", "VIDEO", "DOCUMENT"].includes(value));
  if (direct) return direct;
  const name = clean(row?.name).toLowerCase();
  if (name.includes("image")) return "IMAGE";
  if (name.includes("document") || name.includes("pdf")) return "DOCUMENT";
  return "";
}

function templateComponents(row) {
  if (Array.isArray(row?.components)) return row.components;
  if (Array.isArray(row?.template?.components)) return row.template.components;
  return [];
}

function explicitBodyParameterCount(row, body) {
  const candidates = [
    row?.bodyParameterCount,
    row?.body_parameter_count,
    body?.parametersCount,
    body?.parameters_count,
    body?.parameterCount,
    body?.parameter_count
  ];
  const count = candidates.map(Number).find((value) => Number.isFinite(value) && value >= 0);
  return count == null ? null : Math.floor(count);
}

function explicitTemplateParameterCount(row) {
  const candidates = [row?.parameterCount, row?.parameter_count, row?.template?.parameterCount, row?.template?.parameter_count];
  const count = candidates.map(Number).find((value) => Number.isFinite(value) && value >= 0);
  return count == null ? null : Math.floor(count);
}

function normalizeParameterFormat(value) {
  const format = clean(value).toLowerCase();
  if (format === "named") return "named";
  if (["positional", "numeric", "numbered"].includes(format)) return "positional";
  return "";
}

function explicitParameterFormat(row, body) {
  const candidates = [
    row?.parameterFormat,
    row?.parameter_format,
    row?.template?.parameterFormat,
    row?.template?.parameter_format,
    body?.parameterFormat,
    body?.parameter_format
  ];
  return candidates.map(normalizeParameterFormat).find(Boolean) || "";
}

function namedParameterNames(row, body) {
  const candidates = [
    body?.example?.body_text_named_params,
    body?.example?.bodyTextNamedParams,
    body?.body_text_named_params,
    body?.bodyTextNamedParams,
    row?.example?.body_text_named_params,
    row?.example?.bodyTextNamedParams,
    row?.body_text_named_params,
    row?.bodyTextNamedParams,
    row?.template?.example?.body_text_named_params,
    row?.template?.example?.bodyTextNamedParams
  ];
  for (const candidate of candidates) {
    if (!Array.isArray(candidate)) continue;
    const names = candidate.map((item) => clean(item?.param_name || item?.parameter_name || item?.name));
    if (names.some(Boolean)) return names.filter(Boolean);
  }
  return [];
}

function exampleBodyParameterCount(body) {
  if (Array.isArray(body?.parameters) && body.parameters.length) return body.parameters.length;
  const examples = [
    body?.example?.body_text,
    body?.example?.bodyText,
    body?.example?.body_text_examples,
    body?.example?.bodyTextExamples
  ];
  for (const example of examples) {
    if (!Array.isArray(example)) continue;
    const values = Array.isArray(example[0]) ? example[0] : example;
    if (values.length && values.every((value) => typeof value === "string" || typeof value === "number")) {
      return values.length;
    }
  }
  return 0;
}

function bodyParameterTokens(bodyText) {
  return Array.from(bodyText.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g))
    .map((match) => clean(match[1]))
    .filter(Boolean);
}

function templateBodyParameterCount(template) {
  const bodyText = clean(template?.bodyText || template?.body_text);
  if (bodyText) {
    const tokens = bodyParameterTokens(bodyText);
    const numericIndexes = tokens
      .map((token) => Number(token))
      .filter((value) => Number.isInteger(value) && value > 0);
    if (numericIndexes.length) return Math.max(...numericIndexes);
    return new Set(tokens).size;
  }
  const explicitCount = Math.max(0, Number(template?.bodyParameterCount ?? template?.parameterCount) || 0);
  // Dualhook can omit the body definition for an approved template while
  // Meta still enforces the parameter count. Our invitation templates all
  // use the stable recipient/session/free-text contract (three values).
  return explicitCount || (isInvitationTemplateName(template?.name) ? 3 : 0);
}

export function normalizeCoexistenceTemplate(row) {
  const components = templateComponents(row);
  const body = components.find((component) => componentType(component) === "body") || row?.body || row?.template?.body;
  const header = components.find((component) => componentType(component) === "header") || row?.header || row?.template?.header;
  const footer = components.find((component) => componentType(component) === "footer") || row?.footer || row?.template?.footer;
  const buttonsComponent = components.find((component) => componentType(component) === "buttons");
  const buttons = Array.isArray(buttonsComponent?.buttons)
    ? buttonsComponent.buttons
    : Array.isArray(buttonsComponent)
      ? buttonsComponent
    : (Array.isArray(row?.buttons) ? row.buttons : []);
  const bodyText = componentText(body) || clean(row?.bodyText || row?.body_text || row?.template?.bodyText || row?.template?.body_text);
  const tokens = bodyParameterTokens(bodyText);
  const exampleParameterNames = namedParameterNames(row, body);
  const tokenParameterNames = tokens.filter((token) => !/^\d+$/.test(token));
  const namedNames = Array.from(new Set([...tokenParameterNames, ...exampleParameterNames]));
  const parameterFormat = explicitParameterFormat(row, body) || (namedNames.length ? "named" : "positional");
  const numericIndexes = tokens.map((token) => Number(token)).filter((value) => Number.isInteger(value) && value > 0);
  const inferredCount = numericIndexes.length
    ? Math.max(...numericIndexes)
    : parameterFormat === "named"
      ? namedNames.length
      : new Set(tokens).size;
  const bodyExplicitCount = explicitBodyParameterCount(row, body);
  const exampleCount = exampleBodyParameterCount(body);
  // When the provider includes the body text, its placeholders are the
  // source of truth. Provider-level parameterCount fields can describe the
  // whole template or be stale after a template revision, which causes Meta
  // error #132000 if used for the body component.
  const hasBodyText = Boolean(bodyText);
  const providerParameterCount = hasBodyText
    ? inferredCount
    : Math.max(
      inferredCount,
      bodyExplicitCount ?? 0,
      exampleCount,
      explicitTemplateParameterCount(row) ?? 0
    );
  // The provider occasionally returns approved invitation metadata without
  // its body component. Keep the CRM contract aligned with Meta's approved
  // template: recipient, session details, and free text.
  const parameterCount = providerParameterCount || (isInvitationTemplateName(row?.name) ? 3 : 0);
  const language = typeof row?.language === "object" ? row.language?.code : row?.language;
  const buttonCount = buttons.filter((button) => ["QUICK_REPLY", "QUICK_REPLY_BUTTON"].includes(clean(button?.type || button?.subType).toUpperCase())).length;
  const normalizedButtons = buttons.map((button, sourceIndex) => {
    const type = clean(button?.type || button?.subType).toUpperCase();
    const isQuickReply = ["QUICK_REPLY", "QUICK_REPLY_BUTTON"].includes(type);
    const explicitIndex = Number(button?.index);
    const index = isQuickReply
      ? (Number.isInteger(explicitIndex) && explicitIndex >= 0 ? explicitIndex : sourceIndex)
      : null;
    return {
      type,
      text: clean(button?.text || button?.label),
      ...(index == null ? {} : { index })
    };
  });
  const name = clean(row?.name);
  // The order here is the numeric placeholder order in the approved Meta
  // template, not the visual order in which placeholders happen to appear.
  // In particular, the parent attendance template uses {{4}} for the student
  // name while {{2}} and {{3}} appear earlier in the body text.
  const sourceSequence = isInvitationTemplateName(name)
    ? ["recipient", "session", "free"]
    : name === PARENT_TEMPLATE_NAME || (name === TEMPLATE_NAME && parameterCount === 6)
      ? ["recipient", "session", "free", "student", ...(buttonCount ? ["responseStatus:1", "responseStatus:2"] : [])]
      : name.startsWith("parent_meeting") || name === TEMPLATE_NAME
        ? ["recipient", "session", "free", ...(buttonCount ? ["responseStatus:1", "responseStatus:2"] : [])]
        : ["recipient", "free", ...(buttonCount ? ["responseStatus:1", "responseStatus:2"] : [])];
  const parameterDefinitions = Array.from({ length: parameterCount }, (_, offset) => ({
    index: offset + 1,
    ...(parameterFormat === "named" ? { parameterName: namedNames[offset] || "" } : {}),
    source: sourceSequence[offset] || "free",
    label: sourceSequence[offset] === "free" ? `טקסט אישי ${offset + 1}` : sourceSequence[offset] || `שדה ${offset + 1}`,
    editable: sourceSequence[offset] === "free"
  }));
  const headerFormat = normalizedHeaderFormat(row, header);
  return {
    name,
    language: clean(language || row?.language_code) || "he",
    status: clean(row?.status).toUpperCase(),
    category: clean(row?.category),
    bodyText,
    parameterCount,
    bodyParameterCount: parameterCount,
    parameterFormat,
    components,
    headerFormat,
    requiresImage: headerFormat === "IMAGE",
    requiresMedia: ["IMAGE", "DOCUMENT"].includes(headerFormat),
    footerText: componentText(footer),
    buttons: normalizedButtons,
    buttonLabels: normalizedButtons.filter((button) => button.type === "QUICK_REPLY" || button.type === "QUICK_REPLY_BUTTON").map((button) => button.text).filter(Boolean),
    parameterDefinitions
  };
}

export async function listWhatsAppCoexistenceApprovedTemplates({ manualProbe = false } = {}) {
  const config = coexistenceWhatsAppConfig();
  try {
  return await cachedWhatsAppTemplates(config.templatesUrl, async () => {
  const templatesUrl = new URL(config.templatesUrl);
  templatesUrl.searchParams.set("fields", "id,name,language,status,category,components");
  const response = await fetch(templatesUrl.toString(), {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${config.accessToken}`
    },
    cache: "no-store"
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(clean(data?.error?.message) || "טעינת תבניות WhatsApp של בוט התפוצה נכשלה.");
    error.providerCode = data?.error?.code || response.status;
    error.retrySeconds = templateRetrySeconds(response.headers, data);
    console.error("WhatsApp catalog request failed", { code: error.providerCode, retrySeconds: error.retrySeconds });
    throw error;
  }
  const rows = Array.isArray(data?.data)
    ? data.data
    : Array.isArray(data?.templates)
      ? data.templates
      : Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.results)
          ? data.results
          : Array.isArray(data)
            ? data
            : [];
  return rows.map(normalizeCoexistenceTemplate)
    .filter((template) => template.name && ["APPROVED", "ACTIVE", "ENABLED"].includes(template.status))
    .sort((left, right) => left.name.localeCompare(right.name));
  }, { manualProbe });
  } catch (error) {
    // Catalog throttling is a management API failure. It must not make the
    // known-approved attendance template unusable by the separate send API.
    const snapshot = !manualProbe && [80008, 'catalog_cooldown'].includes(error?.providerCode)
      ? verifiedAttendanceTemplateSnapshot(config) : [];
    if (!snapshot.length) throw error;
    return snapshot.map(row => ({ ...normalizeCoexistenceTemplate(row), catalogSource: 'verified_snapshot' }));
  }
}

export async function applyAttendanceWhatsAppResponse(
  payload,
  senderPhone = "",
  responseText = "",
  occurredAt = "",
  contextMessageId = "",
  inboundMessageId = "",
) {
  const tokenId = clean(payload).replace(/^attendance:/, "");
  if (!tokenId || tokenId === clean(payload)) return null;
  await ensureTokenTable();
  const rows = await sql`
    SELECT t.id, t.session_id, t.student_id, t.recipient_phone, t.status, t.created_by_user_id, t.used_at, t.message_id, NOT attendance_session_is_open(s.is_locked,s.auto_lock_date,s.session_date) AS is_locked
    FROM attendance_whatsapp_response_tokens t
    JOIN attendance_sessions s ON s.id = t.session_id
    WHERE t.id = ${tokenId}
    LIMIT 1
  `;
  const token = rows[0];
  if (!token) return null;
  if (clean(contextMessageId)) {
    const matches = await sql`SELECT 1 FROM attendance_whatsapp_response_tokens WHERE id = ${tokenId} AND (message_id = ${clean(contextMessageId)} OR message_id IS NULL) LIMIT 1`;
    if (!matches.length) return null;
  }
  if (normalizePhone(senderPhone, "", true) !== normalizePhone(token.recipient_phone, "", true)) return null;
  await saveAttendanceWhatsAppReply({
    messageId: inboundMessageId, sessionId: token.session_id, studentId: token.student_id,
    phone: normalizePhone(senderPhone, "", true), sourceMessageId: token.message_id || contextMessageId,
    text: clean(responseText) || normalizeAttendanceStatus(token.status), status: token.status, occurredAt
  });
  if (token.used_at || token.is_locked) return { sessionId: clean(token.session_id), studentId: clean(token.student_id), ignored: true };
  const student = await getNeonStudentById(token.student_id);
  const existingRows = await sql`
    SELECT note_text
    FROM attendance_records
    WHERE session_id = ${clean(token.session_id)} AND student_id = ${clean(token.student_id)}
    LIMIT 1
  `;
  await saveAttendanceRecord({
    sessionId: token.session_id,
    record: {
      studentId: token.student_id,
      studentName: clean(student?.label) || clean(token.student_id),
      studentClass: clean(student?.class),
      status: token.status,
      noteText: clean(existingRows?.[0]?.note_text)
    },
    markedByUserId: clean(token.created_by_user_id) || null
  });
  await saveFirstAttendanceResponse({
    sessionId: token.session_id,
    studentId: token.student_id,
    responseText: clean(responseText) || normalizeAttendanceStatus(token.status),
    occurredAt: occurredAt || new Date()
  });
  await sql`UPDATE attendance_whatsapp_response_tokens SET used_at = NOW() WHERE id = ${tokenId} AND used_at IS NULL`;
  return { sessionId: clean(token.session_id), studentId: clean(token.student_id), status: normalizeAttendanceStatus(token.status) };
}

function responseDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric > 0) {
    return new Date(numeric > 1_000_000_000_000 ? numeric : numeric * 1000);
  }
  const parsed = new Date(String(value || ""));
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

async function saveFirstAttendanceResponse({ sessionId, studentId, responseText, occurredAt }) {
  const normalizedSessionId = clean(sessionId);
  const normalizedStudentId = clean(studentId);
  const text = clean(responseText);
  if (!normalizedSessionId || !normalizedStudentId || !text) return false;
  const rows = await sql`
    UPDATE attendance_records
    SET
      first_response_text = COALESCE(NULLIF(BTRIM(first_response_text), ''), ${text}),
      first_response_at = COALESCE(first_response_at, ${responseDate(occurredAt)}),
      first_response_channel = COALESCE(NULLIF(BTRIM(first_response_channel), ''), 'whatsapp'),
      updated_at = NOW()
    WHERE session_id = ${normalizedSessionId} AND student_id = ${normalizedStudentId}
      AND EXISTS (SELECT 1 FROM attendance_sessions s WHERE s.id = ${normalizedSessionId} AND attendance_session_is_open(s.is_locked,s.auto_lock_date,s.session_date))
    RETURNING first_response_text
  `;
  return Boolean(rows?.length);
}

async function ensureAttendanceResponseRecord({ sessionId, studentId }) {
  const normalizedSessionId = clean(sessionId);
  const normalizedStudentId = clean(studentId);
  const rows = await sql`
    SELECT 1
    FROM attendance_records
    WHERE session_id = ${normalizedSessionId} AND student_id = ${normalizedStudentId}
    LIMIT 1
  `;
  if (rows.length) return true;
  const student = await getNeonStudentById(normalizedStudentId);
  if (!student) return false;
  await saveAttendanceRecord({
    sessionId: normalizedSessionId,
    record: {
      studentId: normalizedStudentId,
      studentName: clean(student.label) || normalizedStudentId,
      studentClass: clean(student.class),
      status: 'missing',
      noteText: ''
    },
    markedByUserId: null
  });
  return true;
}

export async function recordAttendanceWhatsAppTextResponse(senderPhone = "", responseText = "", occurredAt = "", contextMessageId = "", inboundMessageId = "") {
  const normalizedPhone = normalizePhone(senderPhone, "", true);
  const text = clean(responseText);
  if (!normalizedPhone || !text) return null;
  const message = await resolveAttendanceWhatsAppText(normalizedPhone, clean(contextMessageId), occurredAt);
  if (!message) return null;
  await saveAttendanceWhatsAppReply({
    messageId: inboundMessageId, sessionId: message.session_id, studentId: message.student_id,
    phone: normalizedPhone, sourceMessageId: message.message_id, text, occurredAt
  });
  if (!message.is_locked && await ensureAttendanceResponseRecord({ sessionId: message.session_id, studentId: message.student_id })) {
    await saveFirstAttendanceResponse({ sessionId: message.session_id, studentId: message.student_id, responseText: text, occurredAt });
  }
  return { sessionId: clean(message.session_id), studentId: clean(message.student_id) };
}

// Recover fixed-label buttons sent before complete template metadata was loaded.
// Never infer a meeting from button text alone: require the original outbound ID
// and recipient, then verify the exact button against the approved template.
export async function applyAttendanceWhatsAppLegacyButton(message, templates = null) {
  const payload = clean(message?.button?.payload || message?.interactive?.button_reply?.id);
  const text = clean(message?.button?.text || message?.interactive?.button_reply?.title);
  const contextId = clean(message?.context?.id);
  const phone = normalizePhone(message?.from, "", true);
  if (!text || !contextId || !phone || !clean(message?.id) || payload.startsWith("attendance:")) return null;
  await ensureTokenTable();
  // Also initializes the message/reply tables without applying the text window.
  await resolveAttendanceWhatsAppText(phone, contextId, message.timestamp);
  const rows = await sql`
    SELECT m.session_id, m.student_id, m.template_name, s.custom_statuses,
      r.updated_at AS record_updated_at
    FROM attendance_whatsapp_messages m
    JOIN attendance_sessions s ON s.id = m.session_id
    LEFT JOIN attendance_records r ON r.session_id = m.session_id AND r.student_id = m.student_id
    WHERE m.message_id = ${contextId} AND m.recipient_phone = ${phone}
    LIMIT 1`;
  const linked = rows[0];
  if (!linked) return null;
  const existing = await sql`SELECT 1 FROM attendance_whatsapp_replies WHERE message_id = ${clean(message.id)} LIMIT 1`;
  if (existing.length) return { ignored: true };
  const available = templates || await listWhatsAppCoexistenceApprovedTemplates();
  const template = available.find((item) => item.name === linked.template_name);
  const button = template?.buttons?.find((item) => ["QUICK_REPLY", "QUICK_REPLY_BUTTON"].includes(item.type) && clean(item.text) === text);
  if (!button) return null;
  const matches = Object.entries(buildAttendanceStatusLabels(linked.custom_statuses || [])).filter(([, label]) => clean(label) === text);
  if (matches.length !== 1) return null;
  // A replay must not overwrite a later manual attendance correction.
  if (linked.record_updated_at && new Date(linked.record_updated_at).getTime() > attendanceReplyDate(message.timestamp).getTime() + 1000) return { ignored: true };
  const tokenPayload = await createResponseToken({ sessionId: linked.session_id, studentId: linked.student_id, phone, role: "student", status: matches[0][0], createdByUserId: "" });
  await sql`UPDATE attendance_whatsapp_response_tokens SET message_id = ${contextId} WHERE id = ${tokenPayload.replace(/^attendance:/, "")}`;
  return applyAttendanceWhatsAppResponse(tokenPayload, phone, text, message.timestamp, contextId, message.id);
}

export async function reconcileAttendanceWhatsAppReplies(sessionId) {
  await getAttendanceRoster(sessionId);
  // Ensure tracking tables exist, including on installations without new sends.
  await resolveAttendanceWhatsAppText("", "");
  const events = await sql`
    SELECT e.payload->'message' AS message
    FROM whatsapp_coexistence_events e
    JOIN attendance_whatsapp_messages m ON m.message_id = e.payload->'message'->'context'->>'id'
      AND m.recipient_phone = e.whatsapp_wa_id
    LEFT JOIN attendance_whatsapp_replies r ON r.message_id = e.message_id
    WHERE m.session_id = ${clean(sessionId)} AND e.event_type = 'message'
      AND e.message_type IN ('button', 'interactive') AND r.message_id IS NULL
    ORDER BY e.occurred_at ASC LIMIT 200`;
  const templates = events.length ? await listWhatsAppCoexistenceApprovedTemplates() : [];
  let updated = 0;
  for (const event of events) {
    const message = event.message;
    const payload = clean(message?.button?.payload || message?.interactive?.button_reply?.id);
    const result = payload.startsWith("attendance:")
      ? await applyAttendanceWhatsAppResponse(payload, message.from, message.button?.text || message.interactive?.button_reply?.title, message.timestamp, message.context?.id, message.id)
      : await applyAttendanceWhatsAppLegacyButton(message, templates);
    if (result?.status) updated += 1;
  }
  return updated;
}
