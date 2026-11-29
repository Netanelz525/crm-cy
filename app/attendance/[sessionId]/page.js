import DuplicateMeetingSubmit from "../duplicate-meeting-submit";
import {listAttendanceMessagePresets} from "../../../lib/attendance";
import NetworkPresencePanel from "../network-presence-panel";
import AttendanceLockDateField from "../lock-date-field";
import { israelDate } from "../../../lib/attendance-presence-policy.mjs";
import { PRESENCE_MESSAGES } from "../../../lib/presence-messages.mjs";
import Link from "next/link";
import { withAttendanceWhatsAppReplies } from "../../../lib/attendance-whatsapp-replies.js";
import { redirect } from "next/navigation";
import AttendanceRosterClient from "../attendance-roster-client";
import AttendanceEmailSendSubmit from "../attendance-email-send-submit";
import AttendanceWhatsAppSendSubmit from "../attendance-whatsapp-send-submit";
import AttendanceMessageComposer from "../attendance-message-composer";
import {
  saveAttendanceSessionDetailsAction,
  saveAttendanceSessionResponsibilityAction,
  saveAttendanceSessionInvitationAction,
  saveAttendanceSessionStatusesAction,
  saveAttendanceSessionMessagingAction,
  saveAttendanceSessionStudentsAction,
  setAttendanceSessionManualStudentAction,
  sendAttendanceSessionEmailsAction,
  sendAttendanceSessionWhatsAppAction,
  retryAttendanceWhatsAppTemplatesAction,
  sendAttendanceSessionWhatsAppApprovedTemplateAction,
  duplicateAttendanceSessionAction,
  restoreAttendanceMessagePresetAction,
  sendAttendanceInvitationAction,
  setAttendanceSessionLockAction,
  reconcileAttendanceWhatsAppRepliesAction,
  syncAttendanceSessionStudentsAction
} from "../actions";
import {
  ATTENDANCE_EMAIL_RECIPIENT_LABELS,
  ATTENDANCE_SELECTABLE_SESSION_TYPE_ORDER,
  ATTENDANCE_SESSION_TYPE_LABELS,
  getAttendanceRoster,
  listAttendanceResponsibleUsers
} from "../../../lib/attendance";
import { ATTENDANCE_EXPORT_SORT_LABELS as PDF_SORT_LABELS } from "../../../lib/attendance-exports";
import { getCurrentAppUser, signInRedirectUrl } from "../../../lib/rbac";
import { getResendConfigStatus } from "../../../lib/resend";
import { listWhatsAppCoexistenceApprovedTemplates } from "../../../lib/attendance-whatsapp";
import { getAttendanceInvitationRecipientCounts } from "../../../lib/attendance-invitations";
import { listAttendanceInvitationSends } from "../../../lib/attendance-invitation-history";
import ResponsibleUserPicker from "../responsible-user-picker";
import AttendanceCallTeam from "../attendance-call-team";
import AttendanceInvitationConfig from "../attendance-invitation-config";
import { getCallTeam } from "../../../lib/attendance-calls";
import AttendanceStudentPicker from "../attendance-student-picker";
import CustomStatusEditor from "../custom-status-editor";
import { listNeonStudentsByFilters } from "../../../lib/neon-students";
import { CLASS_LABELS, INSTITUTIONS } from "../../../lib/student-view";

function clean(value) {
  return String(value || "").trim();
}

function isInvitationTemplateName(value) {
  const name = clean(value).toLowerCase();
  return name.startsWith("general_meeting_invitation") || name.includes("meeting_invitation");
}

function isInvitationEligibleTemplate(template) {
  const buttons = Array.isArray(template?.buttons) ? template.buttons : [];
  return !buttons.some((button) => ["QUICK_REPLY", "QUICK_REPLY_BUTTON"].includes(clean(button?.type || button?.subType).toUpperCase()));
}

function formatSessionAudience(session) {
  const institutionLabels = (session?.institutionFilterOptions || []).map((item) => item.label);
  const classLabels = (session?.classFilterOptions || []).map((item) => item.label);
  const registrationLabels = (session?.registrationFilterOptions || []).map((item) => item.label);
  const familyStatusLabels = (session?.familyStatusFilterOptions || []).map((item) => item.label);
  const tagLabels = (session?.tagFilterOptions || []).map((item) => item.label);
  const parts = [];
  if (institutionLabels.length) parts.push(`מוסדות: ${institutionLabels.join(", ")}`);
  if (classLabels.length) parts.push(`שיעורים: ${classLabels.join(", ")}`);
  if (registrationLabels.length) parts.push(`רישום: ${registrationLabels.join(", ")}`);
  if (familyStatusLabels.length) parts.push(`סטטוס משפחתי: ${familyStatusLabels.join(", ")}`);
  if (tagLabels.length) parts.push(`תוויות: ${tagLabels.join(", ")}`);
  return parts.join(" | ");
}

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function AttendanceSessionPage({ params, searchParams }) {
  const currentUser = await getCurrentAppUser();
  if (!currentUser) redirect(await signInRedirectUrl());
  const defaultReplyTo = getResendConfigStatus().defaultReplyTo;
  if (!currentUser.is_team_member && !currentUser.is_manager && !currentUser.is_super_admin) redirect("/unauthorized");

  const resolvedParams = await params;
  const resolvedSearchParams = await searchParams;
  const sessionId = clean(resolvedParams?.sessionId);
  const created = clean(resolvedSearchParams?.created) === "1";
  const synced = clean(resolvedSearchParams?.synced) === "1";
  const detailsSaved = clean(resolvedSearchParams?.detailsSaved) === "1";
  const studentsSaved = clean(resolvedSearchParams?.studentsSaved) === "1";
  const studentsSavedCount = clean(resolvedSearchParams?.studentsSavedCount);
  const statusesSaved = clean(resolvedSearchParams?.statusesSaved) === "1";
  const messageSaved = clean(resolvedSearchParams?.messageSaved) === "1";
  const lockSaved = clean(resolvedSearchParams?.lockSaved);
  const mailQueued = clean(resolvedSearchParams?.mailQueued) === "1";
  const mailSent = clean(resolvedSearchParams?.mailSent) === "1";
  const sentEmails = clean(resolvedSearchParams?.sentEmails);
  const failedEmails = clean(resolvedSearchParams?.failedEmails);
  const mailError = clean(resolvedSearchParams?.mailError);
  const quickEmailSent = clean(resolvedSearchParams?.quickEmailSent) === "1";
  const quickEmailError = clean(resolvedSearchParams?.quickEmailError);
  const whatsappTemplateSent = clean(resolvedSearchParams?.whatsappTemplateSent) === "1";
  const whatsappTemplateError = clean(resolvedSearchParams?.whatsappTemplateError);
  const invitationSaved = clean(resolvedSearchParams?.invitationSaved) === "1";
  const invitationQueued = clean(resolvedSearchParams?.invitationQueued) === "1";
  const invitationError = clean(resolvedSearchParams?.invitationError);
  const activeStatusFilters = clean(resolvedSearchParams?.statusFilter)
    .split(",")
    .map((value) => clean(value).toLowerCase())
    .filter(Boolean);
  const exportSort = clean(resolvedSearchParams?.exportSort).toLowerCase() || "class_name";
  const roster = sessionId ? await withAttendanceWhatsAppReplies(await getAttendanceRoster(sessionId)) : null;
  const invitationRecipientCounts = roster
    ? await getAttendanceInvitationRecipientCounts({ sessionId, roster })
    : { students: 0, email: 0, whatsapp: 0 };
  const savedMessages = roster ? await listAttendanceMessagePresets(sessionId) : [];
  const legacyPreset=savedMessages.find(item=>item.id===resolvedSearchParams?.messagePresetId && item.channel==='legacy-whatsapp') || savedMessages.find(item=>item.channel==='legacy-whatsapp');
  const legacyMessage=legacyPreset?.payload || {};
  const reusableOtherMessages=savedMessages.filter(item=>['invitation','legacy-whatsapp'].includes(item.channel));
  const invitationSendHistory = roster ? await listAttendanceInvitationSends(sessionId) : [];
  const statusOptions = Array.isArray(roster?.session?.statusOptions) ? roster.session.statusOptions : [];
  const canManageSessionLock = currentUser.is_manager || currentUser.is_super_admin;
  const canManageSessionSettings = currentUser.is_manager || currentUser.is_super_admin;
  const responsibleUsers = canManageSessionSettings ? await listAttendanceResponsibleUsers() : [];
  const allStudents = await listNeonStudentsByFilters({ limit: 3000 });
  const manualStudentOptions = allStudents.map((student) => ({
    id: clean(student?.id),
    label: clean(student?.label) || clean(student?.name) || "ללא שם",
    classLabel: clean(CLASS_LABELS[clean(student?.class).toUpperCase()] || student?.class),
    institutionLabel: clean(INSTITUTIONS[clean(student?.currentInstitution).toUpperCase()] || student?.currentInstitution),
    class: clean(student?.class),
    phone: student?.phone || null,
    dadPhone: student?.dadPhone || null,
    momPhone: student?.momPhone || null,
    email: student?.email || null,
    fatherEmail: student?.fatherEmail || null,
    motherEmail: student?.motherEmail || null
  })).filter((student) => student.id);
  let whatsappTemplates = [];
  let whatsappTemplateLoadError = "";
  try {
    whatsappTemplates = await listWhatsAppCoexistenceApprovedTemplates();
  } catch (error) {
    whatsappTemplateLoadError = clean(error?.message) || "לא ניתן לטעון את תבניות WhatsApp המאושרות.";
    console.error("WhatsApp template list failed", whatsappTemplateLoadError);
  }
  const invitationTemplates = whatsappTemplates.filter(isInvitationEligibleTemplate);
  const attendanceStatusTemplates = whatsappTemplates.filter((template) => !isInvitationTemplateName(template.name));

  if (!roster) {
    return (
      <>
        <div className="card glass">
          <h1>מפגש נוכחות</h1>
          <p className="muted">לא נמצא מפגש נוכחות תואם.</p>
          <div className="quick-actions">
            <Link className="quick-action-btn quick-action-outline" href="/attendance">חזרה למפגשים</Link>
          </div>
        </div>
      </>
    );
  }

  const sessionAudienceSummary = formatSessionAudience(roster.session);
  const callTeam = canManageSessionSettings ? await getCallTeam(sessionId, currentUser) : null;
  const sessionSummary = [
    roster.session.institutionLabel,
    roster.session.displayTitle || roster.session.title || roster.session.sessionTypeLabel || "ללא סוג",
    roster.session.sessionDate,
    roster.session.sessionWeekdayLabel,
    roster.session.sessionHebrewDateLabel,
    roster.session.isLocked ? "נעול" : "פתוח לעדכונים",
    roster.session.visibleToStudents ? "גלוי לתלמידים" : "מוסתר מתלמידים",
    roster.session.responsibleDisplayName ? `אחראי: ${roster.session.responsibleDisplayName}` : "",
    sessionAudienceSummary
  ].filter(Boolean).join(" | ");

  return (
    <>
      <div className="card glass">
        <h1>{roster.session.title || "מפגש נוכחות"}</h1>
        <p className="muted">סוג מפגש: {roster.session.sessionTypeLabel} · נוצר: {roster.session.createdAt ? new Date(roster.session.createdAt).toLocaleString('he-IL', {timeZone:'Asia/Jerusalem', dateStyle:'short', timeStyle:'short'}) : '—'}</p>
        <Link className="quick-action-btn quick-action-outline" href="/attendance">חזרה למפגשים</Link>
      </div>
      <details className="card"><summary>שכפל מפגש זה</summary>
        <form action={duplicateAttendanceSessionAction} className="grid" style={{marginTop:12}}>
          <input type="hidden" name="sourceSessionId" value={sessionId}/>
          <label>שם המפגש החדש<input name="title" defaultValue={`${roster.session.displayTitle} - חדש`} required/></label>
          <label>תאריך המפגש החדש<input name="sessionDate" type="date" defaultValue={israelDate()} required/></label>
          <p className="muted">העתקת הגדרות ההודעות, WhatsApp, קבצים שמורים, סטטוסים ייחודיים ורשימת התלמידים למפגש חדש.</p>
          <DuplicateMeetingSubmit/>
        </form>
      </details>
      {roster.session.isLocked ? <div className="attendance-lock-banner" role="status">
        <strong>המפגש בארכיון ונעול לעדכונים.</strong>
        <p>כדי לשנות נוכחות יש לפתוח את הנעילה.</p>
        {canManageSessionLock ? <form action={setAttendanceSessionLockAction}>
          <input type="hidden" name="sessionId" value={sessionId} />
          <input type="hidden" name="locked" value="0" />
          <input type="hidden" name="returnPath" value={`/attendance/${sessionId}`} />
          <button type="submit" className="quick-action-btn quick-action-primary">פתח מפגש לעדכון נוכחות</button>
        </form> : <p>יש לפנות למנהל לפתיחת המפגש.</p>}
      </div> : null}
      {resolvedSearchParams?.created && roster.session.launchResult?.status === 'complete' ? <div className="ok" role="status">החפ״ק נפתח. פרטי המפגש וקישור המסונן ל״לא נמצא״ נשלחו לסופר־אדמינים בטלגרם.</div> : null}
      {resolvedSearchParams?.created && roster.session.launchResult && !['complete','already_initialized'].includes(roster.session.launchResult.status) ? <div className="attendance-lock-banner" role="status">{roster.session.launchResult.status === 'failed' ? 'המפגש נוצר, אך פתיחת החפ״ק או שליחת הטלגרם לא הושלמו. אפשר ליצור קישור בחלק ניהול המפגש.' : 'החפ״ק נפתח, אך הודעת הטלגרם לא נשלחה לכל הסופר־אדמינים. ודאו שחובר להם חשבון טלגרם פעיל. אפשר ליצור ולשלוח קישור חדש מניהול המפגש.'}</div> : null}
      {resolvedSearchParams?.whatsappSent != null ? <div className="ok" role="status" aria-live="polite"><b>שליחת ה־WhatsApp הושלמה.</b> ספק WhatsApp אישר שליחת {clean(resolvedSearchParams.whatsappSent)} הודעות. נכשלו: {clean(resolvedSearchParams.whatsappFailed) || "0"}. תלמידים ללא מספר תקין: {clean(resolvedSearchParams.whatsappMissingPhones) || "0"}. אין צורך ללחוץ שוב על שליחה.</div> : null}
      {resolvedSearchParams?.whatsappError ? <div className="error" role="alert">{clean(resolvedSearchParams.whatsappError)}</div> : null}
      {resolvedSearchParams?.whatsappCatalogReady ? <div className="ok" role="status">תבניות WhatsApp זמינות. אפשר לשלוח את ההודעות למפגש.</div> : null}
      {canManageSessionSettings && (whatsappTemplateLoadError || resolvedSearchParams?.whatsappError) ? <form action={retryAttendanceWhatsAppTemplatesAction} className="quick-actions">
        <input type="hidden" name="sessionId" value={sessionId} />
        <button type="submit" className="quick-action-btn quick-action-outline">בדיקה מחדש מול ספק WhatsApp</button>
        <small>בדיקה מבוקרת אחת בכל חמש דקות. ההודעות יישלחו רק בלחיצה על שליחה.</small>
      </form> : null}
      {whatsappTemplateSent ? <div className="ok">הודעות WhatsApp נשלחו לפי התבנית המאושרת.</div> : null}
      {whatsappTemplateError ? <div className="error" role="alert">{whatsappTemplateError}</div> : null}
      <details className="card attendance-message-panel">
        <summary className="attendance-message-summary">
          <div><h2>ניהול המפגש</h2><p className="muted">הגדרות, מוקד שיחות, שליחה ויצוא</p></div>
          <span className="attendance-message-summary-action">פתח ניהול</span>
        </summary>
      <div className="card glass">
        <div className="quick-actions">
          <Link className="quick-action-btn quick-action-outline" href="/attendance">חזרה למפגשים</Link>
          <form action={syncAttendanceSessionStudentsAction} className="quick-actions" style={{ marginTop: 0 }}>
            <input type="hidden" name="sessionId" value={roster.session.id} />
            <button type="submit" className="quick-action-btn quick-action-outline">סנכרן תלמידים</button>
          </form>
          {canManageSessionLock ? <form action={reconcileAttendanceWhatsAppRepliesAction} className="quick-actions" style={{ marginTop: 0 }}>
            <input type="hidden" name="sessionId" value={roster.session.id} />
            <button type="submit" className="quick-action-btn quick-action-outline">סנכרן תגובות WhatsApp</button>
          </form> : null}
          {canManageSessionLock ? (
            <form action={setAttendanceSessionLockAction} className="quick-actions" style={{ marginTop: 0 }}>
              <input type="hidden" name="sessionId" value={roster.session.id} />
              <input type="hidden" name="locked" value={roster.session.isLocked ? "0" : "1"} />
              <button type="submit" className={roster.session.isLocked ? "quick-action-btn quick-action-primary" : "quick-action-btn quick-action-outline"}>
                {roster.session.isLocked ? "פתח נעילה (3 ימים אם המועד חלף)" : "נעל מפגש"}
              </button>
            </form>
          ) : null}
        </div>
      </div>

      <NetworkPresencePanel autoUntil={roster.session.presenceAutoUntil} nextAt={roster.session.presenceAutoNextAt} sessionId={sessionId} result={roster.session.presenceSyncResult} syncedAt={roster.session.presenceSyncedAt}
        disabledReason={roster.session.isLocked ? PRESENCE_MESSAGES.locked : roster.session.sessionDate !== israelDate() ? PRESENCE_MESSAGES.different_date : roster.session.communicationAudience !== 'student' ? PRESENCE_MESSAGES.wrong_audience : ''} />
      <div className="card muted">נעילה אוטומטית: {roster.session.autoLockDate} בתחילת היום, לפי שעון ישראל. {roster.session.customLockDate ? 'נקבע תאריך מותאם למפגש.' : 'ברירת מחדל: שלושה ימים לאחר תאריך המפגש.'}</div>

      {created ? <div className="ok">המפגש נוצר ונפתח להזנת נוכחות.</div> : null}
      {callTeam ? <AttendanceCallTeam sessionId={sessionId} team={callTeam} rosterIds={roster.students.map(s => s.id)} /> : null}
      {synced ? <div className="ok">רשימת תלמידי המפגש סונכרנה מחדש לפי מסנני המפגש.</div> : null}
      {detailsSaved ? <div className="ok">פרטי המפגש נשמרו.</div> : null}
      {studentsSaved ? <div className="ok">רשימת התלמידים הידנית נשמרה. במפגש יש עכשיו {studentsSavedCount || roster?.students?.length || 0} תלמידים.</div> : null}
      {statusesSaved ? <div className="ok">סטטוסי המפגש נשמרו.</div> : null}
      {messageSaved ? <div className="ok">הודעת המפגש נשמרה.</div> : null}
      {lockSaved === "locked" ? <div className="ok">המפגש ננעל. לא ניתן לעדכן סטטוסים עד פתיחת הנעילה.</div> : null}
      {lockSaved === "unlocked" ? <div className="ok">נעילת המפגש נפתחה ואפשר לעדכן סטטוסים.</div> : null}
      {mailQueued ? <div className="ok">שליחת המיילים התחילה ברקע. אפשר לסגור את החלון והמערכת תמשיך.</div> : null}
      {mailSent ? <div className="ok">נשלחו {sentEmails || "0"} מיילים מתוך המפגש{Number(failedEmails || 0) > 0 ? `, ו-${failedEmails} נכשלו` : ""}.</div> : null}
      {mailError ? <div className="error">{mailError}</div> : null}
      {quickEmailSent ? <div className="ok">המייל נשלח לתור השליחה ויישלח ברקע.</div> : null}
      {quickEmailError ? <div className="error">{quickEmailError}</div> : null}
      {resolvedSearchParams?.whatsappRepliesSynced != null ? <div className="ok">סנכרון תגובות WhatsApp הושלם. עודכנו {clean(resolvedSearchParams.whatsappRepliesSynced)} תגובות.</div> : null}
      {invitationSaved ? <div className="ok">הגדרות ההזמנה נשמרו.</div> : null}
      {invitationQueued ? <div className="ok">שליחת ההזמנות התחילה ברקע.</div> : null}
      {invitationError ? <div className="error">{invitationError}</div> : null}

      <details className="card attendance-message-panel">
        <summary className="attendance-message-summary">
          <div>
            <h3>יצוא</h3>
            <span className="muted">PDF לפי המיון הנבחר. פתיחה רק כשצריך להוריד דוח.</span>
          </div>
          <span className="attendance-message-summary-action">פתח יצוא</span>
        </summary>
        <form method="get" className="grid attendance-message-grid">
          {activeStatusFilters.length ? <input type="hidden" name="statusFilter" value={activeStatusFilters.join(",")} /> : null}
          <label>
            <span className="muted">מיון PDF</span>
            <select name="exportSort" defaultValue={PDF_SORT_LABELS[exportSort] ? exportSort : "class_name"}>
              {Object.entries(PDF_SORT_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <div className="quick-actions">
            <button type="submit" className="quick-action-btn quick-action-outline">החל מיון</button>
            <a
              className="quick-action-btn quick-action-primary"
              href={`/api/attendance/${roster.session.id}/pdf?sort=${encodeURIComponent(PDF_SORT_LABELS[exportSort] ? exportSort : "class_name")}`}
              target="_blank"
              rel="noreferrer"
            >
              הורד PDF
            </a>
          </div>
        </form>
      </details>

      <details className="card attendance-message-panel" open={studentsSaved || roster.students.length === 0}>
        <summary className="attendance-message-summary">
          <div>
            <h3>ניהול תלמידי המפגש</h3>
            <span className="muted">אפשר להוסיף תלמידים אחד־אחד בחיפוש, גם במפגש ללא מסנן. הסנכרון משאיר גם תלמידים שנבחרו ידנית.</span>
          </div>
          <span className="attendance-message-summary-action">פתח ניהול תלמידים</span>
        </summary>
        <form action={saveAttendanceSessionStudentsAction}>
          <input type="hidden" name="sessionId" value={roster.session.id} />
          <AttendanceStudentPicker
            students={manualStudentOptions}
            rosterStudents={roster.students}
            defaultValues={roster.session.manualStudentIds || []}
            sessionId={roster.session.id}
            saveAction={setAttendanceSessionManualStudentAction}
          />
          <div className="quick-actions">
            <button type="submit" className="quick-action-btn quick-action-primary">שמור תלמידים ידניים</button>
            <span className="muted">מסנני המפגש הקיימים ממשיכים לעבוד בנוסף לבחירה הידנית.</span>
          </div>
        </form>
      </details>

      {canManageSessionSettings ? (
        <details className="card attendance-message-panel attendance-responsibility-panel" open>
          <summary className="attendance-message-summary">
            <div>
              <h3>אחראי מפגש וחשיפה לתלמידים</h3>
              <span className="muted">אפשר לבחור צוות או תלמידים ידנית, או להוסיף בבת אחת לפי מוסד ושיעור. הרשאת מוקד נפרדת קובעת מי רשאי לבצע שיחות בפועל.</span>
            </div>
            <span className="attendance-message-summary-action">פתח ניהול אחראים</span>
          </summary>
          <form className="grid attendance-message-grid" action={saveAttendanceSessionResponsibilityAction}>
            <input type="hidden" name="sessionId" value={roster.session.id} />
            <ResponsibleUserPicker
              users={responsibleUsers}
              students={manualStudentOptions}
              defaultValues={roster.session.responsibleUserIds || []}
            />
            <label className="attendance-visibility-toggle">
              <input
                type="checkbox"
                name="visibleToStudents"
                value="1"
                defaultChecked={roster.session.visibleToStudents}
              />
              <span className="attendance-visibility-box" aria-hidden="true" />
              <span>
                <strong>גלוי לתלמידים</strong>
                <small>
                  {roster.session.visibleToStudents
                    ? "מופעל עכשיו. תלמידים רלוונטיים יראו את המפגש כל עוד הוא פתוח."
                    : "כבוי עכשיו. תלמידים לא יראו את המפגש עד סימון התיבה."}
                </small>
              </span>
            </label>
            <div className="quick-actions">
              <button type="submit" className="quick-action-btn quick-action-primary">שמור אחראים והגדרה</button>
            </div>
          </form>
        </details>
      ) : null}

      <details className="card attendance-message-panel" open={whatsappTemplateSent || Boolean(whatsappTemplateError)}>
        <summary className="attendance-message-summary">
          <div>
            <h3>שליחה נפרדת ב־WhatsApp</h3>
            <span className="muted">בוט התפוצה של Dualhook: בחירת תלמידים או הורים לפי תבנית WhatsApp מאושרת בלבד.</span>
          </div>
          <span className="attendance-message-summary-action">פתח שליחה</span>
        </summary>
        <AttendanceMessageComposer key={sessionId} savedMessages={savedMessages}
          sessionId={roster.session.id}
          session={roster.session}
          statusOptions={statusOptions}
          templates={attendanceStatusTemplates}
          saveAction={saveAttendanceSessionMessagingAction}
          emailAction={sendAttendanceSessionEmailsAction}
          whatsappAction={sendAttendanceSessionWhatsAppApprovedTemplateAction}
          whatsappOnly
        />
      </details>

      {reusableOtherMessages.length ? <details className="card"><summary>נוסחי הזמנות והודעות קודמות לשליחה חוזרת</summary>
        {reusableOtherMessages.map(item=><form key={item.id} action={restoreAttendanceMessagePresetAction} className="quick-actions">
          <input type="hidden" name="sessionId" value={sessionId}/><input type="hidden" name="messagePresetId" value={item.id}/>
          <span>{item.channel==='invitation'?'הזמנה':'WhatsApp'} · {item.payload.title || item.payload.personalMessage?.slice(0,80) || 'הודעה'} · {new Date(item.last_used_at).toLocaleString('he-IL',{timeZone:'Asia/Jerusalem'})}</span>
          <button type="submit" className="quick-action-btn quick-action-outline">טען לעריכה ולשליחה</button>
        </form>)}
      </details> : null}
      <AttendanceInvitationConfig key={`${sessionId}:${resolvedSearchParams?.messagePresetId || "current"}`}
        session={roster.session}
        templates={invitationTemplates}
        recipientCounts={invitationRecipientCounts}
        sendHistory={invitationSendHistory}
        templateError={whatsappTemplateLoadError}
        saveAction={saveAttendanceSessionInvitationAction}
        sendAction={sendAttendanceInvitationAction}
      />



      <details className="card attendance-message-panel">
        <summary className="attendance-message-summary">
          <div>
            <h3>פרטי המפגש</h3>
            <span className="muted">{sessionSummary}</span>
          </div>
          <span className="attendance-message-summary-action">ערוך פרטים</span>
        </summary>
        <form className="grid attendance-message-grid" action={saveAttendanceSessionDetailsAction}>
          <input type="hidden" name="sessionId" value={roster.session.id} />
          <label>
            <span className="muted">סוג מפגש</span>
            <select name="sessionType" defaultValue={roster.session.sessionType || ""} required>
              {ATTENDANCE_SELECTABLE_SESSION_TYPE_ORDER.map((value) => (
                <option key={value} value={value}>{ATTENDANCE_SESSION_TYPE_LABELS[value]}</option>
              ))}
            </select>
          </label>
          <label>
            <span className="muted">שם מפגש חופשי</span>
            <input name="title" defaultValue={roster.session.title} placeholder="למשל: ביקורת ערב" />
          </label>
          <label>
            <span className="muted">קהל המפגש</span>
            <select name="communicationAudience" defaultValue={roster.session.communicationAudience || "student"} required>
              <option value="student">המפגש מיועד לתלמידים</option>
              <option value="parents">פנייה להורים בנוגע לתלמיד</option>
              <option value="parent_meeting">פגישה ישירה עם ההורים</option>
            </select>
          </label>
          <label>
            <span className="muted">תאריך</span>
            <input name="sessionDate" type="date" defaultValue={roster.session.sessionDate} required />
          </label>
          {canManageSessionSettings ? <AttendanceLockDateField value={roster.session.customLockDate} effectiveDate={roster.session.autoLockDate} /> : null}

          <label style={{ gridColumn: "1 / -1" }}>
            <span className="muted">פרטי המפגש ותוכן ההודעה</span>
            <textarea name="sourceNote" rows={5} defaultValue={roster.session.sourceNote} placeholder="הטקסט שיופיע גם במייל וגם ב־WhatsApp" />
            <small className="muted">הטקסט נשמר פעם אחת ומשמש את שני ערוצי ההזמנה.</small>
          </label>
          <div className="quick-actions">
            <button type="submit" className="quick-action-btn quick-action-outline">שמור פרטי מפגש</button>
          </div>
        </form>
      </details>

      <details className="card attendance-message-panel" open={statusesSaved}>
        <summary className="attendance-message-summary">
          <div>
            <h3>סטטוסים למפגש</h3>
            <span className="muted">פותחים רק אם צריך להוסיף סטטוסים ייחודיים.</span>
          </div>
          <span className="attendance-message-summary-action">פתח אפשרויות</span>
        </summary>
        <div>
          <p className="muted">הסטטוסים הייחודיים שייכים למפגש עצמו, ומופיעים מיד בכפתורי הנוכחות, בסינון, בדוחות וגם בשליחת המיילים.</p>
          <form className="grid" action={saveAttendanceSessionStatusesAction}>
            <input type="hidden" name="sessionId" value={roster.session.id} />
            <CustomStatusEditor statuses={roster.session.customStatuses} />
            <div className="quick-actions">
              <button type="submit" className="quick-action-btn quick-action-outline">שמור סטטוסים</button>
            </div>
          </form>
        </div>
      </details>

      <details className="card attendance-message-panel" open={messageSaved || mailQueued || mailSent || Boolean(mailError)}>
        <summary className="attendance-message-summary">
          <div>
            <h3>שליחת הודעות למפגש</h3>
            <span className="muted">שליחת מייל או WhatsApp ומעקב אחר תוצאת השליחה.</span>
          </div>
          <span className="attendance-message-summary-action">פתח אפשרויות</span>
        </summary>
        <form key={legacyPreset?.id || sessionId} className="grid attendance-message-grid">
          <input type="hidden" name="sessionId" value={roster.session.id} />
          <input type="hidden" name="messagePresetId" value={legacyPreset?.id || ""} />
          <label style={{ gridColumn: "1 / -1" }}>
            <span className="muted">נושא המייל</span>
            <input name="emailSubject" defaultValue={roster.session.emailSubject} placeholder="לדוגמה: עדכון נוכחות למפגש מנהל" />
          </label>
          <label style={{ gridColumn: "1 / -1" }}>
            <span className="muted">טקסט ההודעה</span>
            <textarea name="personalMessage" rows={4} defaultValue={roster.session.personalMessage} placeholder="לדוגמה: שלום, המערכת לא זיהתה את התלמיד במפגש. נשמח שתעדכנו את מצבו דרך הכפתורים בהודעה." />
          </label>
          <div style={{ gridColumn: "1 / -1", display: "grid", gap: 8 }}>
            <b>סטטוסים שאפשר לעדכן מתוך ההודעה</b>
            <div className="attendance-filter-toolbar" style={{ marginTop: 0 }}>
              {statusOptions.map(([value, label]) => (
                <label key={`response-${value}`} className={`attendance-filter-chip${roster.session.emailResponseStatuses.includes(value) ? " active" : ""}`}>
                  <input
                    type="checkbox"
                    name="emailResponseStatuses"
                    value={value}
                    defaultChecked={roster.session.emailResponseStatuses.includes(value)}
                    style={{ marginInlineEnd: 6 }}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
          <div style={{ gridColumn: "1 / -1", display: "grid", gap: 8 }}>
            <b>שני סטטוסים לעדכון דרך WhatsApp</b>
            <span className="muted">יש לבחור בדיוק שניים. משמעות הכפתורים תופיע בגוף ההודעה.</span>
            <div className="attendance-filter-toolbar" style={{ marginTop: 0 }}>
              {statusOptions.map(([value, label]) => (
                <label key={`whatsapp-response-${value}`} className="attendance-filter-chip">
                  <input type="checkbox" name="whatsappResponseStatuses" value={value} defaultChecked={legacyMessage.responseStatuses?.includes(value)} style={{ marginInlineEnd: 6 }} />
                  {label}
                </label>
              ))}
            </div>
          </div>
          <label className="attendance-visibility-toggle" style={{ gridColumn: "1 / -1" }}>
            <input type="checkbox" name="useGenericWhatsAppTemplate" value="1" defaultChecked={Boolean(legacyMessage.useGenericTemplate)} />
            <span className="attendance-visibility-box" aria-hidden="true" />
            <span>
              <strong>השתמש בתבנית פנייה כללית</strong>
              <small>פנייה קצרה ללא הסבר על סוג המפגש; מתאימה לכל תלמיד או הורה.</small>
            </span>
          </label>
          <label style={{ gridColumn: "1 / -1" }}>
            <span className="muted">תמונה להודעת WhatsApp (אופציונלי, JPG או PNG עד 5MB)</span>
            <input type="file" name="whatsappImage" accept="image/jpeg,image/png" />
            {legacyMessage.attachment ? <small className="muted">קובץ שמור לשליחה חוזרת: {legacyMessage.attachment.fileName}</small> : null}
            <small className="muted">מתאים לתבנית הפנייה הכללית או לפגישה ישירה עם ההורים.</small>
          </label>
          <div style={{ gridColumn: "1 / -1", display: "grid", gap: 8 }}>
            <b>למי שולחים במייל</b>
            <span className="muted">
              ב-WhatsApp הנמענים נקבעים לפי קהל המפגש: {roster.session.communicationAudience === "student" ? "התלמיד" : "אב ואם"}.
            </span>
            <div className="attendance-filter-toolbar" style={{ marginTop: 0 }}>
              {Object.entries(ATTENDANCE_EMAIL_RECIPIENT_LABELS).map(([value, label]) => (
                <label key={`recipient-${value}`} className={`attendance-filter-chip${roster.session.emailRecipientRoles.includes(value) ? " active" : ""}`}>
                  <input
                    type="checkbox"
                    name="emailRecipientRoles"
                    value={value}
                    defaultChecked={roster.session.emailRecipientRoles.includes(value)}
                    style={{ marginInlineEnd: 6 }}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
          <div style={{ gridColumn: "1 / -1", display: "grid", gap: 8 }}>
            <b>שלח לסטטוסים</b>
            <div className="attendance-filter-toolbar" style={{ marginTop: 0 }}>
              {statusOptions.map(([value, label]) => (
                <label key={`target-${value}`} className="attendance-filter-chip">
                  <input
                    type="checkbox"
                    name="targetStatuses"
                    value={value}
                    defaultChecked={(legacyMessage.targetStatuses || ["missing"]).includes(value)}
                    style={{ marginInlineEnd: 6 }}
                  />
                  {label}
                </label>
              ))}
            </div>
          </div>
          <div className="quick-actions">
            <button formAction={saveAttendanceSessionMessagingAction} className="quick-action-btn quick-action-outline">שמור הודעה</button>
            <AttendanceEmailSendSubmit formAction={sendAttendanceSessionEmailsAction} />
            <AttendanceWhatsAppSendSubmit formAction={sendAttendanceSessionWhatsAppAction} />
          </div>
        </form>
      </details>

      </details>

      <AttendanceRosterClient
        key={sessionId}
        sessionId={roster.session.id}
        sessionUpdatedAt={roster.session.updatedAt}
        students={roster.students}
        statusOptions={statusOptions}
        activeStatusFilters={activeStatusFilters}
        initialStats={roster.stats}
        isLocked={roster.session.isLocked}
        canSendEmails={currentUser.can_send_emails}
        canEmailParents={currentUser.can_email_parents}
        defaultReplyTo={defaultReplyTo}
        returnTo={`/attendance/${roster.session.id}`}
      />
    </>
  );
}
