"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { canUseAnnouncementTemplate, createAnnouncement, createAnnouncementSignature, createAnnouncementTemplate, getAnnouncementById, getAnnouncementSignatureById, getAnnouncementTemplateById, markAnnouncementPrintQueued, updateAnnouncement, updateAnnouncementTemplate, updateAnnouncementTemplateDocx, updateAnnouncementTemplateSettings } from "../../lib/announcements";
import { renderAnnouncementDocx } from "../../lib/announcement-pdf";
import { convertAnnouncementDocxToPdf } from "../../lib/announcement-converter";
import { canUsePrintQueue, createPrintJobFromBuffer, normalizePrintPlan } from "../../lib/print-jobs";
import { DOCX_CONTENT_TYPE, MAX_DOCX_TEMPLATE_BYTES, MAX_DOCX_IMPORT_BYTES, inspectAnnouncementDocx, mappedDocxFields, normalizeDocxTemplate } from "../../lib/docx-template";
import { requireAuthenticatedUser } from "../../lib/rbac";
import { isR2Configured, uploadBufferToR2, deleteObjectFromR2 } from "../../lib/r2";
import { buildResendFromAddress, sendResendEmail } from "../../lib/resend";

const DEFAULT_IMAGE_FIELD_WIDTH = 180;
const DEFAULT_IMAGE_FIELD_HEIGHT = 70;
const MAX_ANNOUNCEMENT_IMAGE_BYTES = 2 * 1024 * 1024;
function clean(value) {
  return String(value || "").trim();
}

async function sendAnnouncementEmail({ announcement, template, user }) {
  const docxFileName = `${sanitizeFileRecordName(announcement.title) || "announcement"}.docx`;
  const pdfFileName = `${sanitizeFileRecordName(announcement.title) || "announcement"}.pdf`;
  const docx = await renderAnnouncementDocx({ announcement, template });
  const pdf = await convertAnnouncementDocxToPdf(docx, docxFileName);
  const subject = announcement.title || "מסמך חדש";
  const text = `מצורפים קובץ Word וקובץ PDF עבור: ${subject}`;
  const html = `<div dir="rtl" lang="he" style="font-family:Arial,sans-serif;line-height:1.7"><h2>${escapeHtml(subject)}</h2><p>מצורפים קובץ Word וקובץ PDF שנוצר מקובץ ה־Word באמצעות שירות ההמרה.</p></div>`;

  return sendResendEmail({
    to: clean(user?.email),
    from: buildResendFromAddress("מערכת המודעות"),
    subject,
    text,
    html,
    attachments: [
      { filename: docxFileName, content: docx.toString("base64") },
      { filename: pdfFileName, content: pdf.toString("base64") }
    ],
    // Each explicit send is a new delivery. Reusing the announcement id here
    // makes Resend reject edited content as a mismatched idempotent request.
    idempotencyKey: `announcement-files-${announcement.id}-${crypto.randomUUID()}`
  });
}

function escapeHtml(value) {
  return clean(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeFileRecordName(value) {
  return clean(value)
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

function getExtension(fileName, contentType) {
  const byName = clean(fileName).split(".").pop()?.toLowerCase() || "";
  if (["png", "jpg", "jpeg", "webp", "gif"].includes(byName)) return byName;
  const byType = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif"
  };
  return byType[clean(contentType).toLowerCase()] || "bin";
}

function absoluteUrl(path) {
  const base = clean(process.env.CRM_BASE_URL || process.env.APP_BASE_URL || process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL);
  if (!base) return clean(path);
  const normalizedBase = /^https?:\/\//i.test(base) ? base : `https://${base}`;
  return `${normalizedBase.replace(/\/$/, "")}${clean(path).startsWith("/") ? clean(path) : `/${clean(path)}`}`;
}

function numberFromForm(formData, key, fallback) {
  const numeric = Number(clean(formData.get(key)));
  return Number.isFinite(numeric) ? numeric : fallback;
}

function postgresDateOrNull(value) {
  const raw = clean(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const date = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10) === raw ? raw : null;
}

function layoutFromForm(formData) {
  return {
    header: {
      top: numberFromForm(formData, "headerTop", 9),
      left: numberFromForm(formData, "headerLeft", 9),
      right: numberFromForm(formData, "headerRight", 9),
      fontSize: numberFromForm(formData, "headerFontSize", 30),
      textAlign: clean(formData.get("headerAlign")) || "center",
      fontWeight: numberFromForm(formData, "headerFontWeight", 700)
    },
    body: {
      top: numberFromForm(formData, "bodyTop", 27),
      left: numberFromForm(formData, "bodyLeft", 10),
      right: numberFromForm(formData, "bodyRight", 10),
      bottom: numberFromForm(formData, "bodyBottom", 18),
      fontSize: numberFromForm(formData, "bodyFontSize", 24),
      lineHeight: numberFromForm(formData, "bodyLineHeight", 1.55),
      textAlign: clean(formData.get("bodyAlign")) || "center",
      fontWeight: numberFromForm(formData, "bodyFontWeight", 400)
    },
    footer: {
      bottom: numberFromForm(formData, "footerBottom", 8),
      left: numberFromForm(formData, "footerLeft", 9),
      right: numberFromForm(formData, "footerRight", 9),
      fontSize: numberFromForm(formData, "footerFontSize", 26),
      textAlign: clean(formData.get("footerAlign")) || "center",
      fontWeight: numberFromForm(formData, "footerFontWeight", 700)
    }
  };
}

function announcementLayoutFromForm(formData) {
  return {
    body: {
      top: numberFromForm(formData, "bodyTop", 27),
      left: numberFromForm(formData, "bodyLeft", 10),
      right: numberFromForm(formData, "bodyRight", 10),
      bottom: numberFromForm(formData, "bodyBottom", 18),
      fontSize: numberFromForm(formData, "bodyFontSize", 24),
      lineHeight: numberFromForm(formData, "bodyLineHeight", 1.55),
      textAlign: clean(formData.get("bodyAlign")) || "center",
      fontWeight: 400
    }
  };
}

function templateImageAssetUrl(objectKey) {
  const key = clean(objectKey);
  if (!key) return "";
  return absoluteUrl(`/api/announcements/assets/${encodeURIComponent(Buffer.from(key).toString("base64url"))}`);
}

async function uploadAnnouncementImageField({ file, announcementId, fieldKey }) {
  if (!file || typeof file.arrayBuffer !== "function" || !clean(file.name)) return null;
  const contentType = clean(file.type).toLowerCase();
  if (contentType && !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(contentType)) {
    throw new Error("בשדה תמונה ניתן להעלות PNG, JPG, WEBP או GIF בלבד.");
  }
  const size = Number(file.size || 0);
  if (!size) throw new Error("קובץ התמונה ריק.");
  if (size > MAX_ANNOUNCEMENT_IMAGE_BYTES) throw new Error("ניתן לצרף תמונה עד 2MB.");
  if (!isR2Configured()) throw new Error("R2 לא מוגדר עדיין ב-ENV");

  const extension = getExtension(file.name, contentType);
  const key = `announcement-assets/${clean(announcementId)}/${clean(fieldKey) || "image"}.${extension}`;
  const bytes = Buffer.from(await file.arrayBuffer());
  await uploadBufferToR2({
    key,
    buffer: bytes,
    contentType: contentType || "application/octet-stream",
    contentDisposition: `inline; filename="${clean(file.name).replace(/"/g, "_")}"`
  });
  return {
    objectKey: key,
    url: templateImageAssetUrl(key),
    contentType: contentType || "application/octet-stream",
    fileName: clean(file.name)
  };
}

async function resolveImageFieldValue({ field, formData, announcementId }) {
  const key = clean(field.key);
  const source = clean(formData.get(`fieldImageSource:${key}`)) || "signature";
  const width = Math.max(1, Math.min(2000, Number(clean(formData.get(`fieldImageWidth:${key}`)) || DEFAULT_IMAGE_FIELD_WIDTH) || DEFAULT_IMAGE_FIELD_WIDTH));
  const height = Math.max(1, Math.min(2000, Number(clean(formData.get(`fieldImageHeight:${key}`)) || DEFAULT_IMAGE_FIELD_HEIGHT) || DEFAULT_IMAGE_FIELD_HEIGHT));

  if (source === "upload") {
    const uploaded = await uploadAnnouncementImageField({
      file: formData.get(`fieldImageFile:${key}`),
      announcementId,
      fieldKey: key
    });
    if (!uploaded) {
      return null;
    }
    return {
      type: "image",
      source: "upload",
      url: uploaded.url,
      objectKey: uploaded.objectKey,
      width,
      height
    };
  }

  const url = source === "manual"
    ? clean(formData.get(`fieldImageUrl:${key}`))
    : clean(formData.get(`fieldImageUrl:${key}`));
  if (source === "signature") {
    const signatureId = clean(formData.get(`fieldSignatureId:${key}`));
    if (!signatureId) return null;
    const signature = await getAnnouncementSignatureById(signatureId);
    if (!signature) throw new Error(`החתימה עבור ${field.label || key} לא נמצאה במאגר.`);
    return {
      type: "image",
      source: "signature",
      signatureId: signature.id,
      signatureName: signature.name,
      width: width || signature.width,
      height: height || signature.height
    };
  }
  if (!url) {
    return null;
  }
  if (!/^https?:\/\//i.test(url)) throw new Error(`קישור התמונה עבור ${field.label || key} חייב להתחיל ב-http או https.`);
  return {
    type: "image",
    source: source === "manual" ? "manual" : "signature",
    url,
    width,
    height
  };
}

function lineDisplayValue(value) {
  if (value && typeof value === "object" && value.type === "image") return value.signatureName || value.fileName || value.url || "תמונה";
  return clean(value);
}

async function validateTemplateFields(template, formData, { announcementId } = {}) {
  const values = {};
  const lines = [];

  for (const field of template.fields || []) {
    const key = clean(field.key);
    if (!key) continue;
    if (clean(field.type) === "image") {
      const imageValue = await resolveImageFieldValue({ field, formData, announcementId });
      values[key] = imageValue;
      if (imageValue) lines.push({ label: clean(field.label) || key, key, value: imageValue, multiline: false, image: true });
      continue;
    }
    const value = clean(formData.get(`field:${key}`));
    if (field.maxLength && value.length > Number(field.maxLength)) {
      throw new Error(`${field.label || key} ארוך מדי. ניתן להזין עד ${field.maxLength} תווים.`);
    }
    values[key] = value;
    if (value) lines.push({ label: clean(field.label) || key, key, value, multiline: field.type === "multiline" });
  }

  if (template.docxObjectKey) {
    const signatureId = clean(formData.get("docxSignatureId"));
    const signature = signatureId ? await getAnnouncementSignatureById(signatureId) : null;
    if (signatureId && !signature) throw new Error("החתימה שנבחרה לא נמצאה במאגר.");
    values.docxSignature = signature ? {
      type: "image",
      source: "signature",
      signatureId: signature.id,
      signatureName: signature.name,
      width: signature.width,
      height: signature.height
    } : null;
  }

  return { values, lines };
}

function titleForAnnouncement(template, fields) {
  return clean(fields.title)
    || clean(fields.name)
    || clean(fields.date && `${template.name} - ${fields.date}`)
    || clean(template.name)
    || "מודעה";
}

function recordNameFromForm(formData, fallback = "") {
  const recordName = sanitizeFileRecordName(formData.get("recordName"));
  if (recordName) return recordName;
  const fallbackName = sanitizeFileRecordName(fallback);
  if (fallbackName) return fallbackName;
  throw new Error("יש להזין שם רשומה תקין. תווים לא חוקיים לשם קובץ יוסרו אוטומטית.");
}

function bodyTextForAnnouncement(template, lines) {
  if (lines.length === 1 && ["body", "sources", "source"].includes(lines[0].key)) return lineDisplayValue(lines[0].value);
  return [
    template.name,
    ...lines.map((line) => `${line.label}: ${lineDisplayValue(line.value)}`)
  ].filter(Boolean).join("\n");
}

function bodyHtmlForAnnouncement(template, lines) {
  if (lines.length === 1 && ["body", "sources", "source"].includes(lines[0].key)) {
    return `<p>${escapeHtml(lineDisplayValue(lines[0].value)).replace(/\n/g, "<br>")}</p>`;
  }

  const parts = [`<h2>${escapeHtml(template.name)}</h2>`];
  for (const line of lines) {
    const value = escapeHtml(lineDisplayValue(line.value)).replace(/\n/g, "<br>");
    parts.push(`<p><strong>${escapeHtml(line.label)}:</strong><br>${value}</p>`);
  }
  return parts.join("");
}

function queuedAnnouncementLayout(template, bodyText) {
  const length = clean(bodyText).length;
  const isSources = template.category === "sources";
  return {
    body: {
      top: isSources ? 17 : 22,
      left: 11,
      right: 11,
      bottom: 15,
      fontSize: length > 1100 ? 18 : length > 700 ? 20 : isSources ? 21 : 24,
      lineHeight: isSources ? 1.45 : 1.5,
      textAlign: isSources ? "right" : "center",
      fontWeight: 400
    }
  };
}

function templateFieldDefinitions(template) {
  return (template.fields || []).map((field) => ({
    key: clean(field.key),
    templateFieldId: clean(field.templateFieldId),
    label: clean(field.label),
    type: clean(field.type) || "text",
    required: Boolean(field.required),
    maxLength: Number(field.maxLength || 0) || null
  }));
}

function printJobUserMetadata(user) {
  return {
    id: clean(user?.clerk_user_id),
    email: clean(user?.email),
    displayName: clean(user?.display_name),
    role: clean(user?.role),
    isSuperAdmin: Boolean(user?.is_super_admin)
  };
}

function fieldValuesByTemplateId(template, values) {
  const result = {};
  for (const field of template.fields || []) {
    const templateFieldId = clean(field.templateFieldId);
    const key = clean(field.key);
    if (!templateFieldId || !key) continue;
    const value = values[key];
    result[templateFieldId] = value && typeof value === "object" ? value : clean(value);
  }
  return result;
}

function legacyGoogleDocsMetadata({ template, values, outputMode }) {
  const parameters = fieldValuesByTemplateId(template, values);
  return {
    enabled: outputMode === "email",
    route: "legacy-google-docs",
    engine: "google-docs",
    templateKey: clean(template?.templateKey),
    templateId: clean(template?.id),
    googleDocsUrl: clean(template?.googleDocsUrl),
    googleDocsId: clean(template?.googleDocsId),
    parameters,
    fields: values
  };
}

async function uploadTemplateBlank(file, templateId) {
  if (!file || typeof file.arrayBuffer !== "function" || !clean(file.name)) {
    return { key: "", contentType: "" };
  }
  const contentType = clean(file.type).toLowerCase();
  if (contentType && !["image/png", "image/jpeg", "image/webp"].includes(contentType)) {
    throw new Error("בשלב זה ניתן להעלות לבלנק רק PNG, JPG או WEBP");
  }
  if (!isR2Configured()) {
    throw new Error("R2 לא מוגדר עדיין ב-ENV");
  }
  const extension = getExtension(file.name, contentType);
  const key = `announcement-templates/${templateId}/blank.${extension}`;
  const bytes = Buffer.from(await file.arrayBuffer());
  await uploadBufferToR2({
    key,
    buffer: bytes,
    contentType: contentType || "application/octet-stream"
  });
  return { key, contentType: contentType || "application/octet-stream" };
}

async function uploadTemplateDocx(file, templateId) {
  if (!file || typeof file.arrayBuffer !== "function" || !clean(file.name)) {
    return { key: "", fileName: "", contentType: "" };
  }
  const fileName = clean(file.name).replace(/[^\x20-\x7E\u0590-\u05FF._ -]+/g, "_").slice(0, 160) || "template.docx";
  const contentType = clean(file.type).toLowerCase();
  if (!/\.docx$/i.test(fileName) && contentType !== DOCX_CONTENT_TYPE) {
    throw new Error("יש להעלות קובץ Word מסוג DOCX בלבד.");
  }
  const size = Number(file.size || 0);
  if (!size) throw new Error("קובץ ה־DOCX ריק.");
  if (size > MAX_DOCX_TEMPLATE_BYTES) throw new Error("ניתן להעלות תבנית Word עד 15MB.");
  if (!isR2Configured()) throw new Error("R2 לא מוגדר עדיין ב־ENV.");

  const normalized = normalizeDocxTemplate(Buffer.from(await file.arrayBuffer()));
  const key = `announcement-templates/${clean(templateId)}/template.docx`;
  await uploadBufferToR2({
    key,
    buffer: normalized,
    contentType: DOCX_CONTENT_TYPE,
    contentDisposition: `inline; filename="${fileName.replace(/"/g, "_")}"`
  });
  return { key, fileName, contentType: DOCX_CONTENT_TYPE };
}

async function uploadSignatureImage(file, signatureId) {
  if (!file || typeof file.arrayBuffer !== "function" || !clean(file.name)) {
    throw new Error("יש לבחור קובץ חתימה.");
  }
  const contentType = clean(file.type).toLowerCase();
  if (contentType && !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(contentType)) {
    throw new Error("ניתן להעלות חתימה מסוג PNG, JPG, WEBP או GIF בלבד.");
  }
  const size = Number(file.size || 0);
  if (!size) throw new Error("קובץ החתימה ריק.");
  if (size > MAX_ANNOUNCEMENT_IMAGE_BYTES) throw new Error("ניתן להעלות חתימה עד 2MB.");
  if (!isR2Configured()) throw new Error("R2 לא מוגדר עדיין ב-ENV");

  const extension = getExtension(file.name, contentType);
  const key = `announcement-signatures/${clean(signatureId)}.${extension}`;
  const bytes = Buffer.from(await file.arrayBuffer());
  await uploadBufferToR2({
    key,
    buffer: bytes,
    contentType: contentType || "application/octet-stream",
    contentDisposition: `inline; filename="${clean(file.name).replace(/"/g, "_")}"`
  });
  return { key, contentType: contentType || "application/octet-stream" };
}

async function requireAnnouncementEditor() {
  const user = await requireAuthenticatedUser();
  if (!user.can_use_announcement_templates) {
    redirect("/unauthorized");
  }
  return user;
}

async function requireAnnouncementTemplateAdmin() {
  const user = await requireAuthenticatedUser();
  if (!user.is_super_admin) {
    redirect("/unauthorized");
  }
  return user;
}

function templateFieldsFromForm(formData) {
  const fieldCount = Number(clean(formData.get("fieldCount")) || 0);
  const fields = [];

  for (let index = 0; index < fieldCount; index += 1) {
    const templateFieldId = clean(formData.get(`fieldTemplateFieldId:${index}`));
    const key = clean(formData.get(`fieldKey:${index}`)) || fieldKeyFromTemplateId(templateFieldId, index);
    const label = clean(formData.get(`fieldLabel:${index}`));
    if (!key && !templateFieldId && !label) continue;

    fields.push({
      key,
      templateFieldId,
      label,
      type: fieldTypeFromForm(formData, index, templateFieldId, label),
      required: false,
      maxLength: Number(clean(formData.get(`fieldMaxLength:${index}`)) || 0) || undefined
    });
  }

  return fields;
}

function fieldTypeFromForm(formData, index, templateFieldId, label) {
  const explicitType = clean(formData.get(`fieldType:${index}`));
  if (explicitType === "multiline") return "multiline";
  if (explicitType === "image") return "image";
  if (explicitType === "text") return "text";
  const hint = `${templateFieldId} ${label}`;
  if (/body|data|source|sources|תוכן|מקור|מראה/i.test(hint)) return "multiline";
  return "text";
}

function fieldKeyFromTemplateId(templateFieldId, index) {
  const normalized = clean(templateFieldId)
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return normalized || `field_${index + 1}`;
}

function categoryFromForm(value) {
  const category = clean(value);
  if (["announcement", "letter", "sources"].includes(category)) return category;
  return "announcement";
}

function allowedTemplateRolesFromForm(formData) {
  const roles = formData.getAll("allowedRoles").map(clean).filter(Boolean);
  return roles.filter((role) => ["marei_mekomot"].includes(role));
}

export async function createAnnouncementTemplateAction(formData) {
  const user = await requireAnnouncementTemplateAdmin();
  const templateId = crypto.randomUUID();
  const name = clean(formData.get("name"));
  const generatorName = clean(formData.get("generatorName")) || name;
  const category = categoryFromForm(formData.get("category"));

  if (!name) {
    redirect("/announcements?error=יש להזין שם תבנית");
  }

  let docx = null;
  try {
    let fields = templateFieldsFromForm(formData);
    if (clean(formData.get("templateSource")) === "docx") {
      const file = formData.get("docxFile");
      if (!file || typeof file.arrayBuffer !== "function" || !/\.docx$/i.test(clean(file.name))) throw new Error("יש לבחור קובץ Word מסוג DOCX.");
      if (file.size > MAX_DOCX_IMPORT_BYTES) throw new Error("ניתן להעלות קובץ Word עד 4MB.");
      const inspected = inspectAnnouncementDocx(Buffer.from(await file.arrayBuffer()));
      fields = mappedDocxFields(inspected.fields, fields);
      docx = await uploadTemplateDocx(file, templateId);
    }
    await createAnnouncementTemplate({
      id: templateId,
      name,
      templateKey: clean(formData.get("templateKey")) || undefined,
      generatorName,
      googleDocsUrl: formData.get("googleDocsUrl"),
      category,
      fields,
      docx,
      allowedRoles: allowedTemplateRolesFromForm(formData),
      isPreferred: clean(formData.get("isPreferred")) === "on",
      headerText: generatorName,
      footerText: "",
      layout: undefined,
      createdByUserId: user.clerk_user_id
    });
  } catch (error) {
    if (docx?.key) await getAnnouncementTemplateById(templateId).then((existing) => existing ? null : deleteObjectFromR2(docx.key)).catch(() => null);
    redirect(`/announcements?error=${encodeURIComponent(error?.message || "יצירת התבנית נכשלה")}`);
  }

  revalidatePath("/announcements");
  redirect("/announcements?templateCreated=1");
}

export async function updateAnnouncementTemplateAction(formData) {
  await requireAnnouncementEditor();
  const templateId = clean(formData.get("templateId"));
  const current = await getAnnouncementTemplateById(templateId);
  if (!current) {
    redirect("/announcements?error=התבנית לא נמצאה");
  }

  const blankFile = formData.get("blankFile");
  const docxFile = formData.get("docxFile");
  let blankObjectKey = current.blankObjectKey;
  let blankContentType = current.blankContentType;
  let docx = {
    objectKey: current.docxObjectKey,
    fileName: current.docxFileName,
    contentType: current.docxContentType
  };

  try {
    if (blankFile && typeof blankFile.arrayBuffer === "function" && clean(blankFile.name)) {
      const uploaded = await uploadTemplateBlank(blankFile, templateId);
      blankObjectKey = uploaded.key;
      blankContentType = uploaded.contentType;
    }
    if (docxFile && typeof docxFile.arrayBuffer === "function" && clean(docxFile.name)) {
      docx = await uploadTemplateDocx(docxFile, templateId);
    }

    await updateAnnouncementTemplate(templateId, {
      name: clean(formData.get("name")),
      headerText: clean(formData.get("headerText")),
      footerText: clean(formData.get("footerText")),
      blankObjectKey,
      blankContentType,
      layout: layoutFromForm(formData)
    });
    if (docx.objectKey) {
      await updateAnnouncementTemplateDocx(templateId, docx);
    }
  } catch (error) {
    redirect(`/announcements/templates/${templateId}?error=${encodeURIComponent(error?.message || "עדכון התבנית נכשל")}`);
  }

  revalidatePath("/announcements");
  revalidatePath(`/announcements/templates/${templateId}`);
  redirect(`/announcements/templates/${templateId}?updated=1`);
}

export async function createAnnouncementAction(formData) {
  const user = await requireAnnouncementEditor();
  const announcementId = crypto.randomUUID();

  try {
    await createAnnouncement({
      id: announcementId,
      title: recordNameFromForm(formData, formData.get("title")),
      announcementDate: clean(formData.get("announcementDate")),
      bodyText: clean(formData.get("bodyText")),
      bodyHtml: clean(formData.get("bodyHtml")),
      layoutOverride: announcementLayoutFromForm(formData),
      templateId: clean(formData.get("templateId")),
      createdByUserId: user.clerk_user_id
    });
  } catch (error) {
    redirect(`/announcements/new?error=${encodeURIComponent(error?.message || "יצירת המודעה נכשלה")}`);
  }

  revalidatePath("/announcements");
  redirect(`/announcements/${announcementId}?created=1`);
}

export async function createQueuedAnnouncementAction(formData) {
  const user = await requireAnnouncementEditor();

  const templateId = clean(formData.get("templateId"));
  const requestedOutputMode = clean(formData.get("outputMode"));
  const outputMode = ["download", "email", "print"].includes(requestedOutputMode) ? requestedOutputMode : "download";
  if (outputMode !== "download" && !canUsePrintQueue(user)) redirect("/unauthorized");
  const copies = numberFromForm(formData, "copies", 1);
  const printPlan = normalizePrintPlan(formData.get("printPlan"));
  const announcementId = crypto.randomUUID();
  let announcement = null;
  let template = null;
  let values = {};
  let lines = [];
  let title = "";
  let bodyText = "";
  let bodyHtml = "";

  try {
    template = await getAnnouncementTemplateById(templateId);
    if (!template) throw new Error("התבנית לא נמצאה");
    if (!canUseAnnouncementTemplate(user, template)) throw new Error("אין הרשאה להשתמש בתבנית זו");

    const validated = await validateTemplateFields(template, formData, { announcementId });
    values = validated.values;
    lines = validated.lines;
    title = titleForAnnouncement(template, values);
    title = recordNameFromForm(formData, title);
    bodyText = bodyTextForAnnouncement(template, lines);
    bodyHtml = bodyHtmlForAnnouncement(template, lines);

    announcement = await createAnnouncement({
      id: announcementId,
      title,
      announcementDate: postgresDateOrNull(values.date),
      bodyText,
      bodyHtml,
      layoutOverride: queuedAnnouncementLayout(template, bodyText),
      templateId: template.id,
      templateKey: template.templateKey,
      templateFields: values,
      createdByUserId: user.clerk_user_id
    });
  } catch (error) {
    console.error("announcement_create_failed", {
      templateId,
      message: clean(error?.message),
      userId: clean(user?.clerk_user_id)
    });
    redirect(`/announcements?error=${encodeURIComponent(clean(error?.message) || "יצירת המודעה נכשלה")}`);
  }

  if (outputMode === "download") {
    revalidatePath("/announcements");
    redirect(`/api/announcements/${announcement.id}/pdf?download=1`);
  }

  if (outputMode === "email") {
    try {
      await sendAnnouncementEmail({ announcement, template, user });
    } catch (error) {
      redirect(`/announcements/${announcement.id}?created=1&error=${encodeURIComponent(clean(error?.message) || "שליחת הקבצים במייל נכשלה")}`);
    }
    revalidatePath("/announcements");
    redirect("/announcements?created=1&emailed=1");
  }

  try {
    const renderedDocx = await renderAnnouncementDocx({ announcement, template });
    const pdf = await convertAnnouncementDocxToPdf(renderedDocx, `${sanitizeFileRecordName(title) || "announcement"}.docx`);
    const printJob = await createPrintJobFromBuffer({
      buffer: pdf,
      fileName: `${title}.pdf`,
      contentType: "application/pdf",
      outputMode,
      sourceType: "announcement",
      sourceId: announcement.id,
      sourceMetadata: {
        announcement: {
          id: announcement.id,
          title: announcement.title,
          date: announcement.announcementDate,
          bodyText: announcement.bodyText
        },
        template: {
          id: template.id,
          templateKey: template.templateKey,
          name: template.name,
          generatorName: template.generatorName,
          googleDocsUrl: template.googleDocsUrl,
          googleDocsId: template.googleDocsId,
          category: template.category,
          version: template.version,
          engine: outputMode === "email" ? "google-docs" : template.engine,
          allowedRoles: template.allowedRoles
        },
        fields: values,
        legacyGoogleDocs: legacyGoogleDocsMetadata({ template, values, outputMode }),
        fieldValuesByTemplateId: fieldValuesByTemplateId(template, values),
        fieldDefinitions: templateFieldDefinitions(template),
        user: printJobUserMetadata(user)
      },
      copies,
      printPlan,
      uploadedByUserId: user.clerk_user_id,
      user
    });

    await markAnnouncementPrintQueued(announcement.id, printJob.id);
  } catch (error) {
    console.error("announcement_queue_failed", {
      announcementId: announcement?.id,
      templateId: template?.id,
      message: clean(error?.message),
      userId: clean(user?.clerk_user_id)
    });
    revalidatePath("/announcements");
    redirect(`/announcements/${announcement.id}?created=1&error=${encodeURIComponent(clean(error?.message) || "המודעה נשמרה, אבל השליחה לשרת המקומי נכשלה")}`);
  }

  revalidatePath("/announcements");
  revalidatePath("/print");
  redirect("/announcements?created=1&queued=1");
}

export async function updateAnnouncementTemplateGoogleDocsAction(formData) {
  await requireAnnouncementTemplateAdmin();
  const templateId = clean(formData.get("templateId"));
  const docxFile = formData.get("docxFile");

  try {
    await updateAnnouncementTemplateSettings(templateId, {
      name: formData.get("name"),
      googleDocsUrl: formData.get("googleDocsUrl"),
      fields: templateFieldsFromForm(formData),
      allowedRoles: allowedTemplateRolesFromForm(formData),
      isPreferred: clean(formData.get("isPreferred")) === "on"
    });
    if (docxFile && typeof docxFile.arrayBuffer === "function" && clean(docxFile.name)) {
      await updateAnnouncementTemplateDocx(templateId, await uploadTemplateDocx(docxFile, templateId));
    }
  } catch (error) {
    redirect(`/announcements?error=${encodeURIComponent(clean(error?.message) || "שמירת התבנית נכשלה")}`);
  }

  revalidatePath("/announcements");
  redirect("/announcements?templateUpdated=1");
}

export async function createAnnouncementSignatureAction(formData) {
  const user = await requireAnnouncementTemplateAdmin();
  const signatureId = crypto.randomUUID();
  const name = clean(formData.get("signatureName"));

  try {
    if (!name) throw new Error("יש להזין שם לחתימה.");
    const uploaded = await uploadSignatureImage(formData.get("signatureFile"), signatureId);
    await createAnnouncementSignature({
      id: signatureId,
      name,
      objectKey: uploaded.key,
      contentType: uploaded.contentType,
      width: numberFromForm(formData, "signatureWidth", DEFAULT_IMAGE_FIELD_WIDTH),
      height: numberFromForm(formData, "signatureHeight", DEFAULT_IMAGE_FIELD_HEIGHT),
      createdByUserId: user.clerk_user_id
    });
  } catch (error) {
    redirect(`/announcements?error=${encodeURIComponent(clean(error?.message) || "העלאת החתימה נכשלה")}`);
  }

  revalidatePath("/announcements");
  redirect("/announcements?signatureCreated=1");
}

export async function updateQueuedAnnouncementAction(formData) {
  const user = await requireAnnouncementEditor();
  const announcementId = clean(formData.get("announcementId"));
  const submitMode = clean(formData.get("submitMode"));
  const shouldDownload = submitMode === "download";
  const shouldQueue = ["email", "print"].includes(submitMode);
  const outputMode = submitMode === "print" ? "print" : "email";
  const copies = submitMode === "print" ? numberFromForm(formData, "copies", 1) : 1;
  const printPlan = normalizePrintPlan(formData.get("printPlan"));
  let redirectTarget = announcementId ? `/announcements/${announcementId}` : "/announcements";
  let redirectSuffix = "updated=1";

  try {
    const current = await getAnnouncementById(announcementId);
    if (!current) throw new Error("המודעה לא נמצאה");
    redirectTarget = `/announcements/${current.id}`;

    const template = await getAnnouncementTemplateById(current.templateId);
    if (!template) throw new Error("התבנית של המודעה לא נמצאה");
    if (!canUseAnnouncementTemplate(user, template)) throw new Error("אין הרשאה להשתמש בתבנית זו");
    if (shouldQueue && !canUsePrintQueue(user)) throw new Error("אין הרשאה לשליחה לתור");

    const { values, lines } = await validateTemplateFields(template, formData, { announcementId: current.id });
    const title = recordNameFromForm(formData, titleForAnnouncement(template, values));
    const bodyText = bodyTextForAnnouncement(template, lines);
    const bodyHtml = bodyHtmlForAnnouncement(template, lines);

    const updatedAnnouncement = await updateAnnouncement(current.id, {
      title,
      announcementDate: postgresDateOrNull(values.date) || current.announcementDate,
      bodyText,
      bodyHtml,
      layoutOverride: queuedAnnouncementLayout(template, bodyText),
      templateId: template.id,
      templateKey: template.templateKey,
      templateFields: values
    });

    if (shouldQueue) {
      if (outputMode === "email") {
        await sendAnnouncementEmail({ announcement: updatedAnnouncement, template, user });
        redirectSuffix = "updated=1&emailed=1";
      } else {
        const renderedDocx = await renderAnnouncementDocx({ announcement: updatedAnnouncement, template });
        const pdf = await convertAnnouncementDocxToPdf(renderedDocx, `${sanitizeFileRecordName(title) || "announcement"}.docx`);
        const printJob = await createPrintJobFromBuffer({
          buffer: pdf,
          fileName: `${title}.pdf`,
          contentType: "application/pdf",
          outputMode,
          sourceType: "announcement",
          sourceId: updatedAnnouncement.id,
          sourceMetadata: {
            announcement: {
              id: updatedAnnouncement.id,
              title: updatedAnnouncement.title,
              date: updatedAnnouncement.announcementDate,
              bodyText: updatedAnnouncement.bodyText
            },
            template: {
              id: template.id,
              templateKey: template.templateKey,
              name: template.name,
              generatorName: template.generatorName,
              googleDocsUrl: template.googleDocsUrl,
              googleDocsId: template.googleDocsId,
              category: template.category,
              version: template.version,
              engine: outputMode === "email" ? "google-docs" : template.engine,
              allowedRoles: template.allowedRoles
            },
            fields: values,
            legacyGoogleDocs: legacyGoogleDocsMetadata({ template, values, outputMode }),
            fieldValuesByTemplateId: fieldValuesByTemplateId(template, values),
            fieldDefinitions: templateFieldDefinitions(template),
            user: printJobUserMetadata(user)
          },
          copies,
          printPlan,
          uploadedByUserId: user.clerk_user_id,
          user
        });

        await markAnnouncementPrintQueued(updatedAnnouncement.id, printJob.id);
        redirectSuffix = `updated=1&queued=${outputMode}`;
      }
    }
  } catch (error) {
    redirect(`${redirectTarget}?error=${encodeURIComponent(clean(error?.message) || "עדכון המודעה נכשל")}`);
  }

  revalidatePath("/announcements");
  revalidatePath(`/announcements/${announcementId}`);
  revalidatePath("/print");
  if (shouldDownload) {
    redirect(`/api/announcements/${encodeURIComponent(announcementId)}/pdf?download=1&v=${Date.now()}`);
  }
  redirect(`${redirectTarget}?${redirectSuffix}`);
}

export async function printAnnouncementAction(formData) {
  const user = await requireAnnouncementEditor();
  if (!canUsePrintQueue(user)) redirect("/unauthorized");

  const announcementId = clean(formData.get("announcementId"));
  const copies = formData.get("copies");
  let redirectTarget = "/announcements";

  try {
    const announcement = await getAnnouncementById(announcementId);
    if (!announcement) throw new Error("המודעה לא נמצאה");
    redirectTarget = `/announcements/${announcement.id}`;
    const template = await getAnnouncementTemplateById(announcement.templateId);
    if (!template) throw new Error("התבנית של המודעה לא נמצאה");

    const renderedDocx = await renderAnnouncementDocx({ announcement, template });
    const pdf = await convertAnnouncementDocxToPdf(renderedDocx, `${sanitizeFileRecordName(announcement.title) || "announcement"}.docx`);
    await createPrintJobFromBuffer({
      buffer: pdf,
      fileName: `${recordNameFromForm(formData, announcement.title)}.pdf`,
      contentType: "application/pdf",
      sourceType: "announcement",
      sourceId: announcement.id,
      sourceMetadata: {
        announcement: {
          id: announcement.id,
          title: announcement.title,
          date: announcement.announcementDate,
          bodyText: announcement.bodyText
        },
        template: {
          id: template.id,
          templateKey: template.templateKey,
          name: template.name,
          generatorName: template.generatorName,
          googleDocsUrl: template.googleDocsUrl,
          googleDocsId: template.googleDocsId,
          category: template.category,
          version: template.version,
          engine: template.engine,
          allowedRoles: template.allowedRoles
        },
        fields: announcement.templateFields || {},
        fieldValuesByTemplateId: fieldValuesByTemplateId(template, announcement.templateFields || {}),
        fieldDefinitions: templateFieldDefinitions(template),
        user: printJobUserMetadata(user)
      },
      copies,
      printPlan: normalizePrintPlan(formData.get("printPlan")),
      uploadedByUserId: user.clerk_user_id
    });
  } catch (error) {
    redirect(`${redirectTarget}?error=${encodeURIComponent(clean(error?.message) || "שליחת המודעה להדפסה נכשלה")}`);
  }

  revalidatePath("/print");
  redirect(`${redirectTarget}?printQueued=1`);
}

export async function updateAnnouncementAction(formData) {
  await requireAnnouncementEditor();
  const announcementId = clean(formData.get("announcementId"));

  try {
    await updateAnnouncement(announcementId, {
      title: recordNameFromForm(formData, formData.get("title")),
      announcementDate: clean(formData.get("announcementDate")),
      bodyText: clean(formData.get("bodyText")),
      bodyHtml: clean(formData.get("bodyHtml")),
      layoutOverride: announcementLayoutFromForm(formData),
      templateId: clean(formData.get("templateId"))
    });
  } catch (error) {
    redirect(`/announcements/${announcementId}?error=${encodeURIComponent(error?.message || "עדכון המודעה נכשל")}`);
  }

  revalidatePath("/announcements");
  revalidatePath(`/announcements/${announcementId}`);
  redirect(`/announcements/${announcementId}?updated=1`);
}
