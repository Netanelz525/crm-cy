"use server";
import { meetingCloneInput } from "../../lib/attendance-message-presets.mjs";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import {
  createAttendanceSession,
  recordAttendanceMessagePreset,
  getAttendanceMessagePreset,
  deleteAttendanceSession,
  getAttendanceSessionById,
  normalizeAttendanceSessionType,
  parseAttendanceCustomStatusesFields,
  parseAttendanceCustomStatusesText,
  saveAttendanceRecord,
  setAttendanceSessionManualStudent,
  setAttendanceSessionLocked,
  syncAttendanceNetworkPresence,
  setAttendancePresenceAutomatic,
  runAttendancePresenceAutomatic,
  syncAttendanceSessionStudents,
  updateAttendanceSessionManualStudents,
  updateAttendanceSessionCustomStatuses,
  updateAttendanceSessionDetails,
  updateAttendanceSessionInvitation,
  updateAttendanceSessionMessaging
} from "../../lib/attendance";
import { sendAttendanceSessionEmails } from "../../lib/attendance-email";
import { sendAttendanceInvitation } from "../../lib/attendance-invitations";
import { getObjectBytesFromR2, uploadBufferToR2 } from "../../lib/r2";
import { listWhatsAppCoexistenceApprovedTemplates, reconcileAttendanceWhatsAppReplies, sendAttendanceSessionWhatsApp, sendAttendanceSessionWhatsAppApprovedTemplate, uploadAttendanceWhatsAppImage } from "../../lib/attendance-whatsapp";
import { requireAttendanceUser, requireEmailSender } from "../../lib/rbac";

function clean(value) {
  return String(value || "").trim();
}

function cleanList(values) {
  return (Array.isArray(values) ? values : [values]).map(clean).filter(Boolean);
}

function safeFileName(value) {
  return clean(value).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "attachment";
}

export async function createAttendanceSessionAction(formData) {
  const user = await requireAttendanceUser();
  const canUseSessionAudienceFilters = true;
  const institution = clean(formData.get("institution"));
  const sessionType = clean(formData.get("sessionType"));
  const templateSessionId = clean(formData.get("templateSessionId"));
  const templateSession = templateSessionId ? await getAttendanceSessionById(templateSessionId) : null;
  const title = clean(formData.get("title"));
  const sessionDate = clean(formData.get("sessionDate"));
  if (!normalizeAttendanceSessionType(sessionType || templateSession?.sessionType)) {
    return { error: "בחר סוג מפגש או מבנה ממפגש קודם לפני יצירת מפגש." };
  }
  const parsedDate = new Date(`${sessionDate}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sessionDate) || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== sessionDate) {
    return { error: "בחר תאריך תקין למפגש." };
  }
  const sourceNote = clean(formData.get("sourceNote"));
  const institutionFilter = canUseSessionAudienceFilters ? cleanList(formData.getAll("institutionFilter")) : [];
  const classFilter = canUseSessionAudienceFilters ? cleanList(formData.getAll("classFilter")) : [];
  const registrationFilter = canUseSessionAudienceFilters ? cleanList(formData.getAll("registrationFilter")) : [];
  const familyStatusFilter = canUseSessionAudienceFilters ? cleanList(formData.getAll("familyStatusFilter")) : [];
  const tagFilter = canUseSessionAudienceFilters ? cleanList(formData.getAll("tagFilter")) : [];
  const manualStudentIds = canUseSessionAudienceFilters ? cleanList(formData.getAll("manualStudentIds")) : [];
  const requestedRosterMode = clean(formData.get("rosterMode"));
  const responsibleUserIds = cleanList(formData.getAll("responsibleUserIds"));

  const session = await createAttendanceSession({
    id: crypto.randomUUID(),
    institution: institution || templateSession?.institution || "",
    sessionType: sessionType || templateSession?.sessionType,
    title: title || (templateSession ? `${templateSession.displayTitle || templateSession.title || templateSession.sessionTypeLabel} - חדש` : ""),
    sessionDate,
    autoLockDate: user.is_manager || user.is_super_admin ? clean(formData.get("autoLockDate")) : "",
    sourceNote: sourceNote || templateSession?.sourceNote || "",
    communicationAudience: clean(formData.get("communicationAudience")) || templateSession?.communicationAudience || "student",
    emailSubject: templateSession?.emailSubject || "",
    personalMessage: templateSession?.personalMessage || "",
    customStatuses: templateSession?.customStatuses || [],
    emailResponseStatuses: templateSession?.emailResponseStatuses || [],
    emailRecipientRoles: templateSession?.emailRecipientRoles || [],
    invitationEmailSubject: templateSession?.invitationEmailSubject || "",
    invitationEmailBody: templateSession?.invitationEmailBody || templateSession?.invitationMessage || templateSession?.sourceNote || "",
    invitationMessage: templateSession?.invitationMessage || templateSession?.invitationEmailBody || templateSession?.sourceNote || "",
    invitationWhatsAppMessage: templateSession?.invitationWhatsAppMessage || templateSession?.invitationMessage || templateSession?.invitationEmailBody || templateSession?.sourceNote || "",
    invitationEmailRecipientRoles: templateSession?.invitationEmailRecipientRoles || [],
    invitationWhatsAppTemplateName: templateSession?.invitationWhatsAppTemplateName || "",
    invitationWhatsAppTemplateLanguage: templateSession?.invitationWhatsAppTemplateLanguage || "he",
    invitationWhatsAppRecipientRoles: templateSession?.invitationWhatsAppRecipientRoles || ["student"],
    invitationAttachmentObjectKey: templateSession?.invitationAttachment?.objectKey || "",
    invitationAttachmentFileName: templateSession?.invitationAttachment?.fileName || "",
    invitationAttachmentContentType: templateSession?.invitationAttachment?.contentType || "",
    invitationAttachmentSizeBytes: templateSession?.invitationAttachment?.sizeBytes || 0,
    institutionFilter: institutionFilter.length ? institutionFilter : (templateSession?.institutionFilter || []),
    classFilter: classFilter.length ? classFilter : (templateSession?.classFilter || []),
    registrationFilter: registrationFilter.length ? registrationFilter : (templateSession?.registrationFilter || []),
    familyStatusFilter: familyStatusFilter.length ? familyStatusFilter : (templateSession?.familyStatusFilter || []),
    tagFilter: tagFilter.length ? tagFilter : (templateSession?.tagFilter || []),
    manualStudentIds: manualStudentIds.length ? manualStudentIds : (templateSession?.manualStudentIds || []),
    rosterMode: requestedRosterMode || templateSession?.rosterMode || (institutionFilter.length || classFilter.length || registrationFilter.length || familyStatusFilter.length ? "filters" : "manual"),
    responsibleUserIds: responsibleUserIds.length ? responsibleUserIds : (templateSession?.responsibleUserIds?.length ? templateSession.responsibleUserIds : [user.clerk_user_id]),
    visibleToStudents: templateSession ? Boolean(templateSession.visibleToStudents) : (canUseSessionAudienceFilters && clean(formData.get("visibleToStudents")) === "1"),
    messagePresetSourceId: templateSession?.id || "",
    excludedStudentIds: templateSession?.excludedStudentIds || [],
    createdByUserId: user.clerk_user_id
  });

  revalidatePath("/attendance");
  revalidatePath(`/attendance/${session.id}`);
  redirect(`/attendance/${session.id}?created=1`);
}

export async function saveAttendanceSessionDetailsAction(formData) {
  const user = await requireAttendanceUser();
  const canManageSessionSettings = user.is_manager || user.is_super_admin;
  const sessionId = clean(formData.get("sessionId"));
  if (!sessionId) throw new Error("Missing attendance session id.");
  if (!canManageSessionSettings && (await getAttendanceSessionById(sessionId))?.isLocked) throw new Error("המפגש נעול. יש לפנות למנהל לשינוי הפרטים.");

  await updateAttendanceSessionDetails(sessionId, {
    title: clean(formData.get("title")),
    sessionType: clean(formData.get("sessionType")),
    sessionDate: clean(formData.get("sessionDate")),
    sourceNote: clean(formData.get("sourceNote")),
    communicationAudience: clean(formData.get("communicationAudience")),
    ...(canManageSessionSettings ? {
      autoLockDate: clean(formData.get("autoLockDate")),
      responsibleUserIds: cleanList(formData.getAll("responsibleUserIds")),
      visibleToStudents: clean(formData.get("visibleToStudents")) === "1"
    } : {})
  });

  revalidatePath("/attendance");
  revalidatePath(`/attendance/${sessionId}`);
  redirect(`/attendance/${sessionId}?detailsSaved=1`);
}

export async function saveAttendanceSessionResponsibilityAction(formData) {
  const user = await requireAttendanceUser();
  if (!user.is_manager && !user.is_super_admin) throw new Error("אין הרשאה לעדכן אחראי מפגש.");
  const sessionId = clean(formData.get("sessionId"));
  if (!sessionId) throw new Error("Missing attendance session id.");

  await updateAttendanceSessionDetails(sessionId, {
    responsibleUserIds: cleanList(formData.getAll("responsibleUserIds")),
    visibleToStudents: clean(formData.get("visibleToStudents")) === "1"
  });

  revalidatePath("/attendance");
  revalidatePath(`/attendance/${sessionId}`);
  redirect(`/attendance/${sessionId}?detailsSaved=1`);
}

export async function saveAttendanceRecordAction(input) {
  const user = await requireAttendanceUser();
  const payload = input instanceof FormData
    ? {
        sessionId: clean(input.get("sessionId")),
        studentId: clean(input.get("studentId")),
        studentName: clean(input.get("studentName")),
        studentClass: clean(input.get("studentClass")),
        status: clean(input.get("status")),
        noteText: clean(input.get("noteText"))
      }
    : {
        sessionId: clean(input?.sessionId),
        studentId: clean(input?.studentId),
        studentName: clean(input?.studentName),
        studentClass: clean(input?.studentClass),
        status: clean(input?.status),
        noteText: clean(input?.noteText)
      };

  await saveAttendanceRecord({
    sessionId: payload.sessionId,
    record: {
      studentId: payload.studentId,
      studentName: payload.studentName,
      studentClass: payload.studentClass,
      status: payload.status,
      noteText: payload.noteText
    },
    markedByUserId: user.clerk_user_id
  });

  return { ok: true };
}

export async function setAttendanceSessionLockAction(formData) {
  const user = await requireAttendanceUser();
  if (!user.is_manager && !user.is_super_admin) redirect("/unauthorized");
  const sessionId = clean(formData.get("sessionId"));
  const locked = clean(formData.get("locked")) === "1";
  const requestedReturnPath = clean(formData.get("returnPath"));
  const returnPath = requestedReturnPath.startsWith("/attendance") ? requestedReturnPath : "";
  if (!sessionId) throw new Error("Missing attendance session id.");

  await setAttendanceSessionLocked(sessionId, {
    locked,
    lockedByUserId: user.clerk_user_id
  });

  revalidatePath("/attendance");
  revalidatePath(`/attendance/${sessionId}`);
  if (returnPath) {
    const separator = returnPath.includes("?") ? "&" : "?";
    redirect(`${returnPath}${separator}lockSaved=${locked ? "locked" : "unlocked"}`);
  }
  redirect(`/attendance/${sessionId}?lockSaved=${locked ? "locked" : "unlocked"}`);
}

export async function setAttendanceSessionsBulkLockAction(formData) {
  const user = await requireAttendanceUser();
  if (!user.is_manager && !user.is_super_admin) redirect("/unauthorized");
  const sessionIds = cleanList(formData.getAll("sessionIds"));
  const locked = clean(formData.get("locked")) === "1";
  const requestedReturnPath = clean(formData.get("returnPath"));
  const returnPath = requestedReturnPath.startsWith("/attendance") ? requestedReturnPath : "/attendance";

  for (const sessionId of sessionIds) {
    await setAttendanceSessionLocked(sessionId, {
      locked,
      lockedByUserId: user.clerk_user_id
    });
    revalidatePath(`/attendance/${sessionId}`);
  }

  revalidatePath("/attendance");
  const separator = returnPath.includes("?") ? "&" : "?";
  redirect(`${returnPath}${separator}bulkLockSaved=${locked ? "locked" : "unlocked"}&bulkLockCount=${sessionIds.length}`);
}

export async function deleteAttendanceSessionAction(formData) {
  await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  const currentSessionId = clean(formData.get("currentSessionId"));

  await deleteAttendanceSession(sessionId);

  revalidatePath("/attendance");
  if (currentSessionId && currentSessionId !== sessionId) redirect(`/attendance/${currentSessionId}`);
  redirect("/attendance?deleted=1");
}

export async function syncAttendanceSessionStudentsAction(formData) {
  await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  if (!sessionId) throw new Error("Missing attendance session id.");

  await syncAttendanceSessionStudents(sessionId);

  revalidatePath(`/attendance/${sessionId}`);
  redirect(`/attendance/${sessionId}?synced=1`);
}

export async function saveAttendanceSessionStatusesAction(formData) {
  await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  const customStatuses = formData.has("customStatusApi")
    ? parseAttendanceCustomStatusesFields(formData.getAll("customStatusApi"), formData.getAll("customStatusLabel"))
    : parseAttendanceCustomStatusesText(formData.get("customStatusesText"));
  if (!sessionId) throw new Error("Missing attendance session id.");

  await updateAttendanceSessionCustomStatuses(sessionId, {
    customStatuses
  });

  revalidatePath(`/attendance/${sessionId}`);
  redirect(`/attendance/${sessionId}?statusesSaved=1`);
}

export async function saveAttendanceSessionMessagingAction(formData) {
  await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  const emailSubject = clean(formData.get("emailSubject"));
  const personalMessage = clean(formData.get("personalMessage"));
  const emailResponseStatuses = cleanList(formData.getAll("emailResponseStatuses"));
  const emailRecipientRoles = cleanList(formData.getAll("emailRecipientRoles"));
  if (!sessionId) throw new Error("Missing attendance session id.");

  await updateAttendanceSessionMessaging(sessionId, {
    emailSubject,
    personalMessage,
    emailResponseStatuses,
    emailRecipientRoles
  });

  await recordAttendanceMessagePreset(sessionId,'email',{emailSubject,personalMessage,emailResponseStatuses,emailRecipientRoles,targetStatuses:cleanList(formData.getAll('targetStatuses'))});
  revalidatePath(`/attendance/${sessionId}`);
  redirect(`/attendance/${sessionId}?messageSaved=1`);
}

async function persistAttendanceInvitationForm(formData) {
  await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  if (!sessionId) throw new Error("Missing attendance session id.");
  const current=await getAttendanceSessionById(sessionId);
  const file = formData.get("invitationAttachment");
  let attachment = null;
  if (file && typeof file.arrayBuffer === "function" && file.size) {
    const contentType = clean(file.type).toLowerCase();
    if (!["image/jpeg", "image/png", "application/pdf"].includes(contentType)) {
      redirect(`/attendance/${sessionId}?invitationError=${encodeURIComponent("אפשר לצרף JPG, PNG או PDF בלבד")}`);
    }
    if (file.size > 30 * 1024 * 1024) {
      redirect(`/attendance/${sessionId}?invitationError=${encodeURIComponent("גודל הקובץ המרבי הוא 30MB")}`);
    }
    const fileName = safeFileName(file.name);
    const key = `attendance-invitations/${sessionId}/${crypto.randomUUID()}-${fileName}`;
    await uploadBufferToR2({ key, buffer: Buffer.from(await file.arrayBuffer()), contentType });
    attachment = { objectKey: key, fileName, contentType, sizeBytes: file.size };
  }
  await updateAttendanceSessionInvitation(sessionId, {
    title: clean(formData.get("invitationTitle")),
    invitationMessage: clean(formData.get("invitationMessage")),
    invitationWhatsAppMessage: clean(formData.get("invitationWhatsAppMessage")),
    emailSubject: clean(formData.get("invitationEmailSubject")),
    emailBody: clean(formData.get("invitationMessage")),
    emailRecipientRoles: cleanList(formData.getAll("invitationEmailRecipientRoles")),
    whatsappTemplateName: formData.has("invitationWhatsAppTemplateName") ? clean(formData.get("invitationWhatsAppTemplateName")) : current.invitationWhatsAppTemplateName,
    whatsappTemplateLanguage: clean(formData.get("invitationWhatsAppTemplateLanguage")) || current.invitationWhatsAppTemplateLanguage || "he",
    // The invitation uses one recipient selection for both channels. WhatsApp
    // should never silently diverge from the email recipients.
    whatsappRecipientRoles: cleanList(formData.getAll("invitationEmailRecipientRoles")),
    attachment,
    removeAttachment: clean(formData.get("removeInvitationAttachment")) === "1"
  });
  return sessionId;
}

export async function saveAttendanceSessionInvitationAction(formData) {
  const sessionId=await persistAttendanceInvitationForm(formData);
  revalidatePath(`/attendance/${sessionId}`);
  redirect(`/attendance/${sessionId}?invitationSaved=1`);
}

export async function sendAttendanceInvitationAction(formData) {
  await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  const channels = cleanList(formData.getAll("invitationChannels"));
  if (!sessionId) throw new Error("Missing attendance session id.");
  if (!channels.length) redirect(`/attendance/${sessionId}?invitationError=${encodeURIComponent("בחר ערוץ שליחה")}`);
  if(formData.has('invitationTitle'))await persistAttendanceInvitationForm(formData);
  const current=await getAttendanceSessionById(sessionId);
  await recordAttendanceMessagePreset(sessionId,'invitation',{
    title:current.title,invitationMessage:current.invitationMessage,
    invitationWhatsAppMessage:current.invitationWhatsAppMessage,
    emailSubject:current.invitationEmailSubject,emailBody:current.invitationEmailBody,
    emailRecipientRoles:current.invitationEmailRecipientRoles,
    whatsappTemplateName:current.invitationWhatsAppTemplateName,
    whatsappTemplateLanguage:current.invitationWhatsAppTemplateLanguage,
    whatsappRecipientRoles:current.invitationWhatsAppRecipientRoles,
    attachment:current.invitationAttachment,channels
  });
  after(async () => {
    try {
      await sendAttendanceInvitation({ sessionId, channels });
    } catch (error) {
      console.error("Attendance invitation send failed", { sessionId, error: error?.message || error });
    } finally {
      revalidatePath(`/attendance/${sessionId}`);
    }
  });
  redirect(`/attendance/${sessionId}?invitationQueued=1`);
}

export async function sendAttendanceSessionEmailsAction(formData) {
  const user = await requireEmailSender();
  const sessionId = clean(formData.get("sessionId"));
  const emailSubject = clean(formData.get("emailSubject"));
  const personalMessage = clean(formData.get("personalMessage"));
  const emailResponseStatuses = cleanList(formData.getAll("emailResponseStatuses"));
  const emailRecipientRoles = cleanList(formData.getAll("emailRecipientRoles"));
  const targetStatuses = cleanList(formData.getAll("targetStatuses"));
  if (!sessionId) throw new Error("Missing attendance session id.");

  try {
    if (!emailSubject) throw new Error("יש להזין נושא מייל לפני שליחת מיילים.");
    if (!personalMessage) throw new Error("יש להזין הודעה אישית לפני שליחת מיילים.");
    if (!emailResponseStatuses.length) throw new Error("יש לבחור לפחות סטטוס אחד לעדכון דרך המייל.");
    if (!emailRecipientRoles.length) throw new Error("יש לבחור לפחות סוג נמען אחד לשליחת מיילים.");

    await updateAttendanceSessionMessaging(sessionId, {
      emailSubject,
      personalMessage,
      emailResponseStatuses,
      emailRecipientRoles
    });
    await recordAttendanceMessagePreset(sessionId,'email',{emailSubject,personalMessage,emailResponseStatuses,emailRecipientRoles,targetStatuses});
  } catch (error) {
    revalidatePath(`/attendance/${sessionId}`);
    redirect(`/attendance/${sessionId}?mailError=${encodeURIComponent(clean(error?.message) || "שליחת המיילים נכשלה")}`);
  }

  after(async () => {
    try {
      await sendAttendanceSessionEmails({
        sessionId,
        emailSubject,
        personalMessage,
        emailResponseStatuses,
        recipientRoles: emailRecipientRoles,
        targetStatuses,
        createdByUserId: user.clerk_user_id
      });
    } catch (error) {
      console.error("Attendance session email send failed", {
        sessionId,
        error: error instanceof Error ? error.message : String(error || "Unknown error")
      });
    } finally {
      revalidatePath(`/attendance/${sessionId}`);
    }
  });

  redirect(`/attendance/${sessionId}?mailQueued=1`);
}

export async function saveAttendanceSessionStudentsAction(formData) {
  await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  if (!sessionId) throw new Error("Missing attendance session id.");
  const manualStudentIds = cleanList(formData.getAll("manualStudentIds"));

  const roster = await updateAttendanceSessionManualStudents(sessionId, manualStudentIds);

  revalidatePath(`/attendance/${sessionId}`);
  redirect(`/attendance/${sessionId}?studentsSaved=1&studentsSavedCount=${roster?.students?.length || 0}`);
}

export async function setAttendanceSessionManualStudentAction(formData) {
  await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  const studentId = clean(formData.get("studentId"));
  const selected = clean(formData.get("selected")) === "1";
  if (!sessionId || !studentId) throw new Error("Missing attendance student selection.");

  await setAttendanceSessionManualStudent(sessionId, studentId, selected);
  revalidatePath(`/attendance/${sessionId}`);
  return { ok: true, studentId, selected };
}

export async function retryAttendanceWhatsAppTemplatesAction(formData) {
  const user = await requireAttendanceUser();
  if (!user.is_manager && !user.is_super_admin) throw new Error("נדרשת הרשאת מנהל.");
  const sessionId = clean(formData.get("sessionId"));
  if (!sessionId || !await getAttendanceSessionById(sessionId)) throw new Error("המפגש לא נמצא.");
  let errorMessage = "";
  try {
    await listWhatsAppCoexistenceApprovedTemplates({ manualProbe: true });
  } catch (error) {
    errorMessage = clean(error?.message) || "בדיקת ספק WhatsApp נכשלה.";
  }
  redirect(`/attendance/${sessionId}?${errorMessage ? "whatsappError=" + encodeURIComponent(errorMessage) : "whatsappCatalogReady=1"}`);
}

export async function sendAttendanceSessionWhatsAppAction(formData) {
  const user = await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  const responseStatuses = cleanList(formData.getAll("whatsappResponseStatuses"));
  const targetStatuses = cleanList(formData.getAll("targetStatuses"));
  const recipientRoles = cleanList(formData.getAll("emailRecipientRoles"));
  const imageFile = formData.get("whatsappImage");
  const useGenericTemplate = clean(formData.get("useGenericWhatsAppTemplate")) === "1";
  if (!sessionId) throw new Error("Missing attendance session id.");
  if (responseStatuses.length !== 2) {
    redirect(`/attendance/${sessionId}?whatsappError=${encodeURIComponent("יש לבחור בדיוק שני סטטוסים לעדכון דרך WhatsApp")}`);
  }
  let result;
  try {
    const media=await savedWhatsAppMedia(formData,sessionId,'whatsappImage','legacy-whatsapp');
    const personalMessage=clean(formData.get('personalMessage'));
    await recordAttendanceMessagePreset(sessionId,'legacy-whatsapp',{personalMessage,responseStatuses,targetStatuses,recipientRoles,useGenericTemplate,attachment:media.attachment||null});
    const current=await getAttendanceSessionById(sessionId);
    await updateAttendanceSessionMessaging(sessionId,{emailSubject:current.emailSubject,personalMessage,emailResponseStatuses:current.emailResponseStatuses,emailRecipientRoles:recipientRoles});
    const imageId=await media.upload();
    result = await sendAttendanceSessionWhatsApp({
      sessionId,
      personalMessage: clean(formData.get("personalMessage")),
      responseStatuses,
      targetStatuses,
      recipientRoles,
      imageId,
      useGenericTemplate,
      createdByUserId: user.clerk_user_id
    });
    if (!result.sent) {
      throw new Error(result.errors?.join("; ") || (result.missingPhones
        ? "לא נמצאו מספרי WhatsApp תקינים לנמעני המפגש."
        : "לא נשלחו הודעות WhatsApp."));
    }
  } catch (error) {
    console.error("Attendance WhatsApp batch failed", { sessionId, error: clean(error?.message) });
    redirect(`/attendance/${sessionId}?whatsappError=${encodeURIComponent(clean(error?.message) || "שליחת WhatsApp נכשלה")}`);
  }
  revalidatePath(`/attendance/${sessionId}`);
  const query = new URLSearchParams({ whatsappSent: String(result.sent), whatsappFailed: String(result.failed), whatsappMissingPhones: String(result.missingPhones) });
  if (result.errors?.length) query.set("whatsappError", result.errors.join("; "));
  redirect(`/attendance/${sessionId}?${query}`);
}

export async function sendAttendanceSessionWhatsAppApprovedTemplateAction(formData) {
  const user = await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  const templateName = clean(formData.get("whatsappTemplateName"));
  const templateLanguage = clean(formData.get("whatsappTemplateLanguage")) || "he";
  const recipientRoles = cleanList(formData.getAll("whatsappRecipientRoles"));
  const targetStatuses = cleanList(formData.getAll("whatsappTargetStatuses"));
  const responseStatuses = cleanList(formData.getAll("whatsappResponseStatuses"));
  const templateValues = Object.fromEntries(
    Array.from({ length: 20 }, (_, index) => [String(index + 1), clean(formData.get(`whatsappTemplateValue_${index + 1}`))]).filter(([, value]) => value)
  );
  const imageFile = formData.get("whatsappTemplateImage");
  if (!sessionId) throw new Error("Missing attendance session id.");
  try {
    if (!templateName) throw new Error("יש לבחור תבנית WhatsApp מאושרת.");
    if (!recipientRoles.length) throw new Error("יש לבחור לפחות סוג נמען אחד לשליחת WhatsApp.");
    const templates = await listWhatsAppCoexistenceApprovedTemplates();
    const media=await savedWhatsAppMedia(formData,sessionId,'whatsappTemplateImage','whatsapp',templateName);
    await recordAttendanceMessagePreset(sessionId,'whatsapp',{templateName,templateLanguage,recipientRoles,targetStatuses,responseStatuses,templateValues,attachment:media.attachment||null});
    const imageId=await media.upload();
    const result = await sendAttendanceSessionWhatsAppApprovedTemplate({
      sessionId,
      templateName,
      templateLanguage,
      recipientRoles,
      targetStatuses,
      responseStatuses,
      templates,
      imageId,
      parameterOverrides: templateValues,
      createdByUserId: user.clerk_user_id
    });
    if (!result.sentMessages && result.failedMessages) {
      throw new Error("שליחת WhatsApp נכשלה לכל הנמענים. בדוק את התבנית, המספרים והחיבור.");
    }
  } catch (error) {
    revalidatePath(`/attendance/${sessionId}`);
    redirect(`/attendance/${sessionId}?whatsappTemplateError=${encodeURIComponent(clean(error?.message) || "שליחת WhatsApp נכשלה")}`);
  }
  revalidatePath(`/attendance/${sessionId}`);
  redirect(`/attendance/${sessionId}?whatsappTemplateSent=1`);
}

export async function reconcileAttendanceWhatsAppRepliesAction(formData) {
  const user = await requireAttendanceUser();
  if (!user.is_manager && !user.is_super_admin) throw new Error("אין הרשאה לסנכרן תגובות.");
  const sessionId = clean(formData.get("sessionId"));
  if (!sessionId) throw new Error("Missing attendance session id.");
  const updated = await reconcileAttendanceWhatsAppReplies(sessionId);
  revalidatePath(`/attendance/${sessionId}`);
  redirect(`/attendance/${sessionId}?whatsappRepliesSynced=${updated}`);
}

export async function syncAttendanceNetworkPresenceAction(formData) {
  const user = await requireAttendanceUser();
  const sessionId = clean(formData.get("sessionId"));
  if (!sessionId) throw new Error("Missing attendance session id.");
  const result = await syncAttendanceNetworkPresence(sessionId, user.clerk_user_id);
  revalidatePath("/attendance");
  revalidatePath(`/attendance/${sessionId}`);
  return { status: result.status };
}

export async function setAttendancePresenceAutomaticAction(formData) {
  await requireAttendanceUser();
  const sessionId = clean(formData.get('sessionId'));
  if (!sessionId) throw new Error('Missing attendance session id.');
  const enabled = formData.get('enabled') === 'true';
  await setAttendancePresenceAutomatic(sessionId, enabled);
  if (enabled) await syncAttendanceNetworkPresence(sessionId);
  revalidatePath(`/attendance/${sessionId}`);
  return { ok: true };
}

export async function refreshAttendancePresenceAutomaticAction(sessionId) {
  await requireAttendanceUser();
  const id = clean(sessionId);
  if (!id) throw new Error('Missing attendance session id.');
  return runAttendancePresenceAutomatic(id);
}

export async function duplicateAttendanceSessionAction(formData) {
  const user=await requireAttendanceUser();
  const source=await getAttendanceSessionById(clean(formData.get('sourceSessionId')));
  if(!source)throw new Error('המפגש המקורי לא נמצא.');
  const session=await createAttendanceSession(meetingCloneInput(source,{
    id:crypto.randomUUID(),title:clean(formData.get('title'))||`${source.displayTitle} - חדש`,
    sessionDate:clean(formData.get('sessionDate')),createdByUserId:user.clerk_user_id
  }));
  revalidatePath('/attendance');
  redirect(`/attendance/${session.id}?created=1`);
}

async function savedWhatsAppMedia(formData,sessionId,field,channel,templateName='') {
  const file=formData.get(field);
  let attachment;
  if(file && typeof file.arrayBuffer==='function' && file.size) {
    const type=clean(file.type).toLowerCase();
    if(!['image/jpeg','image/png'].includes(type)||file.size>5*1024*1024)throw Error('אפשר לצרף JPG או PNG עד 5MB.');
    const key=`attendance-messages/${sessionId}/${crypto.randomUUID()}-${safeFileName(file.name)}`;
    const bytes=Buffer.from(await file.arrayBuffer());
    await uploadBufferToR2({key,buffer:bytes,contentType:type});
    attachment={objectKey:key,fileName:safeFileName(file.name),contentType:type,sizeBytes:file.size};
  } else {
    const preset=await getAttendanceMessagePreset(sessionId,clean(formData.get('messagePresetId')));
    if(preset?.channel===channel && (!templateName||preset.payload.templateName===templateName))attachment=preset.payload.attachment;
  }
  return {attachment, async upload(){
    if(!attachment)return '';
    const {bytes}=await getObjectBytesFromR2(attachment.objectKey);
    return uploadAttendanceWhatsAppImage(new File([bytes],attachment.fileName,{type:attachment.contentType}));
  }};
}

export async function restoreAttendanceMessagePresetAction(formData) {
  await requireAttendanceUser();
  const sessionId=clean(formData.get('sessionId'));
  const preset=await getAttendanceMessagePreset(sessionId,clean(formData.get('messagePresetId')));
  if(!preset)throw Error('הנוסח השמור לא נמצא במפגש.');
  const current=await getAttendanceSessionById(sessionId);
  if(preset.channel==='invitation') {
    await updateAttendanceSessionInvitation(sessionId,{...preset.payload,title:current.title,removeAttachment:!preset.payload.attachment});
  } else if(preset.channel==='legacy-whatsapp') {
    await updateAttendanceSessionMessaging(sessionId,{emailSubject:current.emailSubject,personalMessage:preset.payload.personalMessage,
      emailResponseStatuses:current.emailResponseStatuses,emailRecipientRoles:preset.payload.recipientRoles});
  }
  revalidatePath(`/attendance/${sessionId}`);
  redirect(`/attendance/${sessionId}?messagePresetId=${encodeURIComponent(preset.id)}`);
}
